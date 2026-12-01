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
  const a = new Set(normalizeForSimilarity(expectedText).split(" ").filter(Boolean));
  const b = new Set(normalizeForSimilarity(predictedText).split(" ").filter(Boolean));
  if (a.size === 0 || b.size === 0) return false;
  const lenRatio = Math.min(a.size, b.size) / Math.max(a.size, b.size);
  if (lenRatio >= 0.5 && (containsNormalizedQuote(predictedText, expectedText) || containsNormalizedQuote(expectedText, predictedText))) {
    return true;
  }
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  const f1 = (2 * inter) / (a.size + b.size);
  return f1 >= 0.7;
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
  const usedPredIds = new Set<string>();

  for (const exp of dataset.expectedClaims) {
    const match = predicted.claims.find(
      (pred) =>
        !usedPredIds.has(pred.claimId) &&
        pred.location === exp.location &&
        pred.kind === exp.kind &&
        claimsMatch(exp.text, pred.text),
    );
    if (match) {
      usedPredIds.add(match.claimId);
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
    const predLinks = predClaimId
      ? predicted.evidenceLinks.filter(
          (l) => l.claimId === predClaimId && l.passageId === expLink.passageId,
        )
      : [];
    const hasSupportVerdict = predLinks.some((l) => l.verdict === "supports");
    const predictedVerdict: string = hasSupportVerdict
      ? "supports"
      : (predLinks[0]?.verdict ?? "missing");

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
  const parsed = VerifierModelOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const validation = validateVerifierSchemaAndRefs(
      raw,
      dataset.draft,
      dataset.sources,
      dataset.passages,
    );
    const totalExpectedClaims = dataset.expectedClaims.length;
    const totalNonSupportPairs = dataset.expectedLinks.filter(
      (l) => l.expectedVerdict !== "supports",
    ).length;
    return {
      datasetName: dataset.datasetName,
      modelName: modelAdapter.modelName,
      providerName: modelAdapter.providerName,
      promptVersion: PROMPT_VERSIONS.verifier,
      evaluatedAt: new Date().toISOString(),
      totalExpectedClaims,
      matchedClaims: 0,
      missedClaimsCount: totalExpectedClaims,
      missedClaimsRate: totalExpectedClaims > 0 ? 1 : 0,
      totalNonSupportPairs,
      falsePositiveSupportsCount: 0,
      falsePositiveSupportsRate: 0,
      exactVerdictMatches: 0,
      totalExpectedPairs: dataset.expectedLinks.length,
      technicalErrors: validation.errors,
      errorCases: dataset.expectedClaims.map((exp) => ({
        type: "missed_claim",
        expectedClaimId: exp.expectedClaimId,
        location: exp.location,
        expectedText: exp.text,
      })),
    };
  }
  return scoreVerifierOutput(dataset, parsed.data, {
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
