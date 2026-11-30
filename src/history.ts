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

export function formatRunListTable(entries: RunListEntry[]): string {
  if (entries.length === 0) {
    return "Chưa có phiên làm việc nào trong thư mục runs.";
  }
  const lines = ["runId | mode | status | outline/draft/report | topic"];
  for (const e of entries) {
    lines.push(
      `${e.runId} | ${e.mode} | ${e.status} | v${e.outlineVersion}/v${e.draftVersion}/v${e.reportVersion} | ${e.topic}`,
    );
  }
  return lines.join("\n");
}
