import { z } from "zod";
import {
  ClaimKindSchema,
  CreatorBriefSchema,
  DraftBundleSchema,
  EvidenceVerdictSchema,
  PassageSchema,
  SourceSchema,
  VerifierModelOutputSchema,
  type VerifierModelOutput,
} from "./contracts.ts";
import type { ModelAdapter } from "./adapters/model.ts";
import { PROMPT_VERSIONS } from "./constants.ts";
import { containsNormalizedQuote, normalizeForSimilarity } from "./utils/text.ts";

export const ExpectedClaimSchema = z.object({
  expectedClaimId: z.string().min(1),
  location: z.string().min(1),
  text: z.string().min(1),
  kind: ClaimKindSchema,
});
export type ExpectedClaim = z.infer<typeof ExpectedClaimSchema>;

export const ExpectedLinkLabelSchema = z.object({
  expectedClaimId: z.string().min(1),
  passageId: z.string().min(1),
  expectedVerdict: EvidenceVerdictSchema,
});
export type ExpectedLinkLabel = z.infer<typeof ExpectedLinkLabelSchema>;

export const VerifierBenchmarkDatasetSchema = z.object({
  datasetName: z.string().min(1),
  annotator: z.string().min(1),
  brief: CreatorBriefSchema,
  draft: DraftBundleSchema,
  sources: z.array(SourceSchema),
  passages: z.array(PassageSchema),
  expectedClaims: z.array(ExpectedClaimSchema).min(1),
  expectedLinks: z.array(ExpectedLinkLabelSchema).min(1),
});
export type VerifierBenchmarkDataset = z.infer<typeof VerifierBenchmarkDatasetSchema>;

export interface VerifierEvalErrorCase {
  type: "missed_claim" | "false_positive_supports" | "verdict_mismatch";
  expectedClaimId: string;
  location: string;
  expectedText: string;
  passageId?: string;
  expectedVerdict?: string;
  predictedVerdict?: string;
}

export interface VerifierEvalReport {
  datasetName: string;
  modelName: string;
  providerName: string;
  promptVersion: string;
  evaluatedAt: string;
  totalExpectedClaims: number;
  matchedClaims: number;
  missedClaimsCount: number;
  missedClaimsRate: number;
  totalNonSupportPairs: number;
  falsePositiveSupportsCount: number;
  falsePositiveSupportsRate: number;
  exactVerdictMatches: number;
  totalExpectedPairs: number;
  errorCases: VerifierEvalErrorCase[];
}
