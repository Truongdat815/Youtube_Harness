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
