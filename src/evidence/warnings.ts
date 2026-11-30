import type {
  ClaimAssessment,
  EditorialWarning,
  ReviewDecision,
  ReviewReport,
  SearchStatus,
  SimilarityFlag,
  Source,
} from "../contracts.ts";
import { makeWarningId } from "../utils/ids.ts";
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
      const unknownIds = a.supportingSourceIds.filter((sid) => sourceMap.get(sid)?.originId === null);
      for (const sid of unknownIds) {
        warnings.push({
          warningId: makeWarningId("unknown_source_origin", `${a.claimId}:${sid}`),
          category: "unknown_source_origin",
          location: a.location,
          claimId: a.claimId,
          sourceIds: [sid],
          message: `Nguồn ${sid} hỗ trợ cho ${a.claimId} chưa xác định xuất xứ (originId=null), cần creator xem lại.`,
          requiresDecision: true,
        });
      }
    }
  }

  return warnings;
}
