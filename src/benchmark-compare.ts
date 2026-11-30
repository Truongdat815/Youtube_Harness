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
