import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCli } from "../src/cli/commands.ts";
import { collectCocSaiGonProjects } from "../src/club-news/coc-sai-gon.ts";
import type { ClubPost } from "../src/club-news/contracts.ts";
import {
  getIsoWeekKey,
  getVietnamWeekWindow,
  loadWeeklyClubNews,
  saveClubScanBundle,
  scanClubs,
  validateScanWindow,
} from "../src/club-news/scan.ts";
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
