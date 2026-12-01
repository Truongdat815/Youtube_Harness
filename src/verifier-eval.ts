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
import { validateVerifierSchemaAndRefs } from "./evidence/validators.ts";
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
  technicalErrors: Array<{ code: string; location: string; message: string }>;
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
  const validation = validateVerifierSchemaAndRefs(
    predicted,
    dataset.draft,
    dataset.sources,
    dataset.passages,
  );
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

    const matchesExpected =
      predictedVerdict === expLink.expectedVerdict ||
      (expLink.expectedVerdict === "unrelated" && predictedVerdict === "missing" && Boolean(predClaimId));

    if (matchesExpected) {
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
    technicalErrors: validation.errors,
    errorCases,
  };
}

export async function runVerifierBenchmark(
  dataset: VerifierBenchmarkDataset,
  modelAdapter: ModelAdapter,
): Promise<VerifierEvalReport> {
  const raw = await modelAdapter.generate("verifier", {
    brief: dataset.brief,
    draft: dataset.draft,
    sources: dataset.sources,
    passages: dataset.passages,
  });
  const parsed = VerifierModelOutputSchema.parse(raw);
  return scoreVerifierOutput(dataset, parsed, {
    modelName: modelAdapter.modelName,
    providerName: modelAdapter.providerName,
    promptVersion: PROMPT_VERSIONS.verifier,
  });
}

export function renderVerifierEvalMarkdown(report: VerifierEvalReport): string {
  const lines = [
    `# Báo cáo đánh giá Verifier (${report.datasetName})`,
    "",
    `- **Provider / Model:** ${report.providerName} / \`${report.modelName}\``,
    `- **Prompt version:** \`${report.promptVersion}\``,
    `- **Thời điểm chấm:** ${report.evaluatedAt}`,
    `- **Phát biểu bị bỏ sót:** ${report.missedClaimsCount} / ${report.totalExpectedClaims} (${(report.missedClaimsRate * 100).toFixed(1)}%)`,
    `- **Cặp gắn nhầm \`supports\`:** ${report.falsePositiveSupportsCount} / ${report.totalNonSupportPairs} (${(report.falsePositiveSupportsRate * 100).toFixed(1)}%)`,
    `- **Khớp chính xác nhãn:** ${report.exactVerdictMatches} / ${report.totalExpectedPairs}`,
    `- **Lỗi kỹ thuật (schema/quote/ID):** ${report.technicalErrors.length}`,
    "",
    "## Chi tiết các ca sai",
    "",
  ];

  if (report.technicalErrors.length > 0) {
    lines.push("### Lỗi kỹ thuật Verifier");
    for (const techErr of report.technicalErrors) {
      lines.push(`- \`${techErr.code}\` (${techErr.location}): ${techErr.message}`);
    }
    lines.push("");
  }

  if (report.errorCases.length === 0) {
    lines.push("Không có ca sai nào trên bộ benchmark.");
  } else {
    for (const err of report.errorCases) {
      lines.push(
        `- **${err.type}** | \`${err.expectedClaimId}\` (${err.location})${err.passageId ? ` × \`${err.passageId}\`` : ""}: kỳ vọng \`${err.expectedVerdict ?? "present"}\`, nhận \`${err.predictedVerdict ?? "missing"}\` — "${err.expectedText}"`,
      );
    }
  }

  return lines.join("\n") + "\n";
}
