import type { RunSnapshot } from "../contracts.ts";

export function buildRunReportJson(snapshot: RunSnapshot, exportedFiles: string[], outDir?: string) {
  const exportedAt = new Date().toISOString();
  const lastEvent = snapshot.events[snapshot.events.length - 1];
  const eventsWithExport =
    lastEvent?.type === "exported"
      ? snapshot.events
      : [
          ...snapshot.events,
          {
            timestamp: exportedAt,
            type: "exported",
            status: "EXPORTED" as const,
            detail: `Đã xuất đủ 4 tài liệu bàn giao${outDir ? ` tới ${outDir}` : ""}.`,
            metadata: outDir ? { outDir } : undefined,
          },
        ];

  return {
    runId: snapshot.runId,
    mode: snapshot.mode,
    status: "EXPORTED",
    exportedAt,
    versions: {
      outlineVersion: snapshot.draft!.outlineVersion,
      draftVersion: snapshot.draft!.version,
      reportVersion: snapshot.report!.reportVersion,
    },
    outlineApproval: snapshot.outlineApproval ?? null,
    finalApproval: snapshot.finalApproval!,
    decisions: snapshot.finalApproval!.decisions,
    searchStatus: snapshot.report!.searchStatus,
    searchLogs: snapshot.searchLogs,
    budget: snapshot.budget,
    summary: {
      claimCount: snapshot.report!.claims.length,
      warningCount: snapshot.report!.warnings.length,
      errorCount: snapshot.report!.errors.length,
      similarityFlagCount: snapshot.report!.similarityFlags.length,
      repairCount: snapshot.report!.repairCount,
    },
    generatedVisuals: snapshot.generatedVisuals,
    exportedFiles,
    events: eventsWithExport,
  };
}
