import type { RunSnapshot } from "./contracts.ts";
import type { RunStore } from "./run-store.ts";

export interface RunListEntry {
  runId: string;
  mode: string;
  status: string;
  topic: string;
  outlineVersion: number;
  draftVersion: number;
  reportVersion: number;
  updatedAt: string;
}

export function listRunSummaries(store: RunStore): RunListEntry[] {
  return store.listRunIds().map((runId) => {
    const snap = store.load(runId);
    return {
      runId: snap.runId,
      mode: snap.mode,
      status: snap.status,
      topic: snap.brief.topic,
      outlineVersion: snap.outline?.version ?? 0,
      draftVersion: snap.draft?.version ?? 0,
      reportVersion: snap.report?.reportVersion ?? 0,
      updatedAt: snap.updatedAt,
    };
  });
}
