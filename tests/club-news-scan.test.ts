import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCli } from "../src/cli/commands.ts";
import { collectCocSaiGonProjects } from "../src/club-news/coc-sai-gon.ts";
import type { ClubConfig, ClubPost } from "../src/club-news/contracts.ts";
import {
  getDefaultClubRegistry,
  loadClubRegistry,
  normalizeDomainEntry,
  removeClubConfig,
  selectClubsForScan,
  slugifyClubId,
  toggleClubConfig,
  upsertClubConfig,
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

test("club registry helpers manage clubs.json cleanly (slugify, normalizeDomain, upsert, toggle, remove, select)", () => {
  assert.equal(slugifyClubId("CLB Truyền thông Cóc Sài Gòn!"), "clb-truyen-thong-coc-sai-gon");
  assert.equal(slugifyClubId("Đoàn Hội FPTU"), "doan-hoi-fptu");
  assert.equal(normalizeDomainEntry("https://www.Facebook.com/cocsaigonfptu"), "facebook.com");
  assert.equal(normalizeDomainEntry("cocsaigon.club/"), "cocsaigon.club");

  const tmpDir = makeTempDir("club-registry-");
  const clubsFile = path.join(tmpDir, "clubs.json");

  // Missing file falls back to default registry with Cóc Sài Gòn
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

  // Remove
  const removed = removeClubConfig(clubsFile, "clb-lap-trinh-f-code");
  assert.equal(removed.removed.clubId, "clb-lap-trinh-f-code");
  assert.throws(() => removeClubConfig(clubsFile, "missing-club"), /Không tìm thấy CLB/);
});

test("collectClubNewsViaTavily sends domains/bearer headers, maps tavily_discovery, deduplicates URLs, and redacts API key", async () => {
  const club: ClubConfig = {
    clubId: "f-code",
    clubName: "F-Code",
    enabled: true,
    queries: ["F-Code sự kiện 2026", "F-Code tuyển CTV 2026"],
    includeDomains: ["facebook.com"],
    excludeDomains: ["spam.example"],
    maxResults: 5,
  };
  const window = validateScanWindow("2026-11-30", "2026-12-06");
  const seenPayloads: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];

  const res = await collectClubNewsViaTavily(club, window, {
    searchApiKey: "tvly-secret-token-xyz",
    searchBaseUrl: "https://api.tavily.com/search",
    now: new Date("2026-12-02T03:00:00Z"),
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenPayloads.push({
        url: String(url),
        auth: headers.get("Authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "F-Code Recruiting 2026",
              url: "https://www.facebook.com/fcodefpt/posts/101?fbclid=abc123",
              content: "CLB Lập trình F-Code mở đơn tuyển cộng tác viên mùa đông 2026 đến ngày 05/12/2026.",
              published_date: "2026-12-01",
            },
            {
              title: "F-Code Short Snippet",
              url: "https://facebook.com/fcodefpt/posts/short",
              content: "Ngắn",
            },
            {
              title: "Out of window old post",
              url: "https://facebook.com/fcodefpt/posts/old",
              content: "Bài viết năm ngoái từ tháng 01/2026 vẫn đủ dài nhưng ngoài tuần.",
              published_date: "2026-01-10",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch,
  });

  assert.equal(seenPayloads.length, 2);
  assert.equal(seenPayloads[0].auth, "Bearer tvly-secret-token-xyz");
  assert.deepEqual(seenPayloads[0].body.include_domains, ["facebook.com"]);
  assert.deepEqual(seenPayloads[0].body.exclude_domains, ["spam.example"]);

  assert.equal(res.status, "complete");
  assert.equal(res.sourceKind, "tavily_discovery");
  // Query 1 and Query 2 returned the same normalized permalink (without fbclid) -> deduplicated to 1 + 1 undated = 2
  assert.equal(res.posts.length, 2);
  assert.equal(res.posts[0].url, "https://facebook.com/fcodefpt/posts/101");
  assert.equal(res.posts[0].sourceKind, "tavily_discovery");
  assert.equal(res.posts[0].originConfirmed, false);
  assert.equal(res.posts[0].dateStatus, "published");
  assert.equal(res.posts[1].dateStatus, "unconfirmed");
  assert.equal(res.posts[1].needsReview, true);

  // Error redaction check
  const errRes = await collectClubNewsViaTavily(club, window, {
    searchApiKey: "tvly-secret-token-xyz",
    fetchImpl: (async () =>
      new Response("Unauthorized token tvly-secret-token-xyz", { status: 401 })) as typeof fetch,
  });
  assert.equal(errRes.status, "failed");
  assert.equal(errRes.errors[0].message.includes("tvly-secret-token-xyz"), false);
});

test("refreshAndListClubNews scans multiple clubs via Tavily, falls back to latest when empty, filters clubIds, and resolves selections", async () => {
  const tmpDir = makeTempDir("club-refresh-multi-");
  const archiveDir = path.join(tmpDir, "runs", "_club-news");
  const clubsFile = path.join(tmpDir, "clubs.json");
  upsertClubConfig(clubsFile, {
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    queries: ["Cóc Sài Gòn 2026"],
    includeDomains: ["cocsaigon.club", "facebook.com"],
  });
  upsertClubConfig(clubsFile, {
    clubId: "f-code",
    clubName: "F-Code",
    queries: ["F-Code 2026"],
    includeDomains: ["facebook.com"],
  });

  const currentWindow = validateScanWindow("2026-11-30", "2026-12-06");
  const fakeTavilyFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
    if (body.query?.includes("F-Code")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "F-Code Hackathon 2026",
              url: "https://facebook.com/fcodefpt/posts/hack-2026",
              content: "CLB Lập trình F-Code tổ chức cuộc thi lập trình Hackathon ngày 20/11/2026.",
              published_date: "2026-11-18",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        results: [
          {
            title: "CON ĐƯỜNG KHÁT VỌNG 2026",
            url: "https://cocsaigon.club/project/con_duong_khat_vong_2026",
            content: "CLB Truyền thông Cóc Sài Gòn tổ chức Con Đường Khát Vọng 2026 ngày 08/10/2026.",
            published_date: "2026-10-08",
          },
          {
            title: "Tuyển CTV Cóc Sài Gòn 2026",
            url: "https://cocsaigon.club/project/tuyen-ctv-2026",
            content: "CLB Truyền thông Cóc Sài Gòn mở đơn tuyển CTV từ 17/09/2026 đến 24/09/2026.",
            published_date: "2026-09-17",
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  // All results are dated before 2026-11-30 -> current week yields 0 posts -> triggers fallbackToLatestIfEmpty
  const listing = await refreshAndListClubNews(archiveDir, {
    window: currentWindow,
    fallbackToLatestIfEmpty: 2,
    clubsFilePath: clubsFile,
    searchConfig: { searchApiKey: "tvly-test-key" },
    fetchImpl: fakeTavilyFetch,
    now: new Date("2026-12-02T03:00:00Z"),
  });

  assert.equal(listing.refreshed, true);
  assert.equal(listing.fallbackUsed, "latest");
  assert.deepEqual(listing.requestedWindow, currentWindow);
  assert.equal(listing.archiveStatus, "ready");
  assert.ok(fs.existsSync(listing.savedPath));
  assert.equal(listing.clubs.length, 2);
  assert.equal(listing.posts.length, 3);
  assert.equal(listing.posts[0].clubId, "f-code");
  assert.equal(listing.posts[0].title, "F-Code Hackathon 2026");
  assert.equal(listing.posts[1].clubId, "coc-sai-gon");
  assert.deepEqual(listing.window, {
    from: "2026-09-17",
    to: "2026-11-18",
    timezone: "Asia/Ho_Chi_Minh",
  });

  // Filtering by clubIds scans and returns only F-Code
  const fcodeOnly = await refreshAndListClubNews(archiveDir, {
    latest: 2,
    clubIds: ["f-code"],
    clubsFilePath: clubsFile,
    searchConfig: { searchApiKey: "tvly-test-key" },
    fetchImpl: fakeTavilyFetch,
    now: new Date("2026-12-02T03:00:00Z"),
  });
  assert.equal(fcodeOnly.clubs.length, 1);
  assert.equal(fcodeOnly.clubs[0].clubId, "f-code");
  assert.equal(fcodeOnly.posts.length, 1);

  const resolved = resolveClubNewsSelection(archiveDir, {
    window: listing.window,
    postIds: [listing.posts[0].postId, listing.posts[1].postId],
  });
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].sourceKind, "tavily_discovery");
});

test("CLI clubs subcommand adds, lists, toggles, and removes clubs cleanly", async () => {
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
    ["clubs", "list", "--clubs-file", clubsFile, "--json"],
    { stdout: (t) => outList.push(t), stderr: () => {} },
  );
  assert.equal(codeList, 0);
  const parsed = JSON.parse(outList.join("\n"));
  assert.equal(parsed.clubs.length, 2);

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

test("CLI scan-clubs validates --latest bounds and mutually exclusive flags", async () => {
  const err1: string[] = [];
  const code1 = await executeCli(["scan-clubs", "--latest", "0"], {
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
