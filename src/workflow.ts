import {
  assertValidTransition,
  CreatorBriefSchema,
  type CreatorBrief,
  type GeneratedVisual,
  type Passage,
  type ReviewDecision,
  type RunMode,
  type RunSnapshot,
  type Source,
} from "./contracts.ts";
import {
  deduplicateSourcesAndOrigins,
  validateBriefInputFiles,
  validateSourcesBundle,
} from "./ingestion.ts";
import { buildClubSourceBundle } from "./club-news/sources.ts";
import type { ClubPost } from "./club-news/contracts.ts";
import { exportApprovedRun, type ExportResult } from "./export.ts";
import type { WorkflowDependencies } from "./workflow/types.ts";
import {
  assertExportEligible,
  assertFinalApprovalEligible,
  transitionRunStatus,
} from "./workflow/guards.ts";
import { runBriefCheckStep } from "./workflow/steps/brief-step.ts";
import { runSourceCollectionStep } from "./workflow/steps/source-step.ts";
import { runOutlineGenerationStep } from "./workflow/steps/outline-step.ts";
import { runDraftWritingStep } from "./workflow/steps/draft-step.ts";
import { runVerificationStep } from "./workflow/steps/verify-step.ts";
import { runVisualGenerationStep } from "./workflow/steps/visual-step.ts";

export class ScriptHarnessWorkflow {
  private readonly deps: WorkflowDependencies;

  constructor(deps: WorkflowDependencies) {
    this.deps = deps;
  }

  async start(input: {
    brief: CreatorBrief;
    mode: RunMode;
    runId?: string;
    clubPosts?: ClubPost[];
  }): Promise<RunSnapshot> {
    const validatedBrief = CreatorBriefSchema.parse(input.brief);
    // Validate referenceFiles, previousScripts & optional clubPosts BEFORE creating any run snapshot
    validateBriefInputFiles(validatedBrief, this.deps.baseDir);
    if (input.clubPosts !== undefined) {
      buildClubSourceBundle(input.clubPosts);
    }
    let snapshot = this.deps.store.createRun({
      brief: validatedBrief,
      mode: input.mode,
      runId: input.runId,
      maxModelCalls: this.deps.maxModelCallsPerCycle,
      clubPosts: input.clubPosts,
    });

    snapshot = await runBriefCheckStep(this.deps, snapshot);
    if (snapshot.status === "COLLECTING_SOURCES") {
      snapshot = await runSourceCollectionStep(this.deps, snapshot);
    }
    if (snapshot.status === "GENERATING_OUTLINE") {
      snapshot = await runOutlineGenerationStep(this.deps, snapshot);
    }
    return snapshot;
  }

  async answer(runId: string, angle: string, experiences?: string[]): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);
    const canRecoverBriefRepair =
      snapshot.status === "NEEDS_REPAIR" && snapshot.repairState?.step === "brief_check";
    if (snapshot.status !== "AWAITING_BRIEF_ANGLE" && !canRecoverBriefRepair) {
      throw new Error(
        `Lệnh answer chỉ dùng khi phiên đang ở AWAITING_BRIEF_ANGLE (hiện tại: ${snapshot.status}).`,
      );
    }
    const trimmed = angle.trim();
    if (trimmed.length < 5) {
      throw new Error("Góc nhìn creator (--angle) cần mô tả cụ thể hơn (tối thiểu 5 ký tự).");
    }

    snapshot.brief.creatorAngle = trimmed;
    const cleanedExp = (experiences ?? []).map((e) => e.trim()).filter(Boolean);
    if (cleanedExp.length > 0) {
      snapshot.brief.creatorExperiences = [
        ...(snapshot.brief.creatorExperiences ?? []),
        ...cleanedExp,
      ];
    }
    if (canRecoverBriefRepair) {
      snapshot.budget.cycleId += 1;
      snapshot.budget.usedModelCalls = 0;
      snapshot.pendingRepairCount = 0;
      snapshot.repairState = undefined;
    }
    snapshot.briefCheck = { ready: true, missingFields: [], questions: [] };
    this.deps.store.appendEvent(snapshot, "brief_angle_answered", "Creator đã bổ sung góc nhìn riêng.");
    // Atomic save + transition directly to COLLECTING_SOURCES (eliminates double-save crash window)
    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "COLLECTING_SOURCES",
      "brief_ready",
      "Brief đã đủ góc nhìn riêng của creator, bắt đầu thu thập nguồn.",
    );

    if (snapshot.status === "COLLECTING_SOURCES") {
      snapshot = await runSourceCollectionStep(this.deps, snapshot);
    }
    if (snapshot.status === "GENERATING_OUTLINE") {
      snapshot = await runOutlineGenerationStep(this.deps, snapshot);
    }
    return snapshot;
  }

  async approveOutline(
    runId: string,
    outlineVersion: number,
    approvedBy = "creator",
  ): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);
    if (snapshot.status !== "AWAITING_OUTLINE_APPROVAL") {
      throw new Error(
        `Phiên đang ở trạng thái ${snapshot.status}, không thể duyệt dàn ý lúc này.`,
      );
    }
    if (!snapshot.outline || snapshot.outline.version !== outlineVersion) {
      throw new Error(
        `Sai phiên bản dàn ý: hiện tại là v${snapshot.outline?.version ?? 0}, lệnh truyền v${outlineVersion}.`,
      );
    }

    // Atomic save: record approval, reset budget cycle & pendingRepairCount, and transition to WRITING_DRAFT in ONE save
    snapshot.outlineApproval = {
      outlineVersion,
      approvedBy,
      approvedAt: new Date().toISOString(),
    };
    snapshot.budget.cycleId += 1;
    snapshot.budget.usedModelCalls = 0;
    snapshot.pendingRepairCount = 0;
    snapshot.repairState = undefined;
    this.deps.store.appendEvent(
      snapshot,
      "budget_cycle_reset",
      `Creator duyệt dàn ý v${outlineVersion}`,
      {
        cycleId: snapshot.budget.cycleId,
        maxModelCalls: snapshot.budget.maxModelCalls,
      },
    );
    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "WRITING_DRAFT",
      "outline_approved",
      `Đã duyệt dàn ý v${outlineVersion}, bắt đầu viết bản nháp.`,
      { outlineVersion, approvedBy },
    );

    snapshot = await runDraftWritingStep(this.deps, snapshot, { initialRepairCount: 0 });
    if (snapshot.status === "DRAFT_READY_FOR_VERIFICATION") {
      snapshot = await runVerificationStep(this.deps, snapshot);
    }
    return snapshot;
  }

  async reviseOutline(runId: string, note: string): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);
    const trimmed = note.trim();
    if (!trimmed) {
      throw new Error("Cần cung cấp ghi chú chỉnh sửa (--note) cho dàn ý.");
    }
    // Enforce Hard Invariant #1: cannot generate outline if creatorAngle is missing or before sources are collected
    if (!snapshot.brief.creatorAngle || snapshot.brief.creatorAngle.trim().length < 5) {
      throw new Error(
        "Chưa có góc nhìn riêng của creator (creatorAngle). Hãy dùng lệnh answer --angle trước khi tạo/sửa dàn ý.",
      );
    }
    if (
      snapshot.repairState?.step === "brief_check" ||
      snapshot.repairState?.step === "collecting_sources"
    ) {
      throw new Error(
        `Không thể sửa dàn ý vì phiên bị lỗi ở bước ${snapshot.repairState.step}. Hãy khắc phục bước trước đó rồi thử lại.`,
      );
    }
    // Check transition validity BEFORE mutating approval or budget
    assertValidTransition(snapshot.status, "GENERATING_OUTLINE");

    if (snapshot.finalApproval) {
      const prev = snapshot.finalApproval;
      snapshot.finalApproval = undefined;
      this.deps.store.appendEvent(
        snapshot,
        "final_approval_invalidated",
        `Hủy hiệu lực duyệt cuối cũ (draft v${prev.draftVersion}/report v${prev.reportVersion}): Creator yêu cầu sửa dàn ý`,
      );
    }
    snapshot.budget.cycleId += 1;
    snapshot.budget.usedModelCalls = 0;
    snapshot.pendingRepairCount = 0;
    snapshot.pendingRevisionNote = trimmed;
    snapshot.repairState = undefined;
    snapshot.generatedVisuals = [];
    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "GENERATING_OUTLINE",
      "outline_revision_requested",
      `Yêu cầu sửa dàn ý: ${trimmed}`,
      { note: trimmed, cycleId: snapshot.budget.cycleId },
    );

    return runOutlineGenerationStep(this.deps, snapshot, trimmed);
  }

  async reviseDraft(runId: string, note: string): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);
    const trimmed = note.trim();
    if (!trimmed) {
      throw new Error("Cần cung cấp ghi chú chỉnh sửa (--note) cho bản nháp.");
    }
    if (
      !snapshot.outline ||
      !snapshot.outlineApproval ||
      snapshot.outlineApproval.outlineVersion !== snapshot.outline.version
    ) {
      throw new Error("Chưa có dàn ý phiên bản hiện tại được duyệt để sửa bản nháp.");
    }
    // Check transition validity BEFORE mutating approval or budget
    assertValidTransition(snapshot.status, "WRITING_DRAFT");

    if (snapshot.finalApproval) {
      const prev = snapshot.finalApproval;
      snapshot.finalApproval = undefined;
      this.deps.store.appendEvent(
        snapshot,
        "final_approval_invalidated",
        `Hủy hiệu lực duyệt cuối cũ (draft v${prev.draftVersion}/report v${prev.reportVersion}): Creator yêu cầu sửa bản nháp`,
      );
    }
    snapshot.budget.cycleId += 1;
    snapshot.budget.usedModelCalls = 0;
    snapshot.pendingRepairCount = 0;
    snapshot.pendingRevisionNote = trimmed;
    snapshot.repairState = undefined;
    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "WRITING_DRAFT",
      "draft_revision_requested",
      `Yêu cầu sửa bản nháp: ${trimmed}`,
      { note: trimmed, cycleId: snapshot.budget.cycleId },
    );

    snapshot = await runDraftWritingStep(this.deps, snapshot, {
      revisionNote: trimmed,
      initialRepairCount: 0,
    });
    if (snapshot.status === "DRAFT_READY_FOR_VERIFICATION") {
      snapshot = await runVerificationStep(this.deps, snapshot);
    }
    return snapshot;
  }

  async recheck(
    runId: string,
    updated: { sources: Source[]; passages: Passage[] },
  ): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);
    if (!snapshot.draft) {
      throw new Error("Chưa có bản nháp để kiểm chứng lại với nguồn mới.");
    }
    // Validate state transition AND outline/source integrity BEFORE mutating snapshot
    if (snapshot.status === "VERIFYING") {
      throw new Error("Phiên đang ở trạng thái VERIFYING, không thể recheck đồng thời.");
    }
    assertValidTransition(snapshot.status, "VERIFYING");
    if (
      !snapshot.outline ||
      !snapshot.outlineApproval ||
      snapshot.outlineApproval.outlineVersion !== snapshot.outline.version ||
      snapshot.draft.outlineVersion !== snapshot.outline.version
    ) {
      throw new Error(
        "Dàn ý đã thay đổi hoặc chưa được duyệt khớp với bản nháp hiện tại. Hãy duyệt dàn ý mới trước khi recheck.",
      );
    }
    validateSourcesBundle(updated.sources, updated.passages);

    const draftVersion = snapshot.draft.version;
    const normalized = deduplicateSourcesAndOrigins(updated.sources, updated.passages);

    // Atomic state update: invalidate approval, swap sources, reset cycle, and move to VERIFYING in ONE save!
    if (snapshot.finalApproval) {
      const prev = snapshot.finalApproval;
      snapshot.finalApproval = undefined;
      this.deps.store.appendEvent(
        snapshot,
        "final_approval_invalidated",
        `Hủy hiệu lực duyệt cuối cũ (draft v${prev.draftVersion}/report v${prev.reportVersion}): Cập nhật tập nguồn mới qua lệnh recheck`,
      );
    }
    snapshot.sources = normalized.sources;
    snapshot.passages = normalized.passages;
    snapshot.searchStatus = "complete";
    snapshot.pendingRepairCount = 0;
    snapshot.repairState = undefined;
    snapshot.budget.cycleId += 1;
    snapshot.budget.usedModelCalls = 0;
    this.deps.store.appendEvent(
      snapshot,
      "sources_updated_for_recheck",
      `Cập nhật ${normalized.sources.length} nguồn và ${normalized.passages.length} đoạn cho draft v${draftVersion}.`,
    );

    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "VERIFYING",
      "recheck_started",
      `Kiểm chứng lại draft v${draftVersion} trên bộ nguồn mới.`,
      { cycleId: snapshot.budget.cycleId },
    );

    return runVerificationStep(this.deps, snapshot);
  }

  async retryVerification(runId: string): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);
    if (!snapshot.draft) {
      throw new Error("Chưa có bản nháp để chạy lại kiểm chứng.");
    }
    if (snapshot.status === "VERIFYING") {
      throw new Error("Phiên đang ở trạng thái VERIFYING, không thể chạy kiểm chứng đồng thời.");
    }
    assertValidTransition(snapshot.status, "VERIFYING");
    if (
      !snapshot.outline ||
      !snapshot.outlineApproval ||
      snapshot.outlineApproval.outlineVersion !== snapshot.outline.version ||
      snapshot.draft.outlineVersion !== snapshot.outline.version
    ) {
      throw new Error("Dàn ý hiện tại không khớp với bản nháp. Hãy duyệt dàn ý mới trước.");
    }

    if (snapshot.finalApproval) {
      const prev = snapshot.finalApproval;
      snapshot.finalApproval = undefined;
      this.deps.store.appendEvent(
        snapshot,
        "final_approval_invalidated",
        `Hủy hiệu lực duyệt cuối cũ (draft v${prev.draftVersion}/report v${prev.reportVersion}): Chạy lại kiểm chứng`,
      );
    }

    snapshot.pendingRepairCount = 0;
    snapshot.repairState = undefined;
    snapshot.budget.cycleId += 1;
    snapshot.budget.usedModelCalls = 0;

    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "VERIFYING",
      "verification_retry_started",
      `Chạy lại kiểm chứng cho draft v${snapshot.draft.version} (giữ nguyên kịch bản đã viết, không gọi lại Writer).`,
      { cycleId: snapshot.budget.cycleId },
    );

    return runVerificationStep(this.deps, snapshot);
  }

  async resume(runId: string): Promise<RunSnapshot> {
    let snapshot = this.deps.store.load(runId);

    // Crucial safety invariant: NEEDS_REPAIR must NEVER trigger automatic model calls on reopen/resume
    if (snapshot.status === "NEEDS_REPAIR") {
      this.deps.store.appendEvent(
        snapshot,
        "resume_blocked_needs_repair",
        "Phiên đang ở NEEDS_REPAIR, không tự động gọi model. Hãy dùng lệnh revise hoặc recheck.",
      );
      return this.deps.store.save(snapshot);
    }

    if (
      snapshot.status === "AWAITING_BRIEF_ANGLE" ||
      snapshot.status === "AWAITING_OUTLINE_APPROVAL" ||
      snapshot.status === "AWAITING_FINAL_APPROVAL" ||
      snapshot.status === "FINAL_APPROVED" ||
      snapshot.status === "EXPORTED"
    ) {
      return snapshot;
    }

    if (snapshot.status === "INITIALIZED") {
      snapshot = await runBriefCheckStep(this.deps, snapshot);
    }
    if (snapshot.status === "COLLECTING_SOURCES") {
      snapshot = await runSourceCollectionStep(this.deps, snapshot);
    }
    if (snapshot.status === "GENERATING_OUTLINE") {
      snapshot = await runOutlineGenerationStep(this.deps, snapshot, snapshot.pendingRevisionNote);
    }
    if (snapshot.status === "WRITING_DRAFT") {
      snapshot = await runDraftWritingStep(this.deps, snapshot, {
        revisionNote: snapshot.pendingRevisionNote,
        initialRepairCount: snapshot.pendingRepairCount,
      });
    }
    if (snapshot.status === "DRAFT_READY_FOR_VERIFICATION" || snapshot.status === "VERIFYING") {
      snapshot = await runVerificationStep(this.deps, snapshot);
    }

    return snapshot;
  }

  approveFinal(input: {
    runId: string;
    draftVersion: number;
    reportVersion: number;
    decisions: ReviewDecision[];
    approvedBy?: string;
  }): RunSnapshot {
    const snapshot = this.deps.store.load(input.runId);
    assertFinalApprovalEligible(
      snapshot,
      input.draftVersion,
      input.reportVersion,
      input.decisions,
    );

    snapshot.finalApproval = {
      draftVersion: input.draftVersion,
      reportVersion: input.reportVersion,
      approvedBy: input.approvedBy ?? "creator",
      approvedAt: new Date().toISOString(),
      decisions: input.decisions,
    };

    return transitionRunStatus(
      this.deps.store,
      snapshot,
      "FINAL_APPROVED",
      "final_approved",
      `Creator đã duyệt cuối draft v${input.draftVersion} / report v${input.reportVersion} (${input.decisions.length} quyết định cảnh báo).`,
      {
        draftVersion: input.draftVersion,
        reportVersion: input.reportVersion,
      },
    );
  }

  async generateImages(runId: string, outputDir: string): Promise<GeneratedVisual[]> {
    const snapshot = this.deps.store.load(runId);
    return runVisualGenerationStep(this.deps, snapshot, outputDir);
  }

  async export(
    runId: string,
    outDir: string,
    options: { withImages?: boolean } = {},
  ): Promise<{ snapshot: RunSnapshot; result: ExportResult }> {
    let snapshot = this.deps.store.load(runId);
    // Validate export eligibility & state transition BEFORE calling paid Gemini image API or mutating disk!
    assertExportEligible(snapshot);
    assertValidTransition(snapshot.status, "EXPORTED");

    if (options.withImages && snapshot.draft) {
      await runVisualGenerationStep(this.deps, snapshot, outDir);
      snapshot = this.deps.store.load(runId);
    }

    const result = exportApprovedRun(snapshot, outDir);
    snapshot = transitionRunStatus(
      this.deps.store,
      snapshot,
      "EXPORTED",
      "exported",
      `Đã xuất đủ 4 tài liệu bàn giao tới ${result.outDir}.`,
      { outDir: result.outDir },
    );
    return { snapshot, result };
  }

  show(runId: string): RunSnapshot {
    return this.deps.store.load(runId);
  }
}
