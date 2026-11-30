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
