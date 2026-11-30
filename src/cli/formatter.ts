import type { RunSnapshot } from "../contracts.ts";
import { formatHumanLocation } from "../evidence.ts";

export function formatRunStatusSummary(snapshot: RunSnapshot): string {
  const lines = [
    `runId: ${snapshot.runId}`,
    `mode: ${snapshot.mode}`,
    `status: ${snapshot.status}`,
    `outlineVersion: ${snapshot.outline?.version ?? 0}`,
    `draftVersion: ${snapshot.draft?.version ?? 0}`,
    `reportVersion: ${snapshot.report?.reportVersion ?? 0}`,
    `budget: ${snapshot.budget.usedModelCalls}/${snapshot.budget.maxModelCalls} (cycle #${snapshot.budget.cycleId}, total=${snapshot.budget.totalModelCalls})`,
  ];

  if (snapshot.repairState) {
    lines.push(`repairNeeded: [${snapshot.repairState.step}] ${snapshot.repairState.reason}`);
  }
  if (snapshot.briefCheck && !snapshot.briefCheck.ready) {
    lines.push("questions:");
    for (const q of snapshot.briefCheck.questions) {
      lines.push(`  - [${q.id}] ${q.question}`);
    }
  }

  return lines.join("\n");
}
