import type { ReviewReport, RunSnapshot, TechnicalError } from "../../contracts.ts";
import { WORKFLOW_LIMITS } from "../../constants.ts";
import {
  assessAllClaims,
  buildAllEditorialWarnings,
  reclassifyUngroundedCreatorViews,
  validateVerifierSchemaAndRefs,
} from "../../evidence.ts";
import { computeSourcesFingerprint, loadPreviousScripts } from "../../ingestion.ts";
import { checkDraftAgainstPreviousScripts } from "../../similarity.ts";
import type { WorkflowDependencies } from "../types.ts";
import { markNeedsRepair, transitionRunStatus } from "../guards.ts";

export async function runVerificationStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
): Promise<RunSnapshot> {
  if (!snapshot.draft) {
    throw new Error("Không có bản nháp nào để kiểm chứng.");
  }

  if (snapshot.status !== "VERIFYING") {
    transitionRunStatus(
      deps.store,
      snapshot,
      "VERIFYING",
      "verification_started",
      `Bắt đầu kiểm chứng bản nháp draft v${snapshot.draft.version}.`,
      { draftVersion: snapshot.draft.version },
    );
  }

  const maxRepairRounds =
    deps.maxTechnicalRepairRounds ?? WORKFLOW_LIMITS.maxTechnicalRepairRounds;
  let repairCount = snapshot.pendingRepairCount ?? 0;
  let lastErrors: TechnicalError[] = [];

  while (true) {
    if (!deps.store.recordModelCallBeforeSend(snapshot, "verifier")) {
      return markNeedsRepair(
        deps.store,
        snapshot,
        "verifying",
        `Chạm giới hạn ${snapshot.budget.maxModelCalls} lượt gọi model ở bước kiểm chứng.`,
      );
    }

    let rawVerifier: unknown;
    try {
      rawVerifier = await deps.model.generate("verifier", {
        brief: snapshot.brief,
        draft: snapshot.draft,
        sources: snapshot.sources,
        passages: snapshot.passages,
        previousErrors: lastErrors.length > 0 ? lastErrors : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErrors = [{ code: "MODEL_CALL_FAILED", location: "verifier", message: msg }];
      if (repairCount >= maxRepairRounds) {
        return saveFailedVerificationReport(deps, snapshot, lastErrors, repairCount);
      }
      repairCount += 1;
      snapshot.pendingRepairCount = repairCount;
      deps.store.appendEvent(snapshot, "verifier_retry", `Thử lại Verifier vòng ${repairCount}: ${msg}`);
      deps.store.save(snapshot);
      continue;
    }

    const validation = validateVerifierSchemaAndRefs(
      rawVerifier,
      snapshot.draft,
      snapshot.sources,
      snapshot.passages,
    );

    if (validation.errors.length === 0 && validation.output) {
      const checkedClaims = reclassifyUngroundedCreatorViews(
        validation.output.claims,
        snapshot.brief,
      );
      const assessments = assessAllClaims(
        checkedClaims,
        validation.output.evidenceLinks,
        snapshot.sources,
        snapshot.passages,
        snapshot.brief,
      );

      let simResult;
      try {
        const previousScripts = loadPreviousScripts(
          snapshot.brief.previousScripts ?? [],
          deps.baseDir,
        );
        simResult = checkDraftAgainstPreviousScripts(snapshot.draft, previousScripts);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return markNeedsRepair(
          deps.store,
          snapshot,
          "verifying",
          `Lỗi đọc kịch bản cũ khi so lặp: ${msg}`,
        );
      }

      const warnings = buildAllEditorialWarnings({
        assessments,
        sources: snapshot.sources,
        searchStatus: snapshot.searchStatus,
        similarityFlags: simResult.flags,
        draft: snapshot.draft,
        claims: checkedClaims,
      });

      const nextReportVersion = (snapshot.report?.reportVersion ?? 0) + 1;
      const report: ReviewReport = {
        reportVersion: nextReportVersion,
        draftVersion: snapshot.draft.version,
        sourcesHash: computeSourcesFingerprint(snapshot.sources, snapshot.passages),
        searchStatus: snapshot.searchStatus,
        claims: checkedClaims,
        evidenceLinks: validation.output.evidenceLinks,
        assessments,
        similarityFlags: simResult.flags,
        similarityNote: simResult.note,
        warnings,
        errors: [],
        repairCount,
        createdAt: new Date().toISOString(),
      };

      snapshot.report = report;
      snapshot.reportHistory.push(report);
      snapshot.pendingRepairCount = 0;
      snapshot.repairState = undefined;

      return transitionRunStatus(
        deps.store,
        snapshot,
        "AWAITING_FINAL_APPROVAL",
        "verification_completed",
        `Hoàn tất báo cáo report v${report.reportVersion} cho draft v${report.draftVersion} (${report.claims.length} phát biểu, ${report.warnings.length} cảnh báo biên tập).`,
        {
          draftVersion: report.draftVersion,
          reportVersion: report.reportVersion,
          warningCount: report.warnings.length,
        },
      );
    }

    lastErrors = validation.errors;
    if (repairCount >= maxRepairRounds) {
      return saveFailedVerificationReport(deps, snapshot, lastErrors, repairCount);
    }

    repairCount += 1;
    snapshot.pendingRepairCount = repairCount;
    deps.store.appendEvent(
      snapshot,
      "verifier_technical_repair",
      `Kết quả Verifier có ${lastErrors.length} lỗi kỹ thuật, chạy lại vòng ${repairCount}/${maxRepairRounds}.`,
      { errors: lastErrors },
    );
    deps.store.save(snapshot);
  }
}

function saveFailedVerificationReport(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
  errors: TechnicalError[],
  repairCount: number,
): RunSnapshot {
  const nextReportVersion = (snapshot.report?.reportVersion ?? 0) + 1;
  const report: ReviewReport = {
    reportVersion: nextReportVersion,
    draftVersion: snapshot.draft!.version,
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
  snapshot.report = report;
  snapshot.reportHistory.push(report);
  snapshot.pendingRepairCount = repairCount;

  const summary = errors.map((e) => `[${e.location}] ${e.message}`).join(" | ");
  return markNeedsRepair(
    deps.store,
    snapshot,
    "verifying",
    `Kiểm chứng vẫn còn lỗi kỹ thuật sau ${repairCount} vòng sửa: ${summary}`,
  );
}
