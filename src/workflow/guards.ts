import {
  assertValidTransition,
  type ReviewDecision,
  type RunSnapshot,
  type RunStatus,
} from "../contracts.ts";
import { validateEditorialDecisions } from "../evidence.ts";
import { computeSourcesFingerprint } from "../ingestion.ts";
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
  if (
    !snapshot.outline ||
    !snapshot.outlineApproval ||
    snapshot.outlineApproval.outlineVersion !== snapshot.outline.version ||
    snapshot.draft.outlineVersion !== snapshot.outline.version
  ) {
    throw new Error(
      `Dàn ý chưa được duyệt hoặc không khớp với bản nháp hiện tại (outline v${snapshot.outline?.version ?? 0}, approved v${snapshot.outlineApproval?.outlineVersion ?? 0}, draft.outlineVersion v${snapshot.draft.outlineVersion}).`,
    );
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
  if (snapshot.report.sourcesHash) {
    const currentHash = computeSourcesFingerprint(snapshot.sources, snapshot.passages);
    if (snapshot.report.sourcesHash !== currentHash) {
      throw new Error(
        "Báo cáo kiểm chứng không khớp tập nguồn hiện tại (tập nguồn đã thay đổi sau khi tạo báo cáo). Hãy chạy recheck trước khi duyệt cuối.",
      );
    }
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
    if (decCheck.duplicateWarningIds.length > 0) {
      parts.push(`Trùng lặp quyết định cho cảnh báo: ${decCheck.duplicateWarningIds.join(", ")}`);
    }
    throw new Error(`Quyết định duyệt cuối chưa hợp lệ: ${parts.join("; ")}`);
  }
}

export function assertExportEligible(snapshot: RunSnapshot): void {
  if (snapshot.status === "NEEDS_REPAIR") {
    throw new Error(
      `Từ chối xuất tài liệu: phiên đang ở trạng thái NEEDS_REPAIR (${snapshot.repairState?.reason ?? "lỗi kỹ thuật"}).`,
    );
  }
  if (!snapshot.finalApproval) {
    throw new Error(
      "Từ chối xuất tài liệu: phiên chưa có lần duyệt cuối hợp lệ (hoặc lần duyệt cũ đã hết hiệu lực do đổi bản nháp/nguồn).",
    );
  }
  if (snapshot.status !== "FINAL_APPROVED" && snapshot.status !== "EXPORTED") {
    throw new Error(
      `Từ chối xuất tài liệu: phiên đang ở trạng thái ${snapshot.status}, cần ở FINAL_APPROVED hoặc EXPORTED.`,
    );
  }
  if (!snapshot.draft || !snapshot.report) {
    throw new Error("Từ chối xuất tài liệu: thiếu bản nháp hoặc báo cáo kiểm chứng.");
  }
  if (
    !snapshot.outline ||
    !snapshot.outlineApproval ||
    snapshot.outlineApproval.outlineVersion !== snapshot.outline.version ||
    snapshot.draft.outlineVersion !== snapshot.outline.version
  ) {
    throw new Error(
      "Từ chối xuất tài liệu: dàn ý đã thay đổi hoặc chưa được duyệt khớp với bản nháp hiện tại.",
    );
  }
  if (snapshot.report.errors.length > 0) {
    throw new Error("Từ chối xuất tài liệu: báo cáo vẫn còn lỗi kỹ thuật.");
  }
  if (snapshot.report.sourcesHash) {
    const currentHash = computeSourcesFingerprint(snapshot.sources, snapshot.passages);
    if (snapshot.report.sourcesHash !== currentHash) {
      throw new Error("Từ chối xuất tài liệu: báo cáo không khớp tập nguồn hiện tại.");
    }
  }
  if (
    snapshot.finalApproval.draftVersion !== snapshot.draft.version ||
    snapshot.finalApproval.reportVersion !== snapshot.report.reportVersion ||
    snapshot.report.draftVersion !== snapshot.draft.version
  ) {
    throw new Error(
      `Từ chối xuất tài liệu: lần duyệt cuối (draft v${snapshot.finalApproval.draftVersion}/report v${snapshot.finalApproval.reportVersion}) không khớp phiên bản hiện tại (draft v${snapshot.draft.version}/report v${snapshot.report.reportVersion}).`,
    );
  }
  const decCheck = validateEditorialDecisions(snapshot.report, snapshot.finalApproval.decisions);
  if (!decCheck.valid) {
    const parts: string[] = [];
    if (decCheck.missingWarningIds.length > 0) {
      parts.push(`thiếu quyết định: ${decCheck.missingWarningIds.join(", ")}`);
    }
    if (decCheck.invalidReasonWarningIds.length > 0) {
      parts.push(`thiếu lý do: ${decCheck.invalidReasonWarningIds.join(", ")}`);
    }
    if (decCheck.unknownWarningIds.length > 0) {
      parts.push(`ID không tồn tại: ${decCheck.unknownWarningIds.join(", ")}`);
    }
    if (decCheck.duplicateWarningIds.length > 0) {
      parts.push(`trùng quyết định: ${decCheck.duplicateWarningIds.join(", ")}`);
    }
    throw new Error(
      `Từ chối xuất tài liệu: danh sách quyết định duyệt cuối không còn khớp các cảnh báo mở (${parts.join("; ")}).`,
    );
  }
}
