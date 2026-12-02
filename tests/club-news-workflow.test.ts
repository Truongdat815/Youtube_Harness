import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockModelAdapter } from "../src/adapters/model.ts";
import { MockSearchAdapter } from "../src/adapters/search.ts";
import { executeCli } from "../src/cli/commands.ts";
import { buildClubSourceBundle, extractVerbatimClubPassages } from "../src/club-news/sources.ts";
import type { ClubPost } from "../src/club-news/contracts.ts";
import type { CreatorBrief } from "../src/contracts.ts";
import { findUncoveredNumericWarnings } from "../src/evidence/warnings.ts";
import { wrapUntrustedPassages } from "../src/prompts/guard.ts";
import { buildOutlinePrompt } from "../src/prompts/outline.ts";
import { RunStore } from "../src/run-store.ts";
import { readJsonFile, writeJsonAtomic } from "../src/utils/fs.ts";
import { normalizeHttpUrl } from "../src/utils/url.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

function makeIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (t: string) => out.push(t),
      stderr: (t: string) => err.push(t),
    },
  };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const CLUB_BRIEF: CreatorBrief = {
  topic: "Bản tin CLB tuần đầu tháng 12",
  audience: "Sinh viên FPTU TP.HCM",
  targetMinutes: 3,
  creatorAngle: "Điểm nhanh hoạt động nổi bật tuần này kèm hạn đăng ký để sinh viên không bỏ lỡ",
  creatorExperiences: [],
  referenceFiles: [],
  previousScripts: [],
  constraints: ["Giữ ngắn gọn trong 3 phút"],
  researchQuestions: [],
  keywords: ["Cóc Sài Gòn", "bản tin CLB"],
};

test("normalizeHttpUrl collapses Facebook mobile/web hosts and tracking params", () => {
  const desktop = normalizeHttpUrl(
    "https://www.facebook.com/cocsaigonfptu/posts/12345?fbclid=abc&utm_source=fb",
  );
  const mobile = normalizeHttpUrl(
    "https://m.facebook.com/cocsaigonfptu/posts/12345/?mibextid=ZbWKwL&__cft__[0]=xyz&__tn__=%2CO",
  );
  const web = normalizeHttpUrl("https://web.facebook.com/cocsaigonfptu/posts/12345");
  assert.equal(desktop, "https://facebook.com/cocsaigonfptu/posts/12345");
  assert.equal(mobile, desktop);
  assert.equal(web, desktop);
});

test("buildClubSourceBundle deduplicates variants, keeps verbatim facts <= 360 chars, and preserves organizer originConfirmed", () => {
  const fixturePosts = readJsonFile<ClubPost[]>(
    path.resolve("fixtures/club-news/selected-posts.json"),
  );
  const bundle = buildClubSourceBundle(fixturePosts);

  // 4 items -> 1 duplicate Facebook URL/providerPostId merged -> 3 unique sources
  assert.equal(bundle.sources.length, 3);

  // First source is third-party recruitment shared on Cóc Sài Gòn -> keeps F-Code organizer and originConfirmed=false
  const fcodeSource = bundle.sources.find((s) => s.title.includes("F-Code"));
  assert.ok(fcodeSource);
  assert.equal(fcodeSource.authorOrOrg, "CLB Lập trình F-Code");
  assert.equal(fcodeSource.originConfirmed, false);
  assert.equal(
    fcodeSource.normalizedUrl,
    "https://facebook.com/cocsaigonfptu/posts/pfbid02fcode2026",
  );

  // Official Cóc Sài Gòn post has originConfirmed=true
  const csgRecap = bundle.sources.find((s) => s.title.includes("tri ân"));
  assert.ok(csgRecap);
  assert.equal(csgRecap.authorOrOrg, "CLB Truyền thông Cóc Sài Gòn");
  assert.equal(csgRecap.originConfirmed, true);

  // Every club passage is <= 360 chars, verbatim from original post, and max 2 per post
  const workshopSource = bundle.sources.find((s) => s.title.includes("Workshop"));
  assert.ok(workshopSource);
  const workshopPassages = bundle.passages.filter((p) => p.sourceId === workshopSource.sourceId);
  assert.equal(workshopPassages.length, 2);
  for (const p of workshopPassages) {
    assert.ok(p.text.length <= 360);
  }
  // Second excerpt captures eventDate/registrationDeadline from end of long caption
  assert.ok(
    workshopPassages.some((p) => p.text.includes("18/12/2026") && p.text.includes("14/12/2026")),
  );

  // Outline prompt includes sanitized org/title metadata and date/organizer text
  const outlinePrompt = buildOutlinePrompt({
    brief: CLUB_BRIEF,
    sources: bundle.sources,
    passages: bundle.passages,
    nextVersion: 1,
  });
  assert.ok(outlinePrompt.user.includes("CLB Lập trình F-Code"));
  assert.ok(outlinePrompt.user.includes("15/12/2026"));
  assert.ok(outlinePrompt.user.includes("14/12/2026"));
});

test("buildClubSourceBundle rejects empty list, >5 posts, and link-only posts", () => {
  assert.throws(() => buildClubSourceBundle([]), /ít nhất 1/);

  const basePost: ClubPost = {
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    url: "https://cocsaigon.club/project/p1",
    title: "Tin mẫu",
    text: "Nội dung bài đăng chính thức có đủ thông tin sự kiện ngày 20/12/2026.",
    sourceKind: "club_website",
    retrievedAt: "2026-12-02T09:00:00+07:00",
  };

  assert.throws(() => buildClubSourceBundle([{ ...basePost, text: "   " }]), /caption\/nội dung/);

  const sixPosts = Array.from({ length: 6 }, (_, i) => ({
    ...basePost,
    url: `https://cocsaigon.club/project/p-${i + 1}`,
    title: `Tin ${i + 1}`,
  }));
  assert.throws(() => buildClubSourceBundle(sixPosts), /tối đa 5/);
});

test("wrapUntrustedPassages preserves bracket prefix and surfaces org/title metadata", () => {
  const wrapped = wrapUntrustedPassages([
    {
      passageId: "P01",
      sourceId: "SRC01",
      visibility: "public",
      authorOrOrg: "CLB F-Code",
      title: "Tuyển CTV",
      text: "Mở đơn đến 15/12/2026.",
    },
  ]);
  assert.ok(wrapped.includes("[P01 | source=SRC01 | visibility=public]"));
  assert.ok(wrapped.includes("org=CLB F-Code"));
  assert.ok(wrapped.includes("title=Tuyển CTV"));
});

test("findUncoveredNumericWarnings catches Vietnamese dates and deadlines", () => {
  const warnings = findUncoveredNumericWarnings(
    {
      version: 1,
      outlineVersion: 1,
      title: "Bản tin CLB ngày 15/12",
      description: "Hạn đăng ký cuối cùng là ngày 20 tháng 12 năm 2026.",
      scenes: [
        {
          sceneId: "S01",
          narration: "Sự kiện diễn ra vào 18/12/2026 tại hội trường.",
          visualCue: "Stage",
          seconds: 40,
          passageIds: [],
        },
      ],
    },
    [],
  );
  assert.equal(warnings.length, 3);
  assert.ok(warnings.some((w) => w.location === "title" && w.message.includes("15/12")));
  assert.ok(warnings.some((w) => w.location === "description" && w.message.includes("ngày 20 tháng 12 năm 2026")));
  assert.ok(warnings.some((w) => w.location === "scenes.S01.narration" && w.message.includes("18/12/2026")));
});

test("CLI start --club-news supports mock E2E, answer preserving club sources, and export with public URLs in evidence.md & youtube-metadata.md", async () => {
  const tmpDir = makeTempDir("club-cli-e2e-");
  const runsDir = path.join(tmpDir, "runs");
  const outDir = path.join(tmpDir, "out");
  const briefPath = path.join(tmpDir, "brief.json");
  const missingAngleBriefPath = path.join(tmpDir, "brief-missing-angle.json");
  const internalRefPath = "fixtures/reference-notes/creator-physics-note.md";

  writeJsonAtomic(briefPath, {
    ...CLUB_BRIEF,
    referenceFiles: [internalRefPath],
  });
  writeJsonAtomic(missingAngleBriefPath, {
    ...CLUB_BRIEF,
    creatorAngle: "",
  });

  // 1. start --club-news pauses at AWAITING_OUTLINE_APPROVAL with writerCalls === 0
  const { io: io1, out: out1, err: err1 } = makeIo();
  const code1 = await executeCli(
    [
      "start",
      "--brief",
      briefPath,
      "--club-news",
      "fixtures/club-news/selected-posts.json",
      "--mode",
      "mock",
      "--runs-dir",
      runsDir,
      "--json",
    ],
    io1,
  );
  assert.equal(code1, 0, err1.join("\n"));
  const snap1 = JSON.parse(out1.join("\n"));
  assert.equal(snap1.status, "AWAITING_OUTLINE_APPROVAL");
  assert.equal(snap1.budget.writerCalls, 0);
  assert.ok(snap1.sources.some((s: { sourceId: string }) => s.sourceId.startsWith("CLUB")));
  assert.ok(snap1.sources.some((s: { visibility: string }) => s.visibility === "internal"));

  // 2. approve outline -> writes draft & verifies -> AWAITING_FINAL_APPROVAL
  const { io: io2, out: out2, err: err2 } = makeIo();
  const code2 = await executeCli(
    ["approve", snap1.runId, "outline", "--version", "1", "--runs-dir", runsDir, "--json"],
    io2,
  );
  assert.equal(code2, 0, err2.join("\n"));
  const snap2 = JSON.parse(out2.join("\n"));
  assert.equal(snap2.status, "AWAITING_FINAL_APPROVAL");
  assert.ok(snap2.report);

  // Supply decisions for any editorial warnings (e.g., third-party repost unknown_source_origin)
  const decisionsPath = path.join(tmpDir, "decisions.json");
  const decisions = snap2.report.warnings
    .filter((w: { requiresDecision: boolean }) => w.requiresDecision)
    .map((w: { warningId: string }) => ({
      warningId: w.warningId,
      action: "keep",
      reason: "Đã kiểm tra link bài viết gốc và giữ thông báo chính thức của CLB.",
    }));
  writeJsonAtomic(decisionsPath, { decisions });

  const { io: io3, err: err3 } = makeIo();
  const code3 = await executeCli(
    [
      "approve",
      snap1.runId,
      "final",
      "--draft-version",
      String(snap2.draft.version),
      "--report-version",
      String(snap2.report.reportVersion),
      "--decisions",
      decisionsPath,
      "--runs-dir",
      runsDir,
      "--json",
    ],
    io3,
  );
  assert.equal(code3, 0, err3.join("\n"));

  const { io: io4, err: err4 } = makeIo();
  const code4 = await executeCli(
    ["export", snap1.runId, "--out", outDir, "--runs-dir", runsDir, "--json"],
    io4,
  );
  assert.equal(code4, 0, err4.join("\n"));

  const evidenceMd = fs.readFileSync(path.join(outDir, "evidence.md"), "utf8");
  const metadataMd = fs.readFileSync(path.join(outDir, "youtube-metadata.md"), "utf8");
  assert.ok(evidenceMd.includes("https://facebook.com/cocsaigonfptu/posts/pfbid02fcode2026"));
  assert.ok(metadataMd.includes("https://facebook.com/cocsaigonfptu/posts/pfbid02fcode2026"));
  assert.equal(metadataMd.includes("creator-physics-note.md"), false);
  assert.ok(evidenceMd.includes("creator-physics-note.md"));

  // 3. Missing angle brief -> pauses at AWAITING_BRIEF_ANGLE -> answer reuses saved clubPosts
  const { io: io5, out: out5, err: err5 } = makeIo();
  const code5 = await executeCli(
    [
      "start",
      "--brief",
      missingAngleBriefPath,
      "--club-news",
      "fixtures/club-news/selected-posts.json",
      "--mode",
      "mock",
      "--runs-dir",
      runsDir,
      "--json",
    ],
    io5,
  );
  assert.equal(code5, 0, err5.join("\n"));
  const missingSnap = JSON.parse(out5.join("\n"));
  assert.equal(missingSnap.status, "AWAITING_BRIEF_ANGLE");

  const { io: io6, out: out6, err: err6 } = makeIo();
  const code6 = await executeCli(
    [
      "answer",
      missingSnap.runId,
      "--angle",
      "Tổng hợp ngắn gọn cho tân sinh viên K22",
      "--runs-dir",
      runsDir,
      "--json",
    ],
    io6,
  );
  assert.equal(code6, 0, err6.join("\n"));
  const answeredSnap = JSON.parse(out6.join("\n"));
  assert.equal(answeredSnap.status, "AWAITING_OUTLINE_APPROVAL");
  assert.equal(answeredSnap.sources.length, 3);
  assert.equal(answeredSnap.sources[0].sourceId, "CLUB01");
});

test("Club-news live start/answer/resume do NOT require SEARCH_API_KEY and normal start still uses SearchAdapter", async () => {
  const tmpDir = makeTempDir("club-live-env-");
  const runsDir = path.join(tmpDir, "runs");
  const briefPath = path.join(tmpDir, "brief.json");
  const envFile = path.join(tmpDir, ".env.test");
  writeJsonAtomic(briefPath, { ...CLUB_BRIEF, creatorAngle: "" });
  fs.writeFileSync(envFile, "MODEL_API_KEY=\nSEARCH_API_KEY=\n", "utf8");

  // Live start WITHOUT --club-news should mention missing SEARCH_API_KEY
  const { io: ioFail, err: errFail } = makeIo();
  const failCode = await executeCli(
    ["start", "--brief", briefPath, "--mode", "live", "--runs-dir", runsDir, "--env-file", envFile],
    ioFail,
  );
  assert.equal(failCode, 1);
  assert.ok(errFail.join("\n").includes("SEARCH_API_KEY"));

  // Live start WITH --club-news should NOT mention missing SEARCH_API_KEY (only MODEL_API_KEY)
  const { io: ioClubFail, err: errClubFail } = makeIo();
  const clubFailCode = await executeCli(
    [
      "start",
      "--brief",
      briefPath,
      "--club-news",
      "fixtures/club-news/selected-posts.json",
      "--mode",
      "live",
      "--runs-dir",
      runsDir,
      "--env-file",
      envFile,
    ],
    ioClubFail,
  );
  assert.equal(clubFailCode, 1);
  assert.ok(errClubFail.join("\n").includes("MODEL_API_KEY"));
  assert.equal(errClubFail.join("\n").includes("SEARCH_API_KEY"), false);

  // Normal workflow without clubPosts still invokes SearchAdapter
  const store = new RunStore(path.join(tmpDir, "runs-normal"));
  let searchCalls = 0;
  const baseSearch = new MockSearchAdapter();
  const wf = new ScriptHarnessWorkflow({
    store,
    model: new MockModelAdapter(),
    search: {
      search: async (q, opts) => {
        searchCalls += 1;
        return baseSearch.search(q, opts);
      },
    },
  });
  const normalSnap = await wf.start({ brief: CLUB_BRIEF, mode: "mock" });
  assert.equal(normalSnap.status, "AWAITING_OUTLINE_APPROVAL");
  assert.ok(searchCalls >= 1);
  assert.equal(extractVerbatimClubPassages({
    clubId: "c1",
    url: "https://example.com/1",
    title: "T",
    text: "Đoạn ngắn nguyên văn.",
    sourceKind: "club_website",
    retrievedAt: "2026-12-02T00:00:00Z",
  })[0], "Đoạn ngắn nguyên văn.");
});

test("Tech news workflow blocks snippet_only/legacy Tavily posts at bundle and start(), maps author and GitHub origins", async () => {
  const longSnippetPost: ClubPost = {
    clubId: "aws-devops-blog",
    clubName: "AWS DevOps Blog",
    url: "https://aws.amazon.com/blogs/devops/snippet-demo",
    title: "Snippet Only Article",
    text: "Đoạn snippet này dài hơn 10 ký tự nhưng chưa có toàn văn bài gốc.",
    sourceKind: "tavily_discovery",
    contentStatus: "snippet_only",
    publishedAt: "2026-12-01",
    retrievedAt: "2026-12-02T03:00:00Z",
  };
  assert.throws(() => buildClubSourceBundle([longSnippetPost]), /snippet_only/);

  const tmpDir = makeTempDir("tech-wf-start-");
  const wf = new ScriptHarnessWorkflow({
    store: new RunStore(path.join(tmpDir, "runs")),
    model: new MockModelAdapter(),
    search: new MockSearchAdapter(),
  });
  await assert.rejects(
    () => wf.start({ brief: CLUB_BRIEF, mode: "mock", clubPosts: [longSnippetPost] }),
    /snippet_only/,
  );

  const validArticle: ClubPost = {
    clubId: "aws-devops-blog",
    clubName: "AWS DevOps Blog",
    url: "https://aws.amazon.com/blogs/devops/cdk-guide",
    title: "Dựng CI/CD bằng AWS CDK",
    text: "Người xem sẽ dựng được pipeline CI/CD đầy đủ với AWS CDK, CodeBuild và kiểm thử tự động trong 20 phút.",
    sourceKind: "tavily_discovery",
    contentStatus: "article_text",
    itemType: "article",
    author: "Jane Architect",
    publishedAt: "2026-12-01",
    retrievedAt: "2026-12-02T03:00:00Z",
  };
  const ghRelease: ClubPost = {
    clubId: "deepseek-harness-releases",
    clubName: "DeepSeek Harness Releases",
    providerPostId: "999",
    url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/v0.2.2",
    title: "DeepSeek Harness v0.2.2",
    text: "Thay đổi đáng chú ý: bổ sung tool sandbox và cải thiện plugin DSH.",
    sourceKind: "github_releases",
    contentStatus: "article_text",
    itemType: "release",
    releaseTag: "v0.2.2",
    prerelease: false,
    author: "dsh-maintainer",
    publishedAt: "2026-12-01T10:00:00Z",
    retrievedAt: "2026-12-02T03:00:00Z",
  };

  const bundle = buildClubSourceBundle([validArticle, ghRelease]);
  assert.equal(bundle.sources[0].authorOrOrg, "Jane Architect");
  assert.equal(bundle.sources[0].originConfirmed, false);
  assert.equal(bundle.sources[1].authorOrOrg, "dsh-maintainer");
  assert.equal(bundle.sources[1].originConfirmed, true);

  const snap = await wf.start({
    brief: { ...CLUB_BRIEF, topic: "Bản tin công nghệ tuần này" },
    mode: "mock",
    clubPosts: [validArticle, ghRelease],
  });
  assert.equal(snap.status, "AWAITING_OUTLINE_APPROVAL");
  assert.ok(snap.sources.some((s) => s.authorOrOrg === "Jane Architect"));
  assert.ok(snap.passages.some((p) => p.text.includes("pipeline CI/CD")));
});
