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
