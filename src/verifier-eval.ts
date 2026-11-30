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

function claimsMatch(expectedText: string, predictedText: string): boolean {
  if (containsNormalizedQuote(predictedText, expectedText)) return true;
  if (containsNormalizedQuote(expectedText, predictedText)) return true;
  const a = new Set(normalizeForSimilarity(expectedText).split(" ").filter(Boolean));
  const b = new Set(normalizeForSimilarity(predictedText).split(" ").filter(Boolean));
  if (a.size === 0 || b.size === 0) return false;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / Math.min(a.size, b.size) >= 0.7;
}

export function scoreVerifierOutput(
  dataset: VerifierBenchmarkDataset,
  predicted: VerifierModelOutput,
  meta: { modelName: string; providerName: string; promptVersion?: string },
): VerifierEvalReport {
  const errorCases: VerifierEvalErrorCase[] = [];
  const expectedToPredictedId = new Map<string, string>();

  for (const exp of dataset.expectedClaims) {
    const match = predicted.claims.find(
      (pred) => pred.location === exp.location && claimsMatch(exp.text, pred.text),
    );
    if (match) {
      expectedToPredictedId.set(exp.expectedClaimId, match.claimId);
    } else {
      errorCases.push({
        type: "missed_claim",
        expectedClaimId: exp.expectedClaimId,
        location: exp.location,
        expectedText: exp.text,
      });
    }
  }

  let totalNonSupportPairs = 0;
  let falsePositiveSupportsCount = 0;
  let exactVerdictMatches = 0;

  for (const expLink of dataset.expectedLinks) {
    const expClaim = dataset.expectedClaims.find(
      (c) => c.expectedClaimId === expLink.expectedClaimId,
    );
    const predClaimId = expectedToPredictedId.get(expLink.expectedClaimId);
    const predLink = predClaimId
      ? predicted.evidenceLinks.find(
          (l) => l.claimId === predClaimId && l.passageId === expLink.passageId,
        )
      : undefined;
    const predictedVerdict = predLink?.verdict ?? "missing";

    if (expLink.expectedVerdict !== "supports") {
      totalNonSupportPairs += 1;
      if (predictedVerdict === "supports") {
        falsePositiveSupportsCount += 1;
        errorCases.push({
          type: "false_positive_supports",
          expectedClaimId: expLink.expectedClaimId,
          location: expClaim?.location ?? "unknown",
          expectedText: expClaim?.text ?? "",
          passageId: expLink.passageId,
          expectedVerdict: expLink.expectedVerdict,
          predictedVerdict,
        });
      }
    }

    if (predictedVerdict === expLink.expectedVerdict) {
      exactVerdictMatches += 1;
    } else if (!(expLink.expectedVerdict !== "supports" && predictedVerdict === "supports")) {
      errorCases.push({
        type: "verdict_mismatch",
        expectedClaimId: expLink.expectedClaimId,
        location: expClaim?.location ?? "unknown",
        expectedText: expClaim?.text ?? "",
        passageId: expLink.passageId,
        expectedVerdict: expLink.expectedVerdict,
        predictedVerdict,
      });
    }
  }

  const totalExpectedClaims = dataset.expectedClaims.length;
  const matchedClaims = expectedToPredictedId.size;
  const missedClaimsCount = totalExpectedClaims - matchedClaims;

  return {
    datasetName: dataset.datasetName,
    modelName: meta.modelName,
    providerName: meta.providerName,
    promptVersion: meta.promptVersion ?? PROMPT_VERSIONS.verifier,
    evaluatedAt: new Date().toISOString(),
    totalExpectedClaims,
    matchedClaims,
    missedClaimsCount,
    missedClaimsRate:
      totalExpectedClaims > 0 ? Number((missedClaimsCount / totalExpectedClaims).toFixed(4)) : 0,
    totalNonSupportPairs,
    falsePositiveSupportsCount,
    falsePositiveSupportsRate:
      totalNonSupportPairs > 0
        ? Number((falsePositiveSupportsCount / totalNonSupportPairs).toFixed(4))
        : 0,
    exactVerdictMatches,
    totalExpectedPairs: dataset.expectedLinks.length,
    errorCases,
  };
}
