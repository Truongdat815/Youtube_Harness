import {
  assertValidTransition,
  type ReviewDecision,
  type RunSnapshot,
  type RunStatus,
} from "../contracts.ts";
import { validateEditorialDecisions } from "../evidence.ts";
import type { RunStore } from "../run-store.ts";

export function transitionRunStatus(
  store: RunStore,
  snapshot: RunSnapshot,
  nextStatus: RunStatus,
  eventType: string,
  detail: string,
  metadata?: Record<string, unknown>,
): RunSnapshot {
  assertValidTransition(snapshot.status, nextStatus);
  snapshot.status = nextStatus;
  store.appendEvent(snapshot, eventType, detail, metadata, nextStatus);
  return store.save(snapshot);
}

export function invalidateFinalApproval(
  store: RunStore,
  snapshot: RunSnapshot,
  reason: string,
): RunSnapshot {
  if (snapshot.finalApproval) {
    const prev = snapshot.finalApproval;
    snapshot.finalApproval = undefined;
    store.appendEvent(
      snapshot,
      "final_approval_invalidated",
      `Hủy hiệu lực duyệt cuối cũ (draft v${prev.draftVersion}/report v${prev.reportVersion}): ${reason}`,
      {
        previousDraftVersion: prev.draftVersion,
        previousReportVersion: prev.reportVersion,
      },
    );
    return store.save(snapshot);
  }
  return snapshot;
}

export function markNeedsRepair(
  store: RunStore,
  snapshot: RunSnapshot,
  step: string,
  reason: string,
): RunSnapshot {
  snapshot.repairState = {
    step,
    reason,
    recordedAt: new Date().toISOString(),
  };
  if (snapshot.status !== "NEEDS_REPAIR") {
    assertValidTransition(snapshot.status, "NEEDS_REPAIR");
    snapshot.status = "NEEDS_REPAIR";
  }
  store.appendEvent(snapshot, "needs_repair", `[${step}] ${reason}`, {
    step,
    budgetUsed: snapshot.budget.usedModelCalls,
    budgetMax: snapshot.budget.maxModelCalls,
  });
  return store.save(snapshot);
}

export function assertFinalApprovalEligible(
  snapshot: RunSnapshot,
  draftVersion: number,
  reportVersion: number,
  decisions: ReviewDecision[],
): void {
  if (snapshot.status === "NEEDS_REPAIR") {
    throw new Error(
      `Không thể duyệt cuối khi phiên đang ở trạng thái NEEDS_REPAIR: ${snapshot.repairState?.reason ?? "Còn lỗi kỹ thuật cần sửa"}`,
    );
  }
  if (snapshot.status !== "AWAITING_FINAL_APPROVAL") {
    throw new Error(
      `Phiên đang ở trạng thái ${snapshot.status}, cần ở trạng thái AWAITING_FINAL_APPROVAL để duyệt cuối.`,
    );
  }
  if (!snapshot.draft || !snapshot.report) {
    throw new Error("Thiếu bản nháp hoặc báo cáo kiểm chứng để duyệt cuối.");
  }
  if (snapshot.draft.version !== draftVersion) {
    throw new Error(
      `Sai phiên bản bản nháp: hiện tại là draft v${snapshot.draft.version}, nhưng lệnh duyệt truyền v${draftVersion}.`,
    );
  }
  if (snapshot.report.reportVersion !== reportVersion) {
    throw new Error(
      `Sai phiên bản báo cáo: hiện tại là report v${snapshot.report.reportVersion}, nhưng lệnh duyệt truyền v${reportVersion}.`,
    );
  }
  if (snapshot.report.draftVersion !== snapshot.draft.version) {
    throw new Error(
      `Báo cáo report v${snapshot.report.reportVersion} thuộc draft v${snapshot.report.draftVersion}, không khớp draft hiện tại v${snapshot.draft.version}.`,
    );
  }
  if (snapshot.report.errors.length > 0) {
    throw new Error(
      `Không thể duyệt cuối vì báo cáo còn ${snapshot.report.errors.length} lỗi kỹ thuật chưa xử lý.`,
    );
  }

  const decCheck = validateEditorialDecisions(snapshot.report, decisions);
  if (!decCheck.valid) {
    const parts: string[] = [];
    if (decCheck.missingWarningIds.length > 0) {
      parts.push(`Thiếu quyết định cho cảnh báo: ${decCheck.missingWarningIds.join(", ")}`);
    }
    if (decCheck.invalidReasonWarningIds.length > 0) {
      parts.push(`Thiếu lý do cho cảnh báo: ${decCheck.invalidReasonWarningIds.join(", ")}`);
    }
    if (decCheck.unknownWarningIds.length > 0) {
      parts.push(`ID cảnh báo không tồn tại trong báo cáo hiện tại: ${decCheck.unknownWarningIds.join(", ")}`);
    }
    throw new Error(`Quyết định duyệt cuối chưa hợp lệ: ${parts.join("; ")}`);
  }
}
