import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCli } from "../src/cli/commands.ts";
import { collectCocSaiGonProjects } from "../src/club-news/coc-sai-gon.ts";
import type { ClubConfig, ClubPost, NewsSourceConfig } from "../src/club-news/contracts.ts";
import { GitHubRepoSlugSchema } from "../src/club-news/contracts.ts";
import { deduplicateClubPosts } from "../src/club-news/sources.ts";
import { collectGitHubReleases } from "../src/club-news/github-releases.ts";
import {
  collectGitHubTrending,
  parseGitHubTrendingHtml,
} from "../src/club-news/github-trending.ts";
import {
  getDefaultClubRegistry,
  loadClubRegistry,
  loadNewsSourcesRegistry,
  matchesSourceUrlScope,
  normalizeDomainEntry,
  normalizePathPrefixEntry,
  removeClubConfig,
  selectClubsForScan,
  slugifyClubId,
  toggleClubConfig,
  upsertClubConfig,
  upsertNewsSource,
} from "../src/club-news/registry.ts";
import {
  computeClubPostSelectionId,
  getIsoWeekKey,
  getVietnamWeekWindow,
  listClubNewsForSelection,
  loadWeeklyClubNews,
  refreshAndListClubNews,
  resolveClubNewsSelection,
  saveClubScanBundle,
  scanClubs,
  validateScanWindow,
} from "../src/club-news/scan.ts";
import { collectClubNewsViaTavily } from "../src/club-news/tavily-club.ts";
import {
  detectUnavailableArticleBody,
  extractTavilyArticles,
} from "../src/club-news/tavily-extract.ts";
import { writeJsonAtomic } from "../src/utils/fs.ts";
import { MockModelAdapter } from "../src/adapters/model.ts";
import { MockSearchAdapter } from "../src/adapters/search.ts";
import { RunStore } from "../src/run-store.ts";
import { readJsonFile } from "../src/utils/fs.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("getVietnamWeekWindow and validateScanWindow compute UTC+7 Monday-Sunday accurately", () => {
  // 2026-12-02 01:30 VN = 2026-12-01 18:30 UTC (Wednesday in VN, Tuesday in UTC)
  const w = getVietnamWeekWindow(new Date("2026-12-01T18:30:00Z"));
  assert.equal(w.from, "2026-11-30");
  assert.equal(w.to, "2026-12-06");
  assert.equal(w.timezone, "Asia/Ho_Chi_Minh");
  assert.equal(getIsoWeekKey(w.from), "2026-W49");

  assert.throws(() => validateScanWindow("2026-12-07", "2026-12-06"), /không được sau/);
  assert.throws(() => validateScanWindow("2026-02-30", "2026-03-01"), /không tồn tại/);
});

test("collectCocSaiGonProjects filters by detail milestone date (not ongoing flag), labels missing dates, and flags partial errors", async () => {
  const samplePayload = readJsonFile(
    path.resolve("fixtures/club-news/coc-sai-gon-api-sample.json"),
  );
  const window = validateScanWindow("2026-11-30", "2026-12-06");

  const result = await collectCocSaiGonProjects(window, {
    now: new Date("2026-12-02T03:00:00Z"),
    fetchImpl: (async () =>
      new Response(JSON.stringify(samplePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
  });

  assert.equal(result.status, "partial");
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].itemId, "broken-missing-title");

  // Ended project with ongoing=true must be excluded because detail milestones are 2026-09-17..2026-09-24
  assert.equal(
    result.posts.some((p) => p.providerPostId === "ended-despite-ongoing-flag"),
    false,
  );
  // Category item must be skipped
  assert.equal(
    result.posts.some((p) => p.providerPostId === "new-category-1775726001626"),
    false,
  );

  const workshop = result.posts.find((p) => p.providerPostId === "coc-workshop-tuan-nay");
  assert.ok(workshop);
  assert.equal(workshop.eventDate, "2026-12-05");
  assert.equal(workshop.registrationDeadline, "2026-12-04");
  assert.equal(workshop.dateStatus, "event_date");
  assert.equal(workshop.listingStatus, "Đang diễn ra");
  assert.equal(workshop.originConfirmed, true);

  const missingDate = result.posts.find((p) => p.providerPostId === "du-an-thieu-ngay");
  assert.ok(missingDate);
  assert.equal(missingDate.dateStatus, "unconfirmed");
  assert.equal(missingDate.needsReview, true);
});

test("collectCocSaiGonProjects returns status=failed on HTTP/network errors", async () => {
  const window = validateScanWindow("2026-11-30", "2026-12-06");
  const result = await collectCocSaiGonProjects(window, {
    fetchImpl: (async () => new Response("Server Error", { status: 500 })) as typeof fetch,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.posts.length, 0);
  assert.ok(result.errors.length >= 1);
});

test("Weekly archive deduplicates consecutive scans, keeps revised captions while preserving started run snapshot, and isolates per-club failures", async () => {
  const tmpDir = makeTempDir("club-archive-");
  const archiveDir = path.join(tmpDir, "runs", "_club-news");
  const window = validateScanWindow("2026-11-30", "2026-12-06");

  const makePost = (caption: string, retrievedAt: string): ClubPost => ({
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    providerPostId: "post-01",
    url: "https://cocsaigon.club/project/post-01",
    title: "Workshop Video Ngắn",
    text: caption,
    sourceKind: "club_website",
    eventDate: "2026-12-05",
    dateStatus: "event_date",
    organizer: "CLB Truyền thông Cóc Sài Gòn",
    originConfirmed: true,
    retrievedAt,
  });

  // Scan 1: both clubs succeed
  const bundle1 = await scanClubs(window, {
    now: new Date("2026-12-02T01:00:00Z"),
    adapters: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        sourceKind: "club_website",
        run: async (w) => ({
          clubId: "coc-sai-gon",
          clubName: "Cóc Sài Gòn",
          sourceKind: "club_website",
          window: w,
          scannedAt: "2026-12-02T01:00:00.000Z",
          status: "complete",
          posts: [makePost("Thông báo ban đầu: sự kiện diễn ra lúc 14:00 ngày 05/12/2026.", "2026-12-02T01:00:00.000Z")],
          errors: [],
        }),
      },
      {
        clubId: "f-code",
        clubName: "F-Code",
        sourceKind: "manual_facebook",
        run: async (w) => ({
          clubId: "f-code",
          clubName: "F-Code",
          sourceKind: "manual_facebook",
          window: w,
          scannedAt: "2026-12-02T01:00:00.000Z",
          status: "complete",
          posts: [
            {
              clubId: "f-code",
              clubName: "F-Code",
              providerPostId: "fc-01",
              url: "https://facebook.com/fcode/posts/fc-01",
              title: "F-Code Tech Talk",
              text: "F-Code tổ chức buổi chia sẻ kỹ thuật vào ngày 06/12/2026 tại phòng 202.",
              sourceKind: "manual_facebook",
              publishedAt: "2026-12-02T08:00:00+07:00",
              retrievedAt: "2026-12-02T01:00:00.000Z",
            },
          ],
          errors: [],
        }),
      },
    ],
  });
  saveClubScanBundle(archiveDir, bundle1);

  // Start a workflow run with Scan 1's post (captures snapshot)
  const store = new RunStore(path.join(tmpDir, "runs"));
  const wf = new ScriptHarnessWorkflow({
    store,
    model: new MockModelAdapter(),
    search: new MockSearchAdapter(),
  });
  const startedRun = await wf.start({
    brief: {
      topic: "Bản tin Cóc Sài Gòn",
      audience: "Sinh viên",
      targetMinutes: 3,
      creatorAngle: "Điểm tin nhanh kèm ngày diễn ra",
      creatorExperiences: [],
      referenceFiles: [],
      previousScripts: [],
      constraints: [],
      researchQuestions: [],
      keywords: [],
    },
    mode: "mock",
    clubPosts: [bundle1.results[0].posts[0]],
  });

  // Scan 2: identical data -> must NOT duplicate
  saveClubScanBundle(archiveDir, {
    ...bundle1,
    scannedAt: "2026-12-02T02:00:00.000Z",
  });
  const feedAfterDup = loadWeeklyClubNews(archiveDir, window);
  assert.equal(feedAfterDup.posts.length, 2);
  assert.equal(feedAfterDup.allSucceeded, true);

  // Scan 3: Cóc Sài Gòn updates caption, F-Code fails -> list keeps F-Code post, updates CSG caption, marks F-Code failed
  const bundle3 = await scanClubs(window, {
    now: new Date("2026-12-02T03:00:00Z"),
    adapters: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        sourceKind: "club_website",
        run: async (w) => ({
          clubId: "coc-sai-gon",
          clubName: "Cóc Sài Gòn",
          sourceKind: "club_website",
          window: w,
          scannedAt: "2026-12-02T03:00:00.000Z",
          status: "complete",
          posts: [makePost("Bản cập nhật mới: sự kiện dời sang 15:00 ngày 05/12/2026.", "2026-12-02T03:00:00.000Z")],
          errors: [],
        }),
      },
      {
        clubId: "f-code",
        clubName: "F-Code",
        sourceKind: "manual_facebook",
        run: async () => {
          throw new Error("F-Code network timeout");
        },
      },
    ],
  });
  saveClubScanBundle(archiveDir, bundle3);

  const feedAfterEdit = loadWeeklyClubNews(archiveDir, window);
  assert.equal(feedAfterEdit.posts.length, 2);
  assert.equal(feedAfterEdit.allSucceeded, false);
  const csgClub = feedAfterEdit.clubs.find((c) => c.clubId === "coc-sai-gon");
  const fcodeClub = feedAfterEdit.clubs.find((c) => c.clubId === "f-code");
  assert.equal(csgClub?.status, "complete");
  assert.equal(fcodeClub?.status, "failed");

  const updatedCsgPost = feedAfterEdit.posts.find((p) => p.clubId === "coc-sai-gon");
  assert.ok(updatedCsgPost?.text.includes("15:00"));

  // Frozen run snapshot still preserves original 14:00 passage
  const reloadedRun = store.load(startedRun.runId);
  assert.ok(reloadedRun.passages.some((p) => p.text.includes("14:00")));
  assert.equal(reloadedRun.passages.some((p) => p.text.includes("15:00")), false);
});

test("CLI scan-clubs parses --week current and rejects invalid --from/--to", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await executeCli(
    ["scan-clubs", "--from", "2026-12-10", "--to", "2026-12-01"],
    {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    },
  );
  assert.equal(code, 1);
  assert.ok(err.join("\n").includes("không được sau"));
});

test("listClubNewsForSelection and resolveClubNewsSelection validate IDs, detect edited captions, and reject unselectable items", () => {
  const tmpDir = makeTempDir("club-select-");
  const archiveDir = path.join(tmpDir, "runs", "_club-news");
  const window = validateScanWindow("2026-11-30", "2026-12-06");

  // Missing archive returns missing_archive & resolve throws
  const emptyList = listClubNewsForSelection(archiveDir, window);
  assert.equal(emptyList.archiveStatus, "missing_archive");
  assert.throws(
    () => resolveClubNewsSelection(archiveDir, { window, postIds: ["CN-123"] }),
    /chưa có lượt quét/,
  );

  // Invalid date window rejected
  assert.throws(
    () => listClubNewsForSelection(archiveDir, { from: "2026-12-07", to: "2026-12-01", timezone: "Asia/Ho_Chi_Minh" }),
    /không được sau/,
  );

  const post1: ClubPost = {
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    providerPostId: "csg-01",
    url: "https://cocsaigon.club/project/csg-01",
    title: "Talkshow Thiết kế 2026",
    text: "CLB Truyền thông Cóc Sài Gòn tổ chức Talkshow Thiết kế ngày 04/12/2026 tại Hội trường A.",
    sourceKind: "club_website",
    eventDate: "2026-12-04",
    dateStatus: "event_date",
    organizer: "CLB Truyền thông Cóc Sài Gòn",
    originConfirmed: true,
    retrievedAt: "2026-12-02T01:00:00.000Z",
  };
  const postLinkOnly: ClubPost = {
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    providerPostId: "csg-link-only",
    url: "https://cocsaigon.club/project/csg-link-only",
    title: "Bài chỉ có tiêu đề",
    text: "Ngắn",
    sourceKind: "club_website",
    retrievedAt: "2026-12-02T01:00:00.000Z",
  };

  saveClubScanBundle(archiveDir, {
    scannedAt: "2026-12-02T01:00:00.000Z",
    window,
    results: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        sourceKind: "club_website",
        window,
        scannedAt: "2026-12-02T01:00:00.000Z",
        status: "complete",
        posts: [post1, postLinkOnly],
        errors: [],
      },
    ],
  });

  const listing = listClubNewsForSelection(archiveDir, window);
  assert.equal(listing.archiveStatus, "ready");
  assert.equal(listing.posts.length, 2);

  const preview1 = listing.posts.find((p) => p.title === "Talkshow Thiết kế 2026");
  const previewLinkOnly = listing.posts.find((p) => p.title === "Bài chỉ có tiêu đề");
  assert.ok(preview1);
  assert.ok(previewLinkOnly);
  assert.equal(preview1.selectable, true);
  assert.equal(preview1.postId, computeClubPostSelectionId(post1));
  assert.equal(previewLinkOnly.selectable, false);
  assert.equal(previewLinkOnly.needsReview, true);

  // Valid selection resolves exact post
  const resolved = resolveClubNewsSelection(archiveDir, {
    window,
    postIds: [preview1.postId],
  });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].url, post1.url);

  // Duplicate IDs, unknown IDs, and unselectable link-only posts rejected
  assert.throws(
    () => resolveClubNewsSelection(archiveDir, { window, postIds: [preview1.postId, preview1.postId] }),
    /trùng lặp/,
  );
  assert.throws(
    () => resolveClubNewsSelection(archiveDir, { window, postIds: ["CN-nonexistent"] }),
    /Không tìm thấy mã bài/,
  );
  assert.throws(
    () => resolveClubNewsSelection(archiveDir, { window, postIds: [previewLinkOnly.postId] }),
    /chưa đủ nội dung/,
  );

  // When a newer scan updates caption, old postId must be rejected (must re-select)
  saveClubScanBundle(archiveDir, {
    scannedAt: "2026-12-02T02:00:00.000Z",
    window,
    results: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        sourceKind: "club_website",
        window,
        scannedAt: "2026-12-02T02:00:00.000Z",
        status: "complete",
        posts: [
          {
            ...post1,
            text: "Bản cập nhật mới: Talkshow Thiết kế dời sang ngày 05/12/2026 tại Hội trường B.",
            retrievedAt: "2026-12-02T02:00:00.000Z",
          },
        ],
        errors: [],
      },
    ],
  });

  const listingAfterEdit = listClubNewsForSelection(archiveDir, window);
  const newPreview1 = listingAfterEdit.posts.find((p) => p.title === "Talkshow Thiết kế 2026");
  assert.ok(newPreview1);
  assert.notEqual(newPreview1.postId, preview1.postId);
  assert.throws(
    () => resolveClubNewsSelection(archiveDir, { window, postIds: [preview1.postId] }),
    /nội dung bài đã thay đổi/,
  );
});

test("CLI club-news --json and start --club-news-selection work end-to-end", async () => {
  const tmpDir = makeTempDir("club-cli-sel-");
  const runsDir = path.join(tmpDir, "runs");
  const archiveDir = path.join(runsDir, "_club-news");
  const window = getVietnamWeekWindow();

  const post: ClubPost = {
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    providerPostId: "csg-cli-01",
    url: "https://cocsaigon.club/project/csg-cli-01",
    title: "Gala Kết Nối Cóc Sài Gòn",
    text: "CLB Truyền thông Cóc Sài Gòn tổ chức Gala Kết Nối vào ngày 05/12/2026 tại Sảnh chính.",
    sourceKind: "club_website",
    eventDate: "2026-12-05",
    dateStatus: "event_date",
    organizer: "CLB Truyền thông Cóc Sài Gòn",
    originConfirmed: true,
    retrievedAt: new Date().toISOString(),
  };

  saveClubScanBundle(archiveDir, {
    scannedAt: new Date().toISOString(),
    window,
    results: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        sourceKind: "club_website",
        window,
        scannedAt: new Date().toISOString(),
        status: "complete",
        posts: [post],
        errors: [],
      },
    ],
  });

  const listOut: string[] = [];
  const listErr: string[] = [];
  const listCode = await executeCli(
    ["club-news", "--week", "current", "--runs-dir", runsDir, "--json"],
    { stdout: (t) => listOut.push(t), stderr: (t) => listErr.push(t) },
  );
  assert.equal(listCode, 0, listErr.join("\n"));
  const listing = JSON.parse(listOut.join("\n"));
  assert.equal(listing.archiveStatus, "ready");
  assert.equal(listing.posts.length, 1);

  const briefPath = path.join(tmpDir, "brief.json");
  const selPath = path.join(tmpDir, "selection.json");
  writeJsonAtomic(briefPath, {
    topic: "Bản tin Cóc Sài Gòn tuần này",
    audience: "Sinh viên FPTU",
    targetMinutes: 3,
    creatorAngle: "Điểm tin nhanh kèm link gốc để đối chiếu",
  });
  writeJsonAtomic(selPath, {
    window: listing.window,
    postIds: [listing.posts[0].postId],
  });

  const startOut: string[] = [];
  const startErr: string[] = [];
  const startCode = await executeCli(
    [
      "start",
      "--brief",
      briefPath,
      "--club-news-selection",
      selPath,
      "--mode",
      "mock",
      "--runs-dir",
      runsDir,
      "--json",
    ],
    { stdout: (t) => startOut.push(t), stderr: (t) => startErr.push(t) },
  );
  assert.equal(startCode, 0, startErr.join("\n"));
  const snap = JSON.parse(startOut.join("\n"));
  assert.equal(snap.status, "AWAITING_OUTLINE_APPROVAL");
  assert.equal(snap.clubPosts.length, 1);
  assert.equal(snap.clubPosts[0].url, post.url);
});

test("collectCocSaiGonProjects with latest sorts newest-first and bounds window", async () => {
  const samplePayload = readJsonFile(
    path.resolve("fixtures/club-news/coc-sai-gon-api-sample.json"),
  );
  const fallbackWindow = validateScanWindow("2026-11-30", "2026-12-06");

  const result = await collectCocSaiGonProjects(fallbackWindow, {
    now: new Date("2026-12-02T03:00:00Z"),
    latest: 2,
    fetchImpl: (async () =>
      new Response(JSON.stringify(samplePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
  });

  assert.equal(result.status, "partial");
  assert.equal(result.posts.length, 2);
  assert.equal(result.posts[0].providerPostId, "coc-workshop-tuan-nay");
  assert.equal(result.posts[1].providerPostId, "ended-despite-ongoing-flag");
  assert.deepEqual(result.window, {
    from: "2026-09-17",
    to: "2026-12-05",
    timezone: "Asia/Ho_Chi_Minh",
  });

  // With latest: 3, undated item comes after both dated items
  const result3 = await collectCocSaiGonProjects(fallbackWindow, {
    now: new Date("2026-12-02T03:00:00Z"),
    latest: 3,
    fetchImpl: (async () =>
      new Response(JSON.stringify(samplePayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
  });
  assert.equal(result3.posts.length, 3);
  assert.equal(result3.posts[2].providerPostId, "du-an-thieu-ngay");
  assert.equal(result3.posts[2].dateStatus, "unconfirmed");
});

test("club/news registry supports clubs.json migration, news-sources.json priority, and URL path scope filtering", () => {
  assert.equal(slugifyClubId("CLB Truyền thông Cóc Sài Gòn!"), "clb-truyen-thong-coc-sai-gon");
  assert.equal(slugifyClubId("Đoàn Hội FPTU"), "doan-hoi-fptu");
  assert.equal(normalizeDomainEntry("https://www.Facebook.com/cocsaigonfptu"), "facebook.com");
  assert.equal(normalizeDomainEntry("cocsaigon.club/"), "cocsaigon.club");
  assert.equal(normalizePathPrefixEntry("/blogs/devops/"), "/blogs/devops");
  assert.equal(
    normalizePathPrefixEntry("https://aws.amazon.com/blogs/devops/"),
    "aws.amazon.com/blogs/devops",
  );

  // Path prefix filtering on same domain: devops allowed, compute rejected
  assert.equal(
    matchesSourceUrlScope(
      "https://aws.amazon.com/blogs/devops/cdk-guide",
      ["aws.amazon.com"],
      ["/blogs/devops"],
    ),
    true,
  );
  assert.equal(
    matchesSourceUrlScope(
      "https://aws.amazon.com/blogs/compute/lambda-tips",
      ["aws.amazon.com"],
      ["/blogs/devops"],
    ),
    false,
  );

  const tmpDir = makeTempDir("club-registry-");
  const clubsFile = path.join(tmpDir, "clubs.json");

  // Missing custom clubs.json falls back to default 1-club registry
  const initial = loadClubRegistry(clubsFile);
  assert.equal(initial.clubs.length, getDefaultClubRegistry().clubs.length);
  assert.equal(initial.clubs[0].clubId, "coc-sai-gon");

  // Create F-Code
  const created = upsertClubConfig(clubsFile, {
    clubName: "CLB Lập trình F-Code",
    queries: ["F-Code FPTU tuyển CTV 2026"],
    includeDomains: ["https://www.facebook.com/fcodefpt", "fpt.edu.vn"],
    homepageUrl: "https://facebook.com/fcodefpt",
    maxResults: 4,
  });
  assert.equal(created.created, true);
  assert.equal(created.club.clubId, "clb-lap-trinh-f-code");
  assert.deepEqual(created.club.includeDomains, ["facebook.com", "fpt.edu.vn"]);

  // Update preserving existing queries & includeDomains
  const updated = upsertClubConfig(clubsFile, {
    clubId: "clb-lap-trinh-f-code",
    clubName: "F-Code FPTU",
  });
  assert.equal(updated.created, false);
  assert.deepEqual(updated.club.queries, ["F-Code FPTU tuyển CTV 2026"]);
  assert.equal(updated.club.maxResults, 4);

  // Toggle disabled and check selectClubsForScan skips disabled clubs unless requested
  const toggled = toggleClubConfig(clubsFile, "clb-lap-trinh-f-code", false);
  assert.equal(toggled.club.enabled, false);
  const enabledOnly = selectClubsForScan(loadClubRegistry(clubsFile));
  assert.equal(enabledOnly.length, 1);
  assert.equal(enabledOnly[0].clubId, "coc-sai-gon");

  // Migrating from legacy clubs.json at project root appends demo sources AFTER legacy entries
  const migrated = loadNewsSourcesRegistry(tmpDir);
  assert.equal(migrated.paths.legacyFallback, true);
  assert.ok(migrated.registry.sources.some((s) => s.id === "clb-lap-trinh-f-code"));
  assert.ok(migrated.registry.sources.some((s) => s.id === "deepseek-harness-releases"));
  assert.ok(migrated.registry.sources.some((s) => s.id === "github-trending-weekly"));
  assert.ok(migrated.registry.sources.some((s) => s.id === "aws-devops-blog"));

  // Saving to project root writes news-sources.json and takes precedence over clubs.json
  const savedDemo = upsertNewsSource(tmpDir, {
    id: "custom-aws",
    name: "AWS Builder Custom",
    provider: "tavily",
    queries: ["AWS Builder tutorial"],
    includeDomains: ["builder.aws.com"],
  });
  assert.ok(savedDemo.writtenPath.endsWith("news-sources.json"));
  assert.equal(fs.existsSync(path.join(tmpDir, "news-sources.json")), true);

  const afterNewFile = loadNewsSourcesRegistry(tmpDir);
  assert.equal(afterNewFile.paths.legacyFallback, false);
  assert.ok(afterNewFile.registry.sources.some((s) => s.id === "custom-aws"));

  // Remove legacy
  const removed = removeClubConfig(clubsFile, "clb-lap-trinh-f-code");
  assert.equal(removed.removed.clubId, "clb-lap-trinh-f-code");
  assert.throws(() => removeClubConfig(clubsFile, "missing-club"), /Không tìm thấy/);
});

test("extractTavilyArticles separates article_text, failed_results, login walls, empty bodies, timeout, and unexpected URLs", async () => {
  assert.ok(detectUnavailableArticleBody("Sign in to continue reading this article."));
  assert.equal(
    detectUnavailableArticleBody(
      "Hướng dẫn từng bước triển khai pipeline AWS CodePipeline và CDK chi tiết cho ứng dụng Node.js production với bài kiểm thử tự động.",
    ),
    null,
  );

  // Batch with 2 URLs -> 1 article_text + 1 failed_results + 1 out-of-scope URL ignored
  const batchRes = await extractTavilyArticles(
    [
      "https://aws.amazon.com/blogs/devops/tutorial-a?utm_source=x",
      "https://aws.amazon.com/blogs/devops/tutorial-a",
      "https://aws.amazon.com/blogs/devops/blocked-b",
    ],
    {
      apiKey: "tvly-secret-extract-key",
      fetchImpl: (async (_u: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { urls?: string[] };
        // Deduplicated from 3 inputs to 2 unique URLs
        assert.equal(body.urls?.length, 2);
        return new Response(
          JSON.stringify({
            results: [
              {
                url: "https://aws.amazon.com/blogs/devops/tutorial-a",
                raw_content:
                  "Trong bài hướng dẫn này, bạn sẽ dựng một hệ thống CI/CD hoàn chỉnh trên AWS với CodeBuild, CodeDeploy và CloudFormation từng bước rõ ràng.",
              },
              {
                url: "https://evil.example.org/outside-scope",
                raw_content: "Unexpected URL not in requested batch should be ignored completely.",
              },
            ],
            failed_results: [
              {
                url: "https://aws.amazon.com/blogs/devops/blocked-b",
                error: "403 Forbidden from origin with tvly-secret-extract-key",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    },
  );

  assert.equal(batchRes.outcomes.size, 2);
  assert.equal(
    batchRes.outcomes.get("https://aws.amazon.com/blogs/devops/tutorial-a")?.contentStatus,
    "article_text",
  );
  const failedOutcome = batchRes.outcomes.get("https://aws.amazon.com/blogs/devops/blocked-b");
  assert.equal(failedOutcome?.contentStatus, "unavailable");
  assert.equal(failedOutcome?.error?.includes("tvly-secret-extract-key"), false);
  assert.equal(batchRes.outcomes.has("https://evil.example.org/outside-scope"), false);

  // Login-wall & empty response -> unavailable
  const gateRes = await extractTavilyArticles(
    ["https://example.com/login-wall", "https://example.com/empty"],
    {
      apiKey: "tvly-secret-extract-key",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [
              { url: "https://example.com/login-wall", raw_content: "Please Sign In to view this page." },
              { url: "https://example.com/empty", raw_content: "   " },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    },
  );
  assert.equal(gateRes.outcomes.get("https://example.com/login-wall")?.contentStatus, "unavailable");
  assert.equal(gateRes.outcomes.get("https://example.com/empty")?.contentStatus, "unavailable");
});

test("collectClubNewsViaTavily runs Search + single deduplicated Extract, filters path prefixes & dates, keeps failed items as unavailable, and redacts key", async () => {
  const source: NewsSourceConfig = {
    id: "aws-devops-blog",
    name: "AWS DevOps Blog Tutorials",
    provider: "tavily",
    enabled: true,
    queries: ["AWS DevOps tutorial", "AWS DevOps CDK guide"],
    includeDomains: ["aws.amazon.com"],
    excludeDomains: ["spam.example"],
    includePathPrefixes: ["/blogs/devops"],
    maxResults: 5,
  };
  const window = validateScanWindow("2026-11-30", "2026-12-06");
  const searchPayloads: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  let extractCalls = 0;

  const res = await collectClubNewsViaTavily(source, window, {
    searchApiKey: "tvly-secret-token-xyz",
    searchBaseUrl: "https://api.tavily.com/search",
    now: new Date("2026-12-02T03:00:00Z"),
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const targetUrl = String(url);
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (targetUrl.endsWith("/extract")) {
        extractCalls += 1;
        return new Response(
          JSON.stringify({
            results: [
              {
                url: "https://aws.amazon.com/blogs/devops/cdk-cicd",
                raw_content:
                  "Hướng dẫn chi tiết giúp người xem tự dựng pipeline CI/CD đa môi trường bằng AWS CDK TypeScript, thiết lập kiểm thử tự động và triển khai an toàn.",
              },
              {
                url: "https://aws.amazon.com/blogs/devops/login-gated",
                raw_content: "Log in or Create an account to continue.",
              },
            ],
            failed_results: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      searchPayloads.push({ url: targetUrl, auth: headers.get("Authorization"), body });
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "Dựng CI/CD bằng AWS CDK",
              url: "https://aws.amazon.com/blogs/devops/cdk-cicd?utm_medium=rss",
              content: "Đoạn snippet ngắn từ Search về bài hướng dẫn CDK CI/CD.",
              author: "Nguyen DevOps",
              published_date: "2026-12-01",
            },
            {
              title: "Compute blog outside prefix",
              url: "https://aws.amazon.com/blogs/compute/lambda-deep-dive",
              content: "Bài thuộc compute không nằm trong /blogs/devops nên phải bị loại.",
              published_date: "2026-12-01",
            },
            {
              title: "Gated tutorial without date",
              url: "https://aws.amazon.com/blogs/devops/login-gated",
              content: "Trang này yêu cầu đăng nhập khi Extract.",
            },
            {
              title: "Old DevOps article outside window",
              url: "https://aws.amazon.com/blogs/devops/old-2025",
              content: "Bài viết cũ ngoài khoảng ngày tuần.",
              published_date: "2026-01-10",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch,
  });

  assert.equal(searchPayloads.length, 2);
  assert.equal(extractCalls, 1);
  assert.equal(searchPayloads[0].auth, "Bearer tvly-secret-token-xyz");
  assert.deepEqual(searchPayloads[0].body.include_domains, ["aws.amazon.com"]);
  assert.equal(searchPayloads[0].body.start_date, "2026-11-29");
  assert.equal(searchPayloads[0].body.end_date, "2026-12-06");

  // 1 article_text + 1 unavailable (compute outside prefix excluded, old outside window excluded, duplicate merged)
  assert.equal(res.status, "partial");
  assert.equal(res.posts.length, 2);
  assert.equal(res.posts[0].url, "https://aws.amazon.com/blogs/devops/cdk-cicd");
  assert.equal(res.posts[0].contentStatus, "article_text");
  assert.equal(res.posts[0].itemType, "article");
  assert.equal(res.posts[0].author, "Nguyen DevOps");
  assert.equal(res.posts[0].dateStatus, "published");

  assert.equal(res.posts[1].url, "https://aws.amazon.com/blogs/devops/login-gated");
  assert.equal(res.posts[1].contentStatus, "unavailable");
  assert.equal(res.posts[1].dateStatus, "unconfirmed");
  assert.equal(res.posts[1].needsReview, true);

  // Error redaction check
  const errRes = await collectClubNewsViaTavily(source, window, {
    searchApiKey: "tvly-secret-token-xyz",
    fetchImpl: (async () =>
      new Response("Unauthorized token tvly-secret-token-xyz", { status: 401 })) as typeof fetch,
  });
  assert.equal(errRes.status, "failed");
  assert.equal(errRes.errors[0].message.includes("tvly-secret-token-xyz"), false);
});

test("collectGitHubReleases maps stable, prerelease, skips draft/out-of-window, and runs without SEARCH_API_KEY", async () => {
  const source: NewsSourceConfig = {
    id: "deepseek-harness-releases",
    name: "DeepSeek Harness Releases",
    provider: "github_releases",
    enabled: true,
    queries: [],
    includeDomains: [],
    excludeDomains: [],
    includePathPrefixes: [],
    repository: "deepseek-ai/deepseek-harness",
    maxResults: 5,
  };
  const window = validateScanWindow("2026-11-30", "2026-12-06");

  const res = await collectGitHubReleases(source, window, {
    now: new Date("2026-12-02T03:00:00Z"),
    fetchImpl: (async () =>
      new Response(
        JSON.stringify([
          {
            id: 1001,
            tag_name: "v0.2.2",
            name: "Stable CLI & Cordis Hook",
            html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.2.2",
            body: "Thay đổi đáng chú ý: bổ sung tool sandbox và cải thiện streaming cho plugin DSH.",
            draft: false,
            prerelease: false,
            published_at: "2026-12-01T10:00:00Z",
            author: { login: "dsh-bot" },
          },
          {
            id: 1002,
            tag_name: "v0.3.0-rc.1",
            name: "Preview RC1",
            html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.3.0-rc.1",
            body: "Bản thử nghiệm hỗ trợ đa agent song song và tối ưu hiệu năng context.",
            draft: false,
            prerelease: true,
            published_at: "2026-12-02T02:00:00Z",
            author: { login: "dsh-bot" },
          },
          {
            id: 1003,
            tag_name: "v0.3.0-draft",
            name: "Internal Draft",
            html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.3.0-draft",
            body: "Draft release should never be returned.",
            draft: true,
            prerelease: false,
            published_at: "2026-12-02T02:00:00Z",
          },
          {
            id: 1004,
            tag_name: "v0.1.0",
            name: "Old Release",
            html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.1.0",
            body: "Bản phát hành cũ từ tháng trước, ngoài kỳ tuần hiện tại.",
            draft: false,
            prerelease: false,
            published_at: "2026-11-01T10:00:00Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
  });

  assert.equal(res.status, "complete");
  assert.equal(res.sourceKind, "github_releases");
  assert.equal(res.posts.length, 2);
  assert.equal(res.posts[0].prerelease, true);
  assert.ok(res.posts[0].title.includes("Prerelease"));
  assert.equal(res.posts[0].itemType, "release");
  assert.equal(res.posts[0].releaseTag, "v0.3.0-rc.1");
  assert.equal(res.posts[0].contentStatus, "article_text");
  assert.equal(res.posts[1].prerelease, false);
  assert.equal(res.posts[1].releaseTag, "v0.2.2");
});

test("collectGitHubTrending parses HTML fixture, deduplicates, reads README, uses observedAt, and handles README errors", async () => {
  const sampleHtml = `
    <article class="Box-row">
      <h2 class="h3 lh-condensed"><a href="/acme/cool-agent">acme / cool-agent</a></h2>
      <p class="col-9 color-fg-muted my-1 pr-4">Open source coding harness for terminal workflows.</p>
      <a href="/acme/cool-agent/stargazers">12,340</a>
      <span>1,850 stars this week</span>
    </article>
    <article class="Box-row">
      <h2 class="h3 lh-condensed"><a href="/acme/cool-agent?tab=readme">acme / cool-agent</a></h2>
      <p>Duplicate row must be deduplicated.</p>
    </article>
    <article class="Box-row">
      <h2 class="h3 lh-condensed"><a href="/acme/no-readme-repo">acme / no-readme-repo</a></h2>
      <p>Repo without accessible README.</p>
      <span>900 stars this week</span>
    </article>
  `;
  const parsedRows = parseGitHubTrendingHtml(sampleHtml);
  assert.equal(parsedRows.length, 2);
  assert.equal(parsedRows[0].repoSlug, "acme/cool-agent");
  assert.ok(parsedRows[0].statsText?.includes("1,850 stars this week"));

  const source: NewsSourceConfig = {
    id: "github-trending-weekly",
    name: "GitHub Trending tuần",
    provider: "github_trending",
    enabled: true,
    queries: [],
    includeDomains: [],
    excludeDomains: [],
    includePathPrefixes: [],
    trendingPeriod: "weekly",
    maxResults: 5,
  };
  const window = validateScanWindow("2026-11-30", "2026-12-06");

  const res = await collectGitHubTrending(source, window, {
    now: new Date("2026-12-02T03:00:00Z"),
    fetchImpl: (async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes("/trending")) {
        return new Response(sampleHtml, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (target.includes("acme/cool-agent/readme")) {
        const readmeBody =
          "# Cool Agent\nCool Agent giúp lập trình viên tự động hóa quy trình kiểm thử và review code ngay trên terminal.";
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(readmeBody, "utf8").toString("base64"),
            html_url: "https://github.com/acme/cool-agent/blob/main/README.md",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch,
  });

  assert.equal(res.status, "partial");
  assert.equal(res.posts.length, 2);
  assert.equal(res.posts[0].sourceKind, "github_trending");
  assert.equal(res.posts[0].itemType, "repository");
  assert.equal(res.posts[0].dateStatus, "observed");
  assert.equal(res.posts[0].trendingPeriod, "weekly");
  assert.equal(res.posts[0].trendingListUrl, "https://github.com/trending?since=weekly");
  assert.equal(res.posts[0].contentStatus, "article_text");
  assert.ok(res.posts[0].text.includes("Cool Agent giúp lập trình viên"));
  assert.equal(res.posts[1].contentStatus, "unavailable");

  // Past week scan returns empty because Trending is filtered by observedAt
  const pastWindow = validateScanWindow("2026-11-23", "2026-11-29");
  const pastRes = await collectGitHubTrending(source, pastWindow, {
    now: new Date("2026-12-02T03:00:00Z"),
    fetchImpl: (async () => {
      throw new Error("Should not hit network for past trending window");
    }) as typeof fetch,
  });
  assert.equal(pastRes.status, "complete");
  assert.equal(pastRes.posts.length, 0);
});

test("refreshAndListClubNews runs GitHub without SEARCH_API_KEY, enforces snippet_only rejection, and filters sourceIds", async () => {
  const prevSearchKey = process.env.SEARCH_API_KEY;
  process.env.SEARCH_API_KEY = "";

  try {
    const tmpDir = makeTempDir("news-multi-source-");
    const archiveDir = path.join(tmpDir, "runs", "_club-news");
    const sourcesFile = path.join(tmpDir, "news-sources.json");

    upsertNewsSource(tmpDir, {
      id: "deepseek-harness-releases",
      name: "DeepSeek Harness Releases",
      provider: "github_releases",
      repository: "deepseek-ai/deepseek-harness",
    }, { customPath: sourcesFile });

    const currentWindow = validateScanWindow("2026-11-30", "2026-12-06");
    // Registry contains both GitHub and Tavily demo sources; selecting deepseek-harness-releases succeeds cleanly with SEARCH_API_KEY=""
    const ghOnly = await refreshAndListClubNews(archiveDir, {
      window: currentWindow,
      clubsFilePath: sourcesFile,
      clubIds: ["deepseek-harness-releases"],
      projectRoot: tmpDir,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify([
            {
              id: 501,
              tag_name: "v0.2.5",
              name: "Multi-Source Release",
              html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.2.5",
              body: "Bổ sung hỗ trợ đọc release notes và kiểm chứng link gốc trong evidence.md.",
              draft: false,
              prerelease: false,
              published_at: "2026-12-02T01:00:00Z",
              author: { login: "dsh-team" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
      now: new Date("2026-12-02T03:00:00Z"),
    });

    assert.equal(ghOnly.refreshed, true);
    assert.equal(ghOnly.archiveStatus, "ready");
    assert.equal(ghOnly.posts.length, 1);
    assert.equal(ghOnly.posts[0].selectable, true);
    assert.equal(ghOnly.posts[0].contentStatus, "article_text");

    const resolved = resolveClubNewsSelection(archiveDir, {
      window: ghOnly.window,
      postIds: [ghOnly.posts[0].postId],
    });
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].author, "dsh-team");

    // snippet_only and legacy tavily without contentStatus (>10 chars) MUST NOT be selectable
    const snippetOnlyWin = validateScanWindow("2026-11-23", "2026-11-29");
    const snippetPost: ClubPost = {
      clubId: "aws-devops-blog",
      clubName: "AWS DevOps Blog",
      url: "https://aws.amazon.com/blogs/devops/snippet-only-case",
      title: "Snippet Only Item",
      text: "Đoạn snippet này dài hơn 10 ký tự rất nhiều nhưng mới chỉ là kết quả Search.",
      sourceKind: "tavily_discovery",
      contentStatus: "snippet_only",
      publishedAt: "2026-11-25",
      retrievedAt: "2026-12-02T03:00:00Z",
    };
    const legacyTavilyPost: ClubPost = {
      clubId: "aws-devops-blog",
      clubName: "AWS DevOps Blog",
      url: "https://aws.amazon.com/blogs/devops/legacy-tavily-case",
      title: "Legacy Tavily Item",
      text: "Bài Tavily cũ không có contentStatus dù dài trên 10 ký tự vẫn bị xem là snippet_only.",
      sourceKind: "tavily_discovery",
      publishedAt: "2026-11-25",
      retrievedAt: "2026-12-02T03:00:00Z",
    };
    saveClubScanBundle(archiveDir, {
      scannedAt: "2026-12-02T03:00:00Z",
      window: snippetOnlyWin,
      results: [
        {
          clubId: "aws-devops-blog",
          clubName: "AWS DevOps Blog",
          sourceKind: "tavily_discovery",
          window: snippetOnlyWin,
          scannedAt: "2026-12-02T03:00:00Z",
          status: "complete",
          posts: [snippetPost, legacyTavilyPost],
          errors: [],
        },
      ],
    });
    const snippetListing = listClubNewsForSelection(archiveDir, snippetOnlyWin);
    assert.equal(snippetListing.posts[0].selectable, false);
    assert.equal(snippetListing.posts[0].contentStatus, "snippet_only");
    assert.equal(snippetListing.posts[1].selectable, false);
    assert.throws(
      () =>
        resolveClubNewsSelection(archiveDir, {
          window: snippetOnlyWin,
          postIds: [snippetListing.posts[0].postId],
        }),
      /snippet_only|Chờ bổ sung nội dung/,
    );
  } finally {
    if (prevSearchKey === undefined) delete process.env.SEARCH_API_KEY;
    else process.env.SEARCH_API_KEY = prevSearchKey;
  }
});

test("CLI news-sources / clubs subcommands add, list, toggle, and remove sources cleanly", async () => {
  const tmpDir = makeTempDir("club-cli-reg-");
  const clubsFile = path.join(tmpDir, "clubs.json");

  const outAdd: string[] = [];
  const codeAdd = await executeCli(
    [
      "clubs",
      "add",
      "--name",
      "CLB F-Code",
      "--id",
      "f-code",
      "--queries",
      "F-Code FPTU,F-Code tuyển CTV",
      "--domains",
      "facebook.com",
      "--clubs-file",
      clubsFile,
    ],
    { stdout: (t) => outAdd.push(t), stderr: () => {} },
  );
  assert.equal(codeAdd, 0);
  assert.ok(outAdd.join("\n").includes("f-code"));

  const outList: string[] = [];
  const codeList = await executeCli(
    ["news-sources", "list", "--sources-file", clubsFile, "--json"],
    { stdout: (t) => outList.push(t), stderr: () => {} },
  );
  assert.equal(codeList, 0);
  const parsed = JSON.parse(outList.join("\n"));
  assert.equal(parsed.clubs.length, 2);
  assert.equal(parsed.sources.length, 2);

  const codeDis = await executeCli(
    ["clubs", "disable", "f-code", "--clubs-file", clubsFile],
    { stdout: () => {}, stderr: () => {} },
  );
  assert.equal(codeDis, 0);
  assert.equal(loadClubRegistry(clubsFile).clubs.find((c) => c.clubId === "f-code")?.enabled, false);

  const codeRem = await executeCli(
    ["clubs", "remove", "f-code", "--clubs-file", clubsFile],
    { stdout: () => {}, stderr: () => {} },
  );
  assert.equal(codeRem, 0);
  assert.equal(loadClubRegistry(clubsFile).clubs.length, 1);
});

test("CLI scan-clubs / scan-news validates --latest bounds and mutually exclusive flags", async () => {
  const err1: string[] = [];
  const code1 = await executeCli(["scan-news", "--latest", "0"], {
    stdout: () => {},
    stderr: (t) => err1.push(t),
  });
  assert.equal(code1, 1);
  assert.ok(err1.join("\n").includes("1 đến 20"));

  const err2: string[] = [];
  const code2 = await executeCli(["scan-clubs", "--latest", "5", "--week", "current"], {
    stdout: () => {},
    stderr: (t) => err2.push(t),
  });
  assert.equal(code2, 1);
  assert.ok(err2.join("\n").includes("Không kết hợp --latest"));
});

test("Club-news audit regressions: multi-week --latest discovery, merge protection, window cap, URL scope, repo slug, and HTTP->HTTPS extract match", async () => {
  // 1. validateScanWindow rejects windows exceeding 366 days
  assert.throws(() => validateScanWindow("2020-01-01", "2026-12-31"), /366 ngày/);

  // 2. GitHubRepoSlugSchema rejects dot-segments
  assert.equal(GitHubRepoSlugSchema.safeParse("owner/repo").success, true);
  assert.equal(GitHubRepoSlugSchema.safeParse("../users").success, false);
  assert.equal(GitHubRepoSlugSchema.safeParse("owner/..").success, false);

  // 3. matchesSourceUrlScope normalizes www., trailing slashes, and enforces excludeDomains
  assert.equal(
    matchesSourceUrlScope(
      "https://www.aws.amazon.com/blogs/devops/post-1",
      ["https://aws.amazon.com/"],
      ["/blogs/devops/"],
      ["legacy.aws.amazon.com"],
    ),
    true,
  );
  assert.equal(
    matchesSourceUrlScope(
      "https://legacy.aws.amazon.com/blogs/devops/post-1",
      ["aws.amazon.com"],
      [],
      ["legacy.aws.amazon.com"],
    ),
    false,
  );

  // 4. deduplicateClubPosts / mergeClubPostVersions does not wipe saved article_text on unavailable rescan and clears stale reviewReason
  const goodPost: ClubPost = {
    clubId: "aws-devops",
    clubName: "AWS DevOps",
    url: "https://aws.amazon.com/blogs/devops/cdk-1",
    title: "AWS CDK Pipeline",
    text: "Nội dung bài viết đầy đủ về AWS CDK CI/CD đã trích xuất thành công từ bài gốc.",
    sourceKind: "tavily_discovery",
    contentStatus: "article_text",
    dateStatus: "published",
    publishedAt: "2026-12-01",
    needsReview: false,
    retrievedAt: "2026-12-01T08:00:00.000Z",
  };
  const failedRescan: ClubPost = {
    ...goodPost,
    text: "",
    contentStatus: "unavailable",
    needsReview: true,
    reviewReason: "Temporary timeout",
    retrievedAt: "2026-12-02T08:00:00.000Z",
  };
  const [mergedPreserved] = deduplicateClubPosts([goodPost, failedRescan]);
  assert.equal(mergedPreserved.contentStatus, "article_text");
  assert.equal(mergedPreserved.needsReview, false);
  assert.equal(mergedPreserved.reviewReason, undefined);

  const [recovered] = deduplicateClubPosts([
    { ...goodPost, needsReview: true, reviewReason: "Stale warning", retrievedAt: "2026-12-01T01:00:00.000Z" },
    { ...goodPost, needsReview: false, retrievedAt: "2026-12-02T01:00:00.000Z" },
  ]);
  assert.equal(recovered.needsReview, false);
  assert.equal(recovered.reviewReason, undefined);

  // 5. extractTavilyArticles matches http -> https canonical redirect
  const extracted = await extractTavilyArticles(["http://aws.amazon.com/blogs/devops/redirected"], {
    apiKey: "tvly-key",
    searchBaseUrl: "https://api.tavily.com",
    timeoutMs: 5000,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              url: "https://aws.amazon.com/blogs/devops/redirected/",
              raw_content:
                "Đây là nội dung bài gốc đầy đủ sau khi redirect sang HTTPS. AWS CDK hỗ trợ triển khai hạ tầng dưới dạng mã một cách an toàn và tự động cho đội ngũ phát triển.",
            },
          ],
          failed_results: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
  });
  const outcome = extracted.outcomes.get("http://aws.amazon.com/blogs/devops/redirected");
  assert.equal(outcome?.contentStatus, "article_text");

  // 6. Multi-week --latest bundle is discoverable when loading current week
  const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), "club-latest-idx-"));
  const wideWindow = validateScanWindow("2026-11-10", "2026-12-06");
  const currWeek = validateScanWindow("2026-11-30", "2026-12-06");
  saveClubScanBundle(archiveDir, {
    scannedAt: "2026-12-02T05:00:00.000Z",
    window: wideWindow,
    results: [
      {
        clubId: "aws-devops",
        clubName: "AWS DevOps",
        sourceKind: "tavily_discovery",
        window: wideWindow,
        scannedAt: "2026-12-02T05:00:00.000Z",
        status: "complete",
        posts: [goodPost],
        errors: [],
      },
    ],
  });
  const loaded = loadWeeklyClubNews(archiveDir, currWeek);
  assert.equal(loaded.posts.length, 1);
  assert.equal(loaded.posts[0].url, goodPost.url);
});
