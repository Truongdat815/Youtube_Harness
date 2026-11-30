import type {
  Claim,
  ClaimAssessment,
  EvidenceLevel,
  EvidenceLink,
  Passage,
  Source,
} from "../contracts.ts";

export function formatEvidenceLevelLabel(
  level: EvidenceLevel,
  originCount: number,
): string {
  switch (level) {
    case "creator_view":
      return "Quan điểm / trải nghiệm creator";
    case "two_plus_sources":
      return `${originCount} nguồn hỗ trợ (2+ nguồn)`;
    case "one_source":
      return "1 nguồn hỗ trợ";
    case "no_source_found":
      return "Chưa tìm thấy nguồn hỗ trợ trong tập đã kiểm";
  }
}
