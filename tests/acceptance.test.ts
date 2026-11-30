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

test("Acceptance 10: Đổi nguồn sau khi đã duyệt draft v2/report v1 -> giữ draft v2, sinh report mới, chặn export cũ", async () => {
  const { workflow, outDir } = createTestHarness({
    modelOptions: { includeUnsupportedTitleStat: false, includeDuplicateParagraph: false },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief("fixtures/brief-no-history.json"), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  // Revise to draft v2
  const s3 = await workflow.reviseDraft(s1.runId, "Cập nhật lời thoại ngắn gọn hơn");
  assert.equal(s3.draft!.version, 2);
  const approvedReportVersion = s3.report!.reportVersion;

  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: 2,
    reportVersion: approvedReportVersion,
    decisions: [],
  });

  // Recheck with conflicting sources -> keeps draft v2, creates new report version, clears old approval
  const conflictSources = loadSourcesInputFile("fixtures/sources-conflict.json");
  const s4 = await workflow.recheck(s1.runId, conflictSources);
  assert.equal(s4.draft!.version, 2);
  assert.equal(s4.report!.reportVersion, approvedReportVersion + 1);
  assert.equal(s4.finalApproval, undefined);
  assert.ok(s4.report!.warnings.some((w) => w.category === "conflicting_evidence"));

  // Old approval is invalidated -> export MUST fail
  await assert.rejects(() => workflow.export(s1.runId, outDir), /chưa có lần duyệt cuối hợp lệ/);

  // Approve new version pair (draft v2 / new reportVersion) with conflict decision -> export succeeds
  const decisions = s4.report!.warnings.map((w) => ({
    warningId: w.warningId,
    action: "keep" as const,
    reason: "Đã kiểm tra nguồn mâu thuẫn là bài diễn đàn không chuẩn xác, giữ giải thích NASA/NOAA.",
  }));
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: 2,
    reportVersion: s4.report!.reportVersion,
    decisions,
  });
  const { result } = await workflow.export(s1.runId, outDir);
  const runReport = readJsonFile<{ versions: { draftVersion: number; reportVersion: number } }>(
    result.files.runReport,
  );
  assert.equal(runReport.versions.draftVersion, 2);
  assert.equal(runReport.versions.reportVersion, s4.report!.reportVersion);
});

test("Acceptance 11: CLI tắt ngay sau snapshot Writer -> resume chạy verifier, tổng số lần gọi Writer = 1", async () => {
  let simulatedCrash = true;
  const { workflow, model, runsDir } = createTestHarness({
    onCheckpoint: (stage) => {
      if (stage === "after_writer_snapshot" && simulatedCrash) {
        throw new Error("SIMULATED_CLI_EXIT_AFTER_WRITER");
      }
    },
  });

  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  await assert.rejects(() => workflow.approveOutline(s1.runId, 1), /SIMULATED_CLI_EXIT_AFTER_WRITER/);
  assert.equal(model.getCallCount("writer"), 1);
  assert.equal(model.getCallCount("verifier"), 0);

  // Reopen workflow with fresh store/instance pointing to same runsDir (simulating restarted CLI)
  simulatedCrash = false;
  const restartedModel = new MockModelAdapter();
  const restartedWorkflow = new ScriptHarnessWorkflow({
    store: new RunStore(runsDir),
    model: restartedModel,
    search: new MockSearchAdapter(),
    baseDir: process.cwd(),
  });

  const resumed = await restartedWorkflow.resume(s1.runId);
  assert.equal(resumed.status, "AWAITING_FINAL_APPROVAL");
  assert.equal(restartedModel.getCallCount("writer"), 0);
  assert.equal(restartedModel.getCallCount("verifier"), 1);
  assert.equal(resumed.budget.writerCalls, 1);
  assert.equal(resumed.budget.verifierCalls, 1);
});

test("Acceptance 12: Chạm giới hạn lượt gọi model -> lưu NEEDS_REPAIR, mở lại CLI không tạo lượt gọi tự động", async () => {
  const { workflow, model } = createTestHarness({
    maxModelCallsPerCycle: 1, // outline approve starts new cycle with max 1 -> Writer uses 1, Verifier hits cap!
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  assert.equal(s2.status, "NEEDS_REPAIR");
  assert.equal(s2.budget.usedModelCalls, 1);
  assert.equal(s2.repairState?.step, "verifying");
  const totalCallsBeforeResume = model.getCallCount();

  // Resuming a NEEDS_REPAIR run MUST NOT make any automatic model calls
  const s3 = await workflow.resume(s1.runId);
  assert.equal(s3.status, "NEEDS_REPAIR");
  assert.equal(model.getCallCount(), totalCallsBeforeResume);
  assert.equal(s3.budget.usedModelCalls, 1);
});

test("Acceptance 13: Sửa nội dung sau duyệt -> bắt buộc kiểm chứng và duyệt cuối theo phiên bản mới", async () => {
  const { workflow, outDir } = createTestHarness({
    modelOptions: { includeUnsupportedTitleStat: false, includeDuplicateParagraph: false },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief("fixtures/brief-no-history.json"), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: 1,
    reportVersion: 1,
    decisions: [],
  });

  // Edit after final approval
  const s3 = await workflow.reviseDraft(s1.runId, "Làm rõ hơn ví dụ hoàng hôn");
  assert.equal(s3.status, "AWAITING_FINAL_APPROVAL");
  assert.equal(s3.draft!.version, 2);
  assert.equal(s3.report!.reportVersion, 2);
  assert.equal(s3.finalApproval, undefined);

  // Export blocked until new version pair is approved
  await assert.rejects(() => workflow.export(s1.runId, outDir));
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: 2,
    reportVersion: 2,
    decisions: [],
  });
  const { snapshot } = await workflow.export(s1.runId, outDir);
  assert.equal(snapshot.status, "EXPORTED");
});

test("Acceptance 14: Duyệt đủ hai điểm -> xuất đủ 4 file cùng phiên bản đã duyệt", async () => {
  const { workflow, outDir } = createTestHarness({
    modelOptions: { includeUnsupportedTitleStat: false, includeDuplicateParagraph: false },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: s2.draft!.version,
    reportVersion: s2.report!.reportVersion,
    decisions: [],
  });
  const { snapshot, result } = await workflow.export(s1.runId, outDir);
  assert.equal(snapshot.status, "EXPORTED");
  for (const file of Object.values(result.files)) {
    assert.equal(fs.existsSync(file), true, `Missing exported file: ${file}`);
  }
  const scriptMd = fs.readFileSync(result.files.script, "utf8");
  const evidenceMd = fs.readFileSync(result.files.evidence, "utf8");
  const metaMd = fs.readFileSync(result.files.metadata, "utf8");
  const runReport = readJsonFile<{ versions: { draftVersion: number; reportVersion: number } }>(
    result.files.runReport,
  );
  assert.ok(scriptMd.includes("draft v1"));
  assert.ok(evidenceMd.includes("draft v1 / report v1"));
  assert.ok(metaMd.includes("draft v1 / report v1"));
  assert.equal(runReport.versions.draftVersion, 1);
  assert.equal(runReport.versions.reportVersion, 1);
});

test("Security Invariant: Nguồn internal hiện trong evidence.md nhưng không rò rỉ sang youtube-metadata.md", async () => {
  const { workflow, outDir } = createTestHarness({
    modelOptions: { includeUnsupportedTitleStat: false, includeDuplicateParagraph: false },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: s2.draft!.version,
    reportVersion: s2.report!.reportVersion,
    decisions: [],
  });
  const { result } = await workflow.export(s1.runId, outDir);
  const evidenceMd = fs.readFileSync(result.files.evidence, "utf8");
  const metaMd = fs.readFileSync(result.files.metadata, "utf8");
  assert.ok(evidenceMd.includes("internal"));
  assert.ok(evidenceMd.includes("creator-physics-note.md"));
  assert.equal(metaMd.includes("creator-physics-note.md"), false);
  assert.equal(metaMd.includes("internal"), false);
});

test("Repair Loop: Tự sửa lỗi kỹ thuật thành công ở vòng 1 khi Writer sửa passageId lỗi", async () => {
  const { workflow } = createTestHarness({
    modelOptions: { badWriterCalls: 1, includeUnsupportedTitleStat: false, includeDuplicateParagraph: false },
  });
  const s1 = await workflow.start({ brief: loadFixtureBrief("fixtures/brief-no-history.json"), mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  assert.equal(s2.status, "AWAITING_FINAL_APPROVAL");
  assert.equal(s2.report!.repairCount, 1);
  assert.equal(s2.report!.errors.length, 0);
});

test("Outline Revision: Sửa dàn ý tăng outlineVersion lên 2 và yêu cầu duyệt lại", async () => {
  const { workflow } = createTestHarness();
  const s1 = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  const s2 = await workflow.reviseOutline(s1.runId, "Thêm ví dụ hoàng hôn vào cảnh 3");
  assert.equal(s2.status, "AWAITING_OUTLINE_APPROVAL");
  assert.equal(s2.outline!.version, 2);
  assert.equal(s2.outlineApproval, undefined);
  await assert.rejects(() => workflow.approveOutline(s1.runId, 1), /Sai phiên bản dàn ý/);
  const s3 = await workflow.approveOutline(s1.runId, 2);
  assert.equal(s3.draft!.outlineVersion, 2);
});
