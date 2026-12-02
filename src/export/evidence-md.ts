import type { RunSnapshot } from "../contracts.ts";
import { formatHumanLocation } from "../evidence.ts";
import { makeWarningId } from "../utils/ids.ts";

function collapseInline(s: string): string {
  return s.replace(/[\r\n]+/g, " ").trim();
}

function escapeTableCell(s: string): string {
  return collapseInline(s).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

export function renderEvidenceMarkdown(snapshot: RunSnapshot): string {
  const report = snapshot.report!;
  const approval = snapshot.finalApproval!;
  const sourceMap = new Map(snapshot.sources.map((s) => [s.sourceId, s]));
  const passageMap = new Map(snapshot.passages.map((p) => [p.passageId, p]));
  const decisionByWarning = new Map(approval.decisions.map((d) => [d.warningId, d]));

  const lines: string[] = [
    `# Bảng mức độ bằng chứng & kiểm chứng`,
    "",
    `- **Run ID:** \`${snapshot.runId}\``,
    `- **Cặp phiên bản đã duyệt:** draft v${approval.draftVersion} / report v${approval.reportVersion}`,
    `- **Trạng thái tra cứu nguồn:** ${report.searchStatus === "complete" ? "Hoàn tất" : "Tra cứu chưa hoàn tất (incomplete)"}`,
    `- **Người duyệt:** ${approval.approvedBy} (${approval.approvedAt})`,
    "",
    "## 1. Bảng đánh giá từng phát biểu",
    "",
    "| Mã | Vị trí | Phát biểu | Loại | Mức bằng chứng | Cờ đặc biệt | Nguồn hỗ trợ | Quyết định creator |",
    "|---|---|---|---|---|---|---|---|",
  ];

  for (const a of report.assessments) {
    const flags: string[] = [];
    if (a.hasConflict) flags.push("Có nguồn mâu thuẫn");
    if (a.internalOnly) flags.push("Chỉ nguồn nội bộ (internal)");
    if (a.hasUnknownOrigin) flags.push("Xuất xứ chưa rõ");
    if (a.kind === "creator_view") flags.push(`Từ brief: ${a.briefAttribution ?? "CreatorBrief"}`);

    const seenOrigins = new Set<string>();
    const sourceNames: string[] = [];
    for (const sid of a.supportingSourceIds) {
      const s = sourceMap.get(sid);
      if (!s) {
        sourceNames.push(sid);
        continue;
      }
      const dedupKey = s.originId ?? s.sourceId;
      if (seenOrigins.has(dedupKey)) continue;
      seenOrigins.add(dedupKey);
      const badge = s.visibility === "internal" ? " [internal]" : "";
      const urlNote = s.visibility === "public" && s.url ? ` (${s.url})` : "";
      sourceNames.push(`${s.authorOrOrg ?? s.title}${badge}${urlNote}`);
    }

    const relatedWarnings = report.warnings.filter((w) => w.claimId === a.claimId);
    const decTexts = relatedWarnings.map((w) => {
      const d = decisionByWarning.get(w.warningId);
      return d ? `${d.action}: ${d.reason}` : "Đã xử lý";
    });

    lines.push(
      `| ${escapeTableCell(a.claimId)} | ${escapeTableCell(formatHumanLocation(a.location))} | ${escapeTableCell(a.text)} | ${a.kind} | ${escapeTableCell(a.evidenceLabel)} | ${escapeTableCell(flags.join("; ") || "—")} | ${escapeTableCell(sourceNames.join(", ") || "Trống")} | ${escapeTableCell(decTexts.join("; ") || "Đạt chuẩn")} |`,
    );
  }

  lines.push("", "## 2. Chi tiết đoạn nguồn (gồm cả nguồn nội bộ)", "");
  for (const p of snapshot.passages) {
    const src = sourceMap.get(p.sourceId);
    const vis = src?.visibility ?? "public";
    const urlNote = vis === "public" && src?.url ? ` (${src.url})` : "";
    lines.push(
      `- **${p.passageId}** (\`${p.sourceId}\` · \`${vis}\` · origin=\`${src?.originId ?? "null"}\`) — ${collapseInline(src?.title ?? "")}${urlNote}: "${collapseInline(p.text)}"`,
    );
  }

  lines.push("", "## 3. Đối chiếu trùng lặp kịch bản cũ", "");
  if (report.similarityNote) {
    lines.push(`_${report.similarityNote}_`);
  } else if (report.similarityFlags.length === 0) {
    lines.push("Không phát hiện đoạn lời thoại nào trùng lặp vượt ngưỡng với kịch bản cũ.");
  } else {
    for (const flag of report.similarityFlags) {
      const expectedWarningId = makeWarningId("similarity_overlap", flag.flagId);
      const matchingWarn = report.warnings.find(
        (w) => w.category === "similarity_overlap" && w.warningId === expectedWarningId,
      );
      const dec = matchingWarn ? decisionByWarning.get(matchingWarn.warningId) : undefined;
      lines.push(
        `- **${flag.flagId}** | Cảnh \`${flag.sceneId}\` vs \`${flag.previousFile}\` | Điểm: **${flag.score.toFixed(2)}** (${flag.matchType})`,
      );
      lines.push(`  - Bản nháp: "${collapseInline(flag.draftExcerpt)}"`);
      lines.push(`  - Kịch bản cũ: "${collapseInline(flag.previousExcerpt)}"`);
      if (dec) {
        lines.push(`  - Quyết định creator: \`${dec.action}\` — ${collapseInline(dec.reason)}`);
      }
    }
  }

  if (report.warnings.length > 0) {
    lines.push("", "## 4. Tổng hợp quyết định cho cảnh báo biên tập", "");
    for (const w of report.warnings) {
      const d = decisionByWarning.get(w.warningId);
      const passageSnippets = (w.passageIds ?? [])
        .map((pid) => passageMap.get(pid)?.text)
        .filter((t): t is string => Boolean(t))
        .map((t) => collapseInline(t));
      lines.push(`- **${w.warningId}** (${w.category}): ${collapseInline(w.message)}`);
      if (passageSnippets.length > 0) {
        lines.push(`  - Đoạn liên quan: ${passageSnippets.join(" / ")}`);
      }
      if (d) {
        lines.push(`  - Quyết định: \`${d.action}\` — ${collapseInline(d.reason)}`);
      }
    }
  }

  return lines.join("\n") + "\n";
}
