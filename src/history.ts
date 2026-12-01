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
  const entries: RunListEntry[] = [];
  for (const runId of store.listRunIds()) {
    try {
      const snap = store.load(runId);
      entries.push({
        runId: snap.runId,
        mode: snap.mode,
        status: snap.status,
        topic: snap.brief.topic,
        outlineVersion: snap.outline?.version ?? 0,
        draftVersion: snap.draft?.version ?? 0,
        reportVersion: snap.report?.reportVersion ?? 0,
        updatedAt: snap.updatedAt,
      });
    } catch {
      // Skip non-snapshot or corrupted files so one broken JSON never bricks listing
    }
  }
  return entries;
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

export function formatRunVersionHistory(snapshot: RunSnapshot): string {
  const lines = [
    `=== LỊCH SỬ PHIÊN ${snapshot.runId} (${snapshot.status}) ===`,
    `Ngân sách: cycle #${snapshot.budget.cycleId} (${snapshot.budget.usedModelCalls}/${snapshot.budget.maxModelCalls}), tổng=${snapshot.budget.totalModelCalls} (brief=${snapshot.budget.briefCalls}, outline=${snapshot.budget.outlineCalls}, writer=${snapshot.budget.writerCalls}, verifier=${snapshot.budget.verifierCalls})`,
    "",
    `Dàn ý đã tạo (${snapshot.outlineHistory.length}):`,
    ...snapshot.outlineHistory.map(
      (o) => `  - outline v${o.version}: ${o.scenes.length} cảnh (${o.estimatedMinutes} phút)${o.revisionNote ? ` — note: "${o.revisionNote}"` : ""}`,
    ),
    "",
    `Bản nháp đã tạo (${snapshot.draftHistory.length}):`,
    ...snapshot.draftHistory.map(
      (d) => `  - draft v${d.version} (outline v${d.outlineVersion}): "${d.title}"${d.revisionNote ? ` — note: "${d.revisionNote}"` : ""}`,
    ),
    "",
    `Báo cáo kiểm chứng (${snapshot.reportHistory.length}):`,
    ...snapshot.reportHistory.map(
      (r) => `  - report v${r.reportVersion} (draft v${r.draftVersion}): ${r.claims.length} claims, ${r.warnings.length} cảnh báo, ${r.errors.length} lỗi kỹ thuật, repairCount=${r.repairCount}`,
    ),
    "",
    `Dòng sự kiện (${snapshot.events.length}):`,
    ...snapshot.events.map((ev) => `  - [${ev.timestamp}] (${ev.status}) ${ev.type}: ${ev.detail}`),
  ];
  return lines.join("\n");
}
