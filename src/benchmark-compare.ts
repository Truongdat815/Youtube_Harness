import type { CreatorBrief, DraftBundle, Passage, ReviewReport, Source } from "./contracts.ts";
import type { ModelAdapter } from "./adapters/model.ts";
import { assessAllClaims, validateVerifierSchemaAndRefs } from "./evidence.ts";
import { loadPreviousScripts } from "./ingestion.ts";
import { checkDraftAgainstPreviousScripts } from "./similarity.ts";

export interface SideRunMetrics {
  label: string;
  draftVersion: number;
  totalClaims: number;
  supportedClaims: number;
  twoPlusSourceClaims: number;
  unverifiedClaims: number;
  conflictingClaims: number;
  similarityFlagCount: number;
  technicalErrorCount: number;
  repairCount: number;
}

export interface BaselineComparisonReport {
  topic: string;
  modelName: string;
  comparedAt: string;
  directBaseline: SideRunMetrics;
  harnessRevised: SideRunMetrics;
  delta: {
    supportedClaimsDiff: number;
    unverifiedClaimsReduced: number;
    similarityFlagsReduced: number;
  };
}

export function summarizeReviewReport(label: string, report: ReviewReport): SideRunMetrics {
  const factAssessments = report.assessments.filter((a) => a.kind === "fact");
  const supportedClaims = factAssessments.filter((a) => a.supportingOriginCount >= 1).length;
  const twoPlusSourceClaims = factAssessments.filter((a) => a.evidenceLevel === "two_plus_sources").length;
  const unverifiedClaims = factAssessments.filter((a) => a.evidenceLevel === "no_source_found").length;
  const conflictingClaims = factAssessments.filter((a) => a.hasConflict).length;

  return {
    label,
    draftVersion: report.draftVersion,
    totalClaims: factAssessments.length,
    supportedClaims,
    twoPlusSourceClaims,
    unverifiedClaims,
    conflictingClaims,
    similarityFlagCount: report.similarityFlags.length,
    technicalErrorCount: report.errors.length,
    repairCount: report.repairCount,
  };
}

export async function evaluateDraftDirectSnapshot(input: {
  label: string;
  brief: CreatorBrief;
  draft: DraftBundle;
  sources: Source[];
  passages: Passage[];
  model: ModelAdapter;
  baseDir?: string;
}): Promise<SideRunMetrics> {
  const raw = await input.model.generate("verifier", {
    brief: input.brief,
    draft: input.draft,
    sources: input.sources,
    passages: input.passages,
  });
  const validated = validateVerifierSchemaAndRefs(raw, input.draft, input.sources, input.passages);
  const assessments = validated.output
    ? assessAllClaims(
        validated.output.claims,
        validated.output.evidenceLinks,
        input.sources,
        input.passages,
        input.brief,
      )
    : [];
  const prevScripts = loadPreviousScripts(input.brief.previousScripts ?? [], input.baseDir);
  const sim = checkDraftAgainstPreviousScripts(input.draft, prevScripts);

  return summarizeReviewReport(input.label, {
    reportVersion: 1,
    draftVersion: input.draft.version,
    searchStatus: "complete",
    claims: validated.output?.claims ?? [],
    evidenceLinks: validated.output?.evidenceLinks ?? [],
    assessments,
    similarityFlags: sim.flags,
    warnings: [],
    errors: validated.errors,
    repairCount: 0,
    createdAt: new Date().toISOString(),
  });
}

export function buildBaselineComparison(input: {
  topic: string;
  modelName: string;
  directBaseline: SideRunMetrics;
  harnessRevised: SideRunMetrics;
}): BaselineComparisonReport {
  return {
    topic: input.topic,
    modelName: input.modelName,
    comparedAt: new Date().toISOString(),
    directBaseline: input.directBaseline,
    harnessRevised: input.harnessRevised,
    delta: {
      supportedClaimsDiff:
        input.harnessRevised.supportedClaims - input.directBaseline.supportedClaims,
      unverifiedClaimsReduced:
        input.directBaseline.unverifiedClaims - input.harnessRevised.unverifiedClaims,
      similarityFlagsReduced:
        input.directBaseline.similarityFlagCount - input.harnessRevised.similarityFlagCount,
    },
  };
}

export function renderBaselineComparisonMarkdown(report: BaselineComparisonReport): string {
  const a = report.directBaseline;
  const b = report.harnessRevised;
  const fmtDiff = (diff: number) => (diff > 0 ? `+${diff}` : String(diff));
  return [
    `# So sánh Viết trực tiếp (Baseline) vs Script Harness`,
    "",
    `- **Chủ đề:** ${report.topic}`,
    `- **Model:** \`${report.modelName}\``,
    `- **Thời điểm đo:** ${report.comparedAt}`,
    "",
    "| Chỉ số | Viết trực tiếp (v1) | Sau Harness + Sửa (v2) | Chênh lệch |",
    "|---|---:|---:|---:|",
    `| Tổng phát biểu sự thật | ${a.totalClaims} | ${b.totalClaims} | ${fmtDiff(b.totalClaims - a.totalClaims)} |`,
    `| Phát biểu có nguồn hỗ trợ | ${a.supportedClaims} | ${b.supportedClaims} | ${fmtDiff(report.delta.supportedClaimsDiff)} |`,
    `| Phát biểu đạt 2+ nguồn | ${a.twoPlusSourceClaims} | ${b.twoPlusSourceClaims} | ${fmtDiff(b.twoPlusSourceClaims - a.twoPlusSourceClaims)} |`,
    `| Phát biểu thiếu bằng chứng | ${a.unverifiedClaims} | ${b.unverifiedClaims} | ${fmtDiff(b.unverifiedClaims - a.unverifiedClaims)} |`,
    `| Cảnh báo trùng kịch bản cũ | ${a.similarityFlagCount} | ${b.similarityFlagCount} | ${fmtDiff(b.similarityFlagCount - a.similarityFlagCount)} |`,
    `| Số vòng sửa kỹ thuật | ${a.repairCount} | ${b.repairCount} | ${fmtDiff(b.repairCount - a.repairCount)} |`,
    "",
  ].join("\n");
}
