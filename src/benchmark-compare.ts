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
