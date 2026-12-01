import type {
  Claim,
  ClaimAssessment,
  CreatorBrief,
  EvidenceLevel,
  EvidenceLink,
  Passage,
  Source,
} from "../contracts.ts";
import { normalizeForSimilarity, sha256Short, tokenizeByWhitespace } from "../utils/text.ts";

const COMMON_VI_STOPWORDS = new Set([
  "là", "và", "của", "các", "những", "một", "có", "trong", "cho", "với", "từ", "đến",
  "khi", "này", "đó", "được", "không", "rất", "hơn", "nhiều", "về", "như", "thì", "mà",
]);

export function reclassifyUngroundedCreatorViews(
  claims: Claim[],
  brief?: Pick<CreatorBrief, "creatorAngle" | "creatorExperiences">,
): Claim[] {
  if (!brief) return claims;
  const briefCorpus = [brief.creatorAngle ?? "", ...(brief.creatorExperiences ?? [])].join(" ");
  const briefTokens = new Set(
    tokenizeByWhitespace(briefCorpus).filter((t) => t.length >= 2 && !COMMON_VI_STOPWORDS.has(t)),
  );

  return claims.map((claim) => {
    if (claim.kind !== "creator_view") return claim;
    const claimTokens = tokenizeByWhitespace(claim.text).filter(
      (t) => t.length >= 2 && !COMMON_VI_STOPWORDS.has(t),
    );
    let overlap = 0;
    for (const tok of new Set(claimTokens)) {
      if (briefTokens.has(tok)) overlap += 1;
    }
    // Also reject numeric factual claims disguised as creator_view unless exact number is in brief
    const claimNumbers = claim.text.match(/\d+(?:[.,]\d+)?%?/g) ?? [];
    const hasUnmatchedNumber = claimNumbers.some((n) => !briefCorpus.includes(n));

    if (overlap >= 2 && !hasUnmatchedNumber) {
      return claim;
    }
    return {
      ...claim,
      kind: "fact",
      briefAttribution: undefined,
    };
  });
}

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

export function assessSingleClaim(
  claim: Claim,
  links: EvidenceLink[],
  passageMap: Map<string, Passage>,
  sourceMap: Map<string, Source>,
): ClaimAssessment {
  if (claim.kind === "creator_view") {
    return {
      claimId: claim.claimId,
      location: claim.location,
      text: claim.text,
      kind: "creator_view",
      evidenceLevel: "creator_view",
      evidenceLabel: formatEvidenceLevelLabel("creator_view", 0),
      supportingOriginCount: 0,
      supportingOriginIds: [],
      supportingPassageIds: [],
      supportingSourceIds: [],
      conflictingPassageIds: [],
      hasConflict: false,
      internalOnly: false,
      hasUnknownOrigin: false,
      briefAttribution: claim.briefAttribution ?? "CreatorBrief",
    };
  }

  const claimLinks = links.filter((l) => l.claimId === claim.claimId);
  const originKeys = new Set<string>();
  const supportingPassageIds = new Set<string>();
  const supportingSourceIds = new Set<string>();
  const conflictingPassageIds = new Set<string>();
  let hasUnknownOrigin = false;

  for (const link of claimLinks) {
    const passage = passageMap.get(link.passageId);
    if (!passage) continue;
    const source = sourceMap.get(passage.sourceId);
    if (!source) continue;

    if (link.verdict === "conflicts") {
      conflictingPassageIds.add(passage.passageId);
      continue;
    }

    // Only links strictly marked "supports" contribute to supporting source count.
    if (link.verdict !== "supports") {
      continue;
    }

    supportingPassageIds.add(passage.passageId);
    supportingSourceIds.add(source.sourceId);
    if (source.originId) {
      originKeys.add(source.originId);
      if (source.originConfirmed === false) {
        hasUnknownOrigin = true;
      }
    } else {
      hasUnknownOrigin = true;
      const pHash = passage.contentHash ?? sha256Short(normalizeForSimilarity(passage.text), 16);
      originKeys.add(`unknown:content:${pHash}`);
    }
  }

  const supportingOriginCount = originKeys.size;
  let evidenceLevel: EvidenceLevel;
  if (supportingOriginCount >= 2) {
    evidenceLevel = "two_plus_sources";
  } else if (supportingOriginCount === 1) {
    evidenceLevel = "one_source";
  } else {
    evidenceLevel = "no_source_found";
  }

  const supportingSources = [...supportingSourceIds]
    .map((id) => sourceMap.get(id))
    .filter((s): s is Source => Boolean(s));
  const internalOnly =
    supportingSources.length > 0 &&
    supportingSources.every((s) => s.visibility === "internal");

  return {
    claimId: claim.claimId,
    location: claim.location,
    text: claim.text,
    kind: "fact",
    evidenceLevel,
    evidenceLabel: formatEvidenceLevelLabel(evidenceLevel, supportingOriginCount),
    supportingOriginCount,
    supportingOriginIds: [...originKeys],
    supportingPassageIds: [...supportingPassageIds],
    supportingSourceIds: [...supportingSourceIds],
    conflictingPassageIds: [...conflictingPassageIds],
    hasConflict: conflictingPassageIds.size > 0,
    internalOnly,
    hasUnknownOrigin,
  };
}

export function assessAllClaims(
  claims: Claim[],
  links: EvidenceLink[],
  sources: Source[],
  passages: Passage[],
  brief?: Pick<CreatorBrief, "creatorAngle" | "creatorExperiences">,
): ClaimAssessment[] {
  const checkedClaims = reclassifyUngroundedCreatorViews(claims, brief);
  const passageMap = new Map(passages.map((p) => [p.passageId, p]));
  const sourceMap = new Map(sources.map((s) => [s.sourceId, s]));
  return checkedClaims.map((c) => assessSingleClaim(c, links, passageMap, sourceMap));
}
