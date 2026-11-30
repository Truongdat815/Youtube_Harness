import type { RunSnapshot } from "../contracts.ts";

export function buildRunReportJson(snapshot: RunSnapshot, exportedFiles: string[]) {
  return {
    runId: snapshot.runId,
    mode: snapshot.mode,
    status: "EXPORTED",
    exportedAt: new Date().toISOString(),
    versions: {
      outlineVersion: snapshot.outline?.version ?? null,
      draftVersion: snapshot.draft!.version,
      reportVersion: snapshot.report!.reportVersion,
    },
    outlineApproval: snapshot.outlineApproval ?? null,
    finalApproval: snapshot.finalApproval!,
    decisions: snapshot.finalApproval!.decisions,
    searchStatus: snapshot.searchStatus,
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
    events: snapshot.events,
  };
}
