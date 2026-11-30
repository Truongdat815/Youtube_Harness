import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockImageAdapter } from "../src/adapters/gemini-image.ts";
import { MockModelAdapter, type MockModelOptions } from "../src/adapters/model.ts";
import { MockSearchAdapter, type MockSearchOptions } from "../src/adapters/search.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";
import { loadSourcesInputFile } from "../src/ingestion.ts";
import { RunStore } from "../src/run-store.ts";
import { readJsonFile } from "../src/utils/fs.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

function createTestHarness(options: {
  modelOptions?: MockModelOptions;
  searchOptions?: MockSearchOptions;
  maxModelCallsPerCycle?: number;
  maxTechnicalRepairRounds?: number;
  onCheckpoint?: (stage: string, snapshot: unknown) => void;
} = {}) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-out-"));
  const store = new RunStore(runsDir);
  const model = new MockModelAdapter(options.modelOptions);
  const search = new MockSearchAdapter(options.searchOptions);
  const workflow = new ScriptHarnessWorkflow({
    store,
    model,
    search,
    imageAdapter: new MockImageAdapter(),
    baseDir: process.cwd(),
    maxModelCallsPerCycle: options.maxModelCallsPerCycle,
    maxTechnicalRepairRounds: options.maxTechnicalRepairRounds,
    onCheckpoint: options.onCheckpoint,
  });
  return { runsDir, outDir, store, model, search, workflow };
}

function loadFixtureBrief(filePath = "fixtures/brief.json") {
  return CreatorBriefSchema.parse(readJsonFile(filePath));
}

test("Acceptance 01: Thiếu góc nhìn creator -> hỏi thêm và chưa gọi Writer", async () => {
  const { workflow, model } = createTestHarness();
  const brief = loadFixtureBrief("fixtures/brief-missing-angle.json");
  const snap = await workflow.start({ brief, mode: "mock" });
  assert.equal(snap.status, "AWAITING_BRIEF_ANGLE");
  assert.ok((snap.briefCheck?.questions.length ?? 0) >= 2);
  assert.equal(model.getCallCount("writer"), 0);
});

test("Acceptance 02: Creator chưa duyệt dàn ý -> phiên dừng ở AWAITING_OUTLINE_APPROVAL", async () => {
  const { workflow, model } = createTestHarness();
  const snap = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  assert.equal(snap.status, "AWAITING_OUTLINE_APPROVAL");
  assert.equal(snap.outline?.version, 1);
  assert.equal(snap.draft, undefined);
  assert.equal(model.getCallCount("writer"), 0);
});

test("Acceptance 03: Hai link cùng xuất xứ tính 1 nguồn, đoạn chỉ đúng chủ đề không tăng số nguồn", async () => {
  const { workflow } = createTestHarness();
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  assert.equal(s2.status, "AWAITING_FINAL_APPROVAL");
  const rayleigh = s2.report!.assessments.find((a) =>
    a.text.includes("tán xạ ánh sáng bước sóng ngắn"),
  );
  assert.ok(rayleigh);
  // NASA Science + Mirror Repost share origin:nasa-wave-behaviors (1) + NOAA GML (1) = 2; Sky Photo Blog is unrelated (+0)
  assert.equal(rayleigh.supportingOriginCount, 2);
  assert.equal(rayleigh.evidenceLevel, "two_plus_sources");
});

test("Acceptance 04: Claim không có bằng chứng và nguồn mâu thuẫn hiện đúng mức và cờ mâu thuẫn", async () => {
  const { workflow } = createTestHarness();
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  const titleClaim = s2.report!.assessments.find((a) => a.location === "title");
  assert.ok(titleClaim);
  assert.equal(titleClaim.evidenceLevel, "no_source_found");

  const conflictSources = loadSourcesInputFile("fixtures/sources-conflict.json");
  const s3 = await workflow.recheck(s1.runId, conflictSources);
  const rayleigh = s3.report!.assessments.find((a) =>
    a.text.includes("tán xạ ánh sáng bước sóng ngắn"),
  );
  assert.ok(rayleigh);
  assert.equal(rayleigh.hasConflict, true);
  assert.ok(rayleigh.conflictingPassageIds.includes("P07"));
  assert.ok(s3.report!.warnings.some((w) => w.category === "conflicting_evidence"));
});

test("Acceptance 05: Search timeout thử lại 1 lần rồi hiện searchStatus=incomplete nếu vẫn lỗi", async () => {
  const { workflow } = createTestHarness({
    searchOptions: { alwaysFailQueries: ["Vì sao bầu trời có màu xanh?"] },
  });
  const snap = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  assert.equal(snap.searchStatus, "incomplete");
  assert.equal(snap.searchLogs[0].attempts, 2);
  assert.equal(snap.searchLogs[0].succeeded, false);
});

test("Acceptance 06: Tiêu đề có số liệu thiếu nguồn xuất hiện trong bảng bằng chứng với vị trí title", async () => {
  const { workflow } = createTestHarness({
    modelOptions: { includeUnsupportedTitleStat: true },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  const titleClaim = s2.report!.assessments.find((a) => a.location === "title");
  assert.ok(titleClaim);
  assert.match(titleClaim.text, /92%/);
  assert.equal(titleClaim.evidenceLevel, "no_source_found");
});

test("Acceptance 07: Cảnh trùng kịch bản cũ báo đúng cảnh, file cũ và đoạn đối chiếu", async () => {
  const { workflow } = createTestHarness({
    modelOptions: { includeDuplicateParagraph: true },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  assert.ok(s2.report!.similarityFlags.length >= 1);
  const flag = s2.report!.similarityFlags[0];
  assert.equal(flag.sceneId, "S02");
  assert.equal(flag.previousFile, "old-light-scattering.md");
  assert.ok(flag.draftExcerpt.length > 20);
  assert.ok(flag.previousExcerpt.length > 20);
});

test("Acceptance 08: Sau 2 vòng sửa vẫn còn ID nguồn sai hoặc JSON sai schema -> NEEDS_REPAIR và chặn duyệt/xuất", async () => {
  const { workflow, outDir } = createTestHarness({
    modelOptions: { badWriterCalls: 10 },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  assert.equal(s2.status, "NEEDS_REPAIR");
  assert.equal(s2.report!.repairCount, 2);
  assert.ok(s2.report!.errors.some((e) => e.code === "UNKNOWN_PASSAGE_ID"));
  assert.throws(
    () =>
      workflow.approveFinal({
        runId: s1.runId,
        draftVersion: s2.report!.draftVersion,
        reportVersion: s2.report!.reportVersion,
        decisions: [],
      }),
    /NEEDS_REPAIR/,
  );
  await assert.rejects(() => workflow.export(s1.runId, outDir), /NEEDS_REPAIR/);

  // Also verify schema-invalid writer output
  const h2 = createTestHarness({ modelOptions: { alwaysInvalidWriterSchema: true } });
  const b1 = await h2.workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const b2 = await h2.workflow.approveOutline(b1.runId, 1);
  assert.equal(b2.status, "NEEDS_REPAIR");
  assert.ok(b2.report!.errors.some((e) => e.code === "SCHEMA_INVALID"));
});

test("Acceptance 09: Thiếu quyết định cảnh báo thì chặn duyệt; creator giữ kèm lý do thì duyệt và xuất được", async () => {
  const { workflow, outDir } = createTestHarness({
    modelOptions: { includeUnsupportedTitleStat: true, includeDuplicateParagraph: false },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief("fixtures/brief-no-history.json"), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  assert.equal(s2.status, "AWAITING_FINAL_APPROVAL");
  assert.equal(s2.report!.warnings.length, 1);
  const openWarning = s2.report!.warnings[0];

  // Missing decision -> rejected, status remains AWAITING_FINAL_APPROVAL
  assert.throws(
    () =>
      workflow.approveFinal({
        runId: s1.runId,
        draftVersion: s2.draft!.version,
        reportVersion: s2.report!.reportVersion,
        decisions: [],
      }),
    /Thiếu quyết định/,
  );
  assert.equal(workflow.show(s1.runId).status, "AWAITING_FINAL_APPROVAL");

  // Provide reasoned keep decision -> approve & export succeed
  const s3 = workflow.approveFinal({
    runId: s1.runId,
    draftVersion: s2.draft!.version,
    reportVersion: s2.report!.reportVersion,
    decisions: [
      {
        warningId: openWarning.warningId,
        action: "keep",
        reason: "Creator chấp nhận giữ tiêu đề thử nghiệm sau khi cân nhắc.",
      },
    ],
  });
  assert.equal(s3.status, "FINAL_APPROVED");
  const { result } = await workflow.export(s1.runId, outDir);
  assert.equal(fs.existsSync(result.files.evidence), true);
  assert.ok(fs.readFileSync(result.files.evidence, "utf8").includes("Creator chấp nhận giữ tiêu đề"));
});
