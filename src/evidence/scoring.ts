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
  "tôi", "bạn", "chúng", "ta", "người", "cách", "điều", "thấy", "biết", "rằng", "nên",
  "cũng", "đã", "sẽ", "đang", "theo", "chỉ",
]);

const PERSONAL_VIEW_MARKER_REGEX =
  /\b(theo tôi|trải nghiệm của tôi|cá nhân tôi|quan điểm của tôi|góc nhìn của tôi|hồi nhỏ|lúc nhỏ|tôi từng|tôi luôn)\b/i;

export function reclassifyUngroundedCreatorViews(
  claims: Claim[],
  brief?: Pick<CreatorBrief, "creatorAngle" | "creatorExperiences">,
): Claim[] {
  if (!brief) return claims;
  const briefCorpus = [brief.creatorAngle ?? "", ...(brief.creatorExperiences ?? [])].join(" ");
  const briefTokens = new Set(
    tokenizeByWhitespace(briefCorpus).filter((t) => t.length >= 2 && !COMMON_VI_STOPWORDS.has(t)),
  );
  const briefNumbers = new Set(
    (briefCorpus.match(/\d+(?:[.,]\d+)?%?/g) ?? []).map((n) => n.toLowerCase()),
  );

  return claims.map((claim) => {
    if (claim.kind !== "creator_view") return claim;
    const uniqueClaimTokens = [
      ...new Set(
        tokenizeByWhitespace(claim.text).filter(
          (t) => t.length >= 2 && !COMMON_VI_STOPWORDS.has(t),
        ),
      ),
    ];
    let overlap = 0;
    for (const tok of uniqueClaimTokens) {
      if (briefTokens.has(tok)) overlap += 1;
    }
    const overlapRatio = uniqueClaimTokens.length > 0 ? overlap / uniqueClaimTokens.length : 0;
    const hasPersonalMarker = PERSONAL_VIEW_MARKER_REGEX.test(claim.text);

    // Reject numeric factual claims disguised as creator_view unless exact numeric token exists in brief
    const claimNumbers = claim.text.match(/\d+(?:[.,]\d+)?%?/g) ?? [];
    const hasUnmatchedNumber = claimNumbers.some((n) => !briefNumbers.has(n.toLowerCase()));

    const grounded =
      !hasUnmatchedNumber &&
      (overlap >= 3 ||
        (overlap >= 2 && overlapRatio >= 0.35) ||
        (hasPersonalMarker && overlap >= 1));

    if (grounded) {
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

function buildSourceFallbackOriginKeys(passages: Passage[]): Map<string, string> {
  const textsBySource = new Map<string, string[]>();
  const sorted = [...passages].sort((a, b) => a.passageId.localeCompare(b.passageId));
  for (const p of sorted) {
    const list = textsBySource.get(p.sourceId) ?? [];
    list.push(p.text);
    textsBySource.set(p.sourceId, list);
  }
  const result = new Map<string, string>();
  for (const [sourceId, texts] of textsBySource.entries()) {
    const norm = normalizeForSimilarity(texts.join(" "));
    result.set(
      sourceId,
      norm ? `unknown:content:${sha256Short(norm, 16)}` : `unknown:source:${sourceId}`,
    );
  }
  return result;
}

export function assessSingleClaim(
  claim: Claim,
  links: EvidenceLink[],
  passageMap: Map<string, Passage>,
  sourceMap: Map<string, Source>,
  sourceFallbackOriginKeys?: Map<string, string>,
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
      // Source-level key so multiple passages from the SAME sourceId always count as 1 origin,
      // while two different originId=null sources with identical full content also collapse to 1.
      const fallbackKey =
        sourceFallbackOriginKeys?.get(source.sourceId) ?? `unknown:source:${source.sourceId}`;
      originKeys.add(fallbackKey);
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
  const sourceFallbackOriginKeys = buildSourceFallbackOriginKeys(passages);
  return checkedClaims.map((c) =>
    assessSingleClaim(c, links, passageMap, sourceMap, sourceFallbackOriginKeys),
  );
}
