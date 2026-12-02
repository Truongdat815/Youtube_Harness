import type {
  Claim,
  ClaimAssessment,
  DraftBundle,
  EditorialWarning,
  ReviewDecision,
  ReviewReport,
  SearchStatus,
  SimilarityFlag,
  Source,
} from "../contracts.ts";
import { makeWarningId } from "../utils/ids.ts";
import { containsNormalizedQuote } from "../utils/text.ts";
import { formatHumanLocation } from "./location.ts";

export function buildClaimEditorialWarnings(
  assessments: ClaimAssessment[],
  sources: Source[],
): EditorialWarning[] {
  const warnings: EditorialWarning[] = [];
  const sourceMap = new Map(sources.map((s) => [s.sourceId, s]));

  for (const a of assessments) {
    if (a.kind === "creator_view") continue;

    if (a.evidenceLevel === "no_source_found") {
      warnings.push({
        warningId: makeWarningId("unverified_claim", a.claimId),
        category: "unverified_claim",
        location: a.location,
        claimId: a.claimId,
        message: `[${formatHumanLocation(a.location)}] Phát biểu ${a.claimId} chưa tìm thấy nguồn hỗ trợ: "${a.text}"`,
        requiresDecision: true,
      });
    }

    if (a.hasConflict) {
      warnings.push({
        warningId: makeWarningId("conflicting_evidence", a.claimId),
        category: "conflicting_evidence",
        location: a.location,
        claimId: a.claimId,
        passageIds: a.conflictingPassageIds,
        message: `[${formatHumanLocation(a.location)}] Phát biểu ${a.claimId} có nguồn mâu thuẫn (${a.conflictingPassageIds.join(", ")}).`,
        requiresDecision: true,
      });
    }

    if (a.internalOnly) {
      warnings.push({
        warningId: makeWarningId("internal_only_evidence", a.claimId),
        category: "internal_only_evidence",
        location: a.location,
        claimId: a.claimId,
        sourceIds: a.supportingSourceIds,
        message: `[${formatHumanLocation(a.location)}] Phát biểu ${a.claimId} chỉ có nguồn nội bộ hỗ trợ (${a.supportingSourceIds.join(", ")}), cần creator xác nhận cách diễn đạt.`,
        requiresDecision: true,
      });
    }

    if (a.hasUnknownOrigin) {
      const unknownIds = a.supportingSourceIds.filter((sid) => {
        const src = sourceMap.get(sid);
        return src?.originId === null || src?.originConfirmed === false;
      });
      for (const sid of unknownIds) {
        warnings.push({
          warningId: makeWarningId("unknown_source_origin", `${a.claimId}:${sid}`),
          category: "unknown_source_origin",
          location: a.location,
          claimId: a.claimId,
          sourceIds: [sid],
          message: `Nguồn ${sid} hỗ trợ cho ${a.claimId} chưa được xác nhận xuất xứ gốc, cần creator xem lại.`,
          requiresDecision: true,
        });
      }
    }
  }

  return warnings;
}

export function findUncoveredNumericWarnings(
  draft: DraftBundle,
  claims: Claim[],
): EditorialWarning[] {
  const warnings: EditorialWarning[] = [];
  const targets: Array<{ location: string; text: string }> = [
    { location: "title", text: draft.title },
    { location: "description", text: draft.description },
    ...draft.scenes.map((sc) => ({
      location: `scenes.${sc.sceneId}.narration`,
      text: sc.narration,
    })),
  ];

  // Match factual statistics, years, Vietnamese dates/deadlines, ratios, temperatures, and measurements
  // (intentionally ignores casual "30 giây" recap phrasing).
  const numericRegex =
    /(?:\bnăm\s+(?:1[0-9]{3}|20[0-9]{2})|\bngày\s+\d{1,2}(?:\s+tháng\s+\d{1,2}(?:\s+năm\s+\d{4})?)?|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\b\d+(?:[.,]\d+)*(?:\s*%|\s*°[CFK]|\s*(?:km\/s|m\/s|nm|mm|cm|km|mg|kg|lít|ml|độ|triệu|tỷ|tỉ|nghìn|ngàn|năm|lần|hz|khz|mhz|ghz|usd|vnd|đồng))|\b\d+\s*:\s*\d+)(?=\s|$|[.,!?;:)"'\u201d/–—-])/gi;

  for (const target of targets) {
    const sentences = target.text
      .split(/(?<=[.!?])\s+|\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const locClaims = claims.filter((c) => c.location === target.location);

    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i];
      const numericMatches = [...sentence.matchAll(numericRegex)].map((m) => m[0].trim());
      if (numericMatches.length === 0) continue;

      const uncoveredNumbers = numericMatches.filter(
        (numToken) =>
          !locClaims.some(
            (c) =>
              containsNormalizedQuote(c.text, numToken) &&
              (containsNormalizedQuote(sentence, c.text) ||
                containsNormalizedQuote(c.text, sentence)),
          ),
      );
      if (uncoveredNumbers.length > 0) {
        warnings.push({
          warningId: makeWarningId("unverified_claim", `numeric:${target.location}:${i + 1}`),
          category: "unverified_claim",
          location: target.location,
          message: `[${formatHumanLocation(target.location)}] Phát hiện câu chứa số liệu (${uncoveredNumbers.join(", ")}) chưa được Verifier bao phủ: "${sentence}"`,
          requiresDecision: true,
        });
      }
    }
  }

  return warnings;
}

export function buildAllEditorialWarnings(input: {
  assessments: ClaimAssessment[];
  sources: Source[];
  searchStatus: SearchStatus;
  similarityFlags: SimilarityFlag[];
  draft?: DraftBundle;
  claims?: Claim[];
}): EditorialWarning[] {
  const warnings = buildClaimEditorialWarnings(input.assessments, input.sources);

  if (input.draft && input.claims) {
    warnings.push(...findUncoveredNumericWarnings(input.draft, input.claims));
  }

  if (input.searchStatus === "incomplete") {
    warnings.push({
      warningId: makeWarningId("search_incomplete", "global"),
      category: "search_incomplete",
      location: "search",
      message:
        "Tra cứu nguồn chưa hoàn tất do có truy vấn lỗi/timeout. Creator cần kiểm tra phạm vi bằng chứng trước khi duyệt.",
      requiresDecision: true,
    });
  }

  for (const flag of input.similarityFlags) {
    warnings.push({
      warningId: makeWarningId("similarity_overlap", flag.flagId),
      category: "similarity_overlap",
      location: `scenes.${flag.sceneId}.narration`,
      message: `[Cảnh ${flag.sceneId}] Đoạn lời thoại trùng/giống kịch bản cũ "${flag.previousFile}" (điểm ${flag.score.toFixed(2)}, kiểu ${flag.matchType}).`,
      requiresDecision: true,
    });
  }

  return warnings;
}

export interface DecisionValidationResult {
  valid: boolean;
  missingWarningIds: string[];
  invalidReasonWarningIds: string[];
  unknownWarningIds: string[];
  duplicateWarningIds: string[];
}

export function validateEditorialDecisions(
  report: Pick<ReviewReport, "warnings">,
  decisions: ReviewDecision[],
): DecisionValidationResult {
  const requiredIds = new Set(
    report.warnings.filter((w) => w.requiresDecision).map((w) => w.warningId),
  );
  const allWarningIds = new Set(report.warnings.map((w) => w.warningId));
  const decisionMap = new Map<string, ReviewDecision>();

  const invalidReasonWarningIds: string[] = [];
  const unknownWarningIds: string[] = [];
  const duplicateWarningIds: string[] = [];

  for (const dec of decisions) {
    if (!allWarningIds.has(dec.warningId)) {
      unknownWarningIds.push(dec.warningId);
      continue;
    }
    if (!dec.reason || dec.reason.trim().length === 0) {
      invalidReasonWarningIds.push(dec.warningId);
      continue;
    }
    if (decisionMap.has(dec.warningId)) {
      duplicateWarningIds.push(dec.warningId);
      continue;
    }
    decisionMap.set(dec.warningId, dec);
  }

  const missingWarningIds: string[] = [];
  for (const reqId of requiredIds) {
    if (!decisionMap.has(reqId)) {
      missingWarningIds.push(reqId);
    }
  }

  return {
    valid:
      missingWarningIds.length === 0 &&
      invalidReasonWarningIds.length === 0 &&
      unknownWarningIds.length === 0 &&
      duplicateWarningIds.length === 0,
    missingWarningIds,
    invalidReasonWarningIds,
    unknownWarningIds,
    duplicateWarningIds,
  };
}
