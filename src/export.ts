import path from "node:path";
import type { RunSnapshot } from "./contracts.ts";
import { assertExportEligible } from "./workflow/guards.ts";
import { ensureDir, writeFileAtomic, writeJsonAtomic } from "./utils/fs.ts";
import { renderScriptMarkdown } from "./export/script-md.ts";
import { renderEvidenceMarkdown } from "./export/evidence-md.ts";
import { renderYoutubeMetadataMarkdown } from "./export/metadata-md.ts";
import { buildRunReportJson } from "./export/run-report-json.ts";

export interface ExportResult {
  outDir: string;
  files: {
    script: string;
    evidence: string;
    metadata: string;
    runReport: string;
  };
}

export function exportApprovedRun(snapshot: RunSnapshot, outDir: string): ExportResult {
  assertExportEligible(snapshot);

  const resolvedOut = path.resolve(outDir);
  ensureDir(resolvedOut);

  const scriptPath = path.join(resolvedOut, "script.md");
  const evidencePath = path.join(resolvedOut, "evidence.md");
  const metadataPath = path.join(resolvedOut, "youtube-metadata.md");
  const runReportPath = path.join(resolvedOut, "run-report.json");

  writeFileAtomic(scriptPath, renderScriptMarkdown(snapshot, resolvedOut));
  writeFileAtomic(evidencePath, renderEvidenceMarkdown(snapshot));
  writeFileAtomic(metadataPath, renderYoutubeMetadataMarkdown(snapshot));

  const reportPayload = buildRunReportJson(
    snapshot,
    ["script.md", "evidence.md", "youtube-metadata.md", "run-report.json"],
    resolvedOut,
  );
  writeJsonAtomic(runReportPath, reportPayload);

  return {
    outDir: resolvedOut,
    files: {
      script: scriptPath,
      evidence: evidencePath,
      metadata: metadataPath,
      runReport: runReportPath,
    },
  };
}
