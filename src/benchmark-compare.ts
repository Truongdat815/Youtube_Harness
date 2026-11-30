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
