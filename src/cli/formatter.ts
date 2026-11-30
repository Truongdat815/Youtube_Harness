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

export function formatRunShowDetails(snapshot: RunSnapshot): string {
  const sections: string[] = [formatRunStatusSummary(snapshot), ""];

  if (snapshot.status === "AWAITING_OUTLINE_APPROVAL" && snapshot.outline) {
    sections.push(`=== DÀN Ý v${snapshot.outline.version} (${snapshot.outline.estimatedMinutes} phút) ===`);
    for (const sc of snapshot.outline.scenes) {
      sections.push(`- ${sc.sceneId} (${sc.seconds}s): ${sc.purpose}`);
      for (const kp of sc.keyPoints) {
        sections.push(`    • ${kp}`);
      }
      if (sc.passageIds.length > 0) {
        sections.push(`    [Nguồn gợi ý: ${sc.passageIds.join(", ")}]`);
      }
    }
  }

  if (snapshot.draft) {
    sections.push(`=== BẢN NHÁP draft v${snapshot.draft.version} (outline v${snapshot.draft.outlineVersion}) ===`);
    sections.push(`Tiêu đề: ${snapshot.draft.title}`);
    sections.push(`Mô tả: ${snapshot.draft.description}`);
    for (const sc of snapshot.draft.scenes) {
      sections.push(`\n[${sc.sceneId} · ${sc.seconds}s] ${sc.narration}`);
      sections.push(`  Visual: ${sc.visualCue}`);
    }
  }

  if (snapshot.report) {
    sections.push("");
    sections.push(
      `=== BÁO CÁO KIỂM CHỨNG report v${snapshot.report.reportVersion} (draft v${snapshot.report.draftVersion}, search=${snapshot.report.searchStatus}) ===`,
    );
    for (const a of snapshot.report.assessments) {
      const conflictTag = a.hasConflict ? " [MÂU THUẪN]" : "";
      const internalTag = a.internalOnly ? " [NỘI BỘ]" : "";
      sections.push(
        `- ${a.claimId} | ${formatHumanLocation(a.location)} | ${a.evidenceLabel}${conflictTag}${internalTag}`,
      );
      sections.push(`    "${a.text}"`);
    }

    if (snapshot.report.similarityNote) {
      sections.push(`\nSo lặp kịch bản cũ: ${snapshot.report.similarityNote}`);
    } else if (snapshot.report.similarityFlags.length > 0) {
      sections.push("\nCảnh báo trùng kịch bản cũ:");
      for (const f of snapshot.report.similarityFlags) {
        sections.push(
          `- ${f.flagId} | Cảnh ${f.sceneId} vs ${f.previousFile} (điểm ${f.score.toFixed(2)}, ${f.matchType})`,
        );
      }
    }

    if (snapshot.report.warnings.length > 0) {
      sections.push("\nCảnh báo biên tập cần quyết định:");
      for (const w of snapshot.report.warnings) {
        sections.push(`- ${w.warningId}: ${w.message}`);
      }
    }

    if (snapshot.report.errors.length > 0) {
      sections.push("\nLỖI KỸ THUẬT (cần sửa trước khi duyệt):");
      for (const e of snapshot.report.errors) {
        sections.push(`- [${e.code} @ ${e.location}] ${e.message}`);
      }
    }
  }

  return sections.join("\n");
}
