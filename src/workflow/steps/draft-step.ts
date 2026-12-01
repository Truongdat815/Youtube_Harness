import type { DraftBundle, RunSnapshot, TechnicalError } from "../../contracts.ts";
import { WORKFLOW_LIMITS } from "../../constants.ts";
import { validateDraftSchemaAndRefs } from "../../evidence.ts";
import type { WorkflowDependencies } from "../types.ts";
import { markNeedsRepair, transitionRunStatus } from "../guards.ts";

export async function runDraftWritingStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
  options: { revisionNote?: string; initialRepairCount?: number } = {},
): Promise<RunSnapshot> {
  if (
    !snapshot.outline ||
    !snapshot.outlineApproval ||
    snapshot.outlineApproval.outlineVersion !== snapshot.outline.version
  ) {
    throw new Error("Không thể gọi Writer khi dàn ý phiên bản hiện tại chưa được creator duyệt.");
  }

  const maxRepairRounds =
    deps.maxTechnicalRepairRounds ?? WORKFLOW_LIMITS.maxTechnicalRepairRounds;
  let repairCount = options.initialRepairCount ?? snapshot.pendingRepairCount ?? 0;
  let previousDraft: DraftBundle | undefined = snapshot.draft;
  let lastErrors: TechnicalError[] = [];

  while (true) {
    if (!deps.store.recordModelCallBeforeSend(snapshot, "writer")) {
      return markNeedsRepair(
        deps.store,
        snapshot,
        "writing_draft",
        `Chạm giới hạn ${snapshot.budget.maxModelCalls} lượt gọi model ở bước Writer (đã dùng ${snapshot.budget.usedModelCalls}).`,
      );
    }

    const nextVersion = (snapshot.draft?.version ?? 0) + 1;
    let rawDraft: unknown;
    try {
      rawDraft = await deps.model.generate("writer", {
        brief: snapshot.brief,
        outline: snapshot.outline,
        sources: snapshot.sources,
        passages: snapshot.passages,
        nextVersion,
        revisionNote: options.revisionNote,
        previousDraft,
        technicalErrors: lastErrors.length > 0 ? lastErrors : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErrors = [{ code: "MODEL_CALL_FAILED", location: "writer", message: msg }];
      if (repairCount >= maxRepairRounds) {
        return persistTechnicalFailureReport(deps, snapshot, nextVersion, lastErrors, repairCount);
      }
      repairCount += 1;
      snapshot.pendingRepairCount = repairCount;
      deps.store.appendEvent(snapshot, "technical_repair_retry", `Thử sửa lỗi gọi Writer vòng ${repairCount}: ${msg}`);
      deps.store.save(snapshot);
      continue;
    }

    const validation = validateDraftSchemaAndRefs(
      rawDraft,
      snapshot.outline,
      snapshot.passages,
      snapshot.sources,
    );

    if (validation.errors.length === 0 && validation.draft) {
      const finalizedDraft: DraftBundle = {
        ...validation.draft,
        version: nextVersion,
        outlineVersion: snapshot.outline.version,
        revisionNote: options.revisionNote ?? validation.draft.revisionNote,
      };
      snapshot.draft = finalizedDraft;
      snapshot.draftHistory.push(finalizedDraft);
      snapshot.generatedVisuals = [];
      snapshot.pendingRepairCount = repairCount;
      snapshot.pendingRevisionNote = undefined;
      snapshot.repairState = undefined;

      const saved = transitionRunStatus(
        deps.store,
        snapshot,
        "DRAFT_READY_FOR_VERIFICATION",
        "draft_written",
        `Đã lưu bản nháp draft v${finalizedDraft.version} (repairCount=${repairCount}), sẵn sàng kiểm chứng.`,
        { draftVersion: finalizedDraft.version, repairCount },
      );

      if (deps.onCheckpoint) {
        deps.onCheckpoint("after_writer_snapshot", saved);
      }
      return saved;
    }

    lastErrors = validation.errors;
    if (validation.draft) {
      previousDraft = validation.draft;
    }

    if (repairCount >= maxRepairRounds) {
      return persistTechnicalFailureReport(deps, snapshot, nextVersion, lastErrors, repairCount);
    }

    repairCount += 1;
    snapshot.pendingRepairCount = repairCount;
    deps.store.appendEvent(
      snapshot,
      "writer_technical_repair",
      `Phát hiện ${lastErrors.length} lỗi kỹ thuật trong bản nháp, tự sửa vòng ${repairCount}/${maxRepairRounds}.`,
      { errors: lastErrors },
    );
    deps.store.save(snapshot);
  }
}

function persistTechnicalFailureReport(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
  draftVersion: number,
  errors: TechnicalError[],
  repairCount: number,
): RunSnapshot {
  const nextReportVersion = (snapshot.report?.reportVersion ?? 0) + 1;
  const failedReport = {
    reportVersion: nextReportVersion,
    draftVersion: snapshot.draft?.version ?? draftVersion,
    searchStatus: snapshot.searchStatus,
    claims: [],
    evidenceLinks: [],
    assessments: [],
    similarityFlags: [],
    warnings: [],
    errors,
    repairCount,
    createdAt: new Date().toISOString(),
  };
  snapshot.report = failedReport;
  snapshot.reportHistory.push(failedReport);
  snapshot.pendingRepairCount = repairCount;

  const summary = errors.map((e) => `[${e.location}] ${e.message}`).join(" | ");
  return markNeedsRepair(
    deps.store,
    snapshot,
    "writing_draft",
    `Sau ${repairCount} vòng tự sửa vẫn còn lỗi kỹ thuật: ${summary}`,
  );
}
