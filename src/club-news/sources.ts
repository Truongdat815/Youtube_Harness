import type { Passage, Source, SourcesInputFile } from "../contracts.ts";
import { deduplicateSourcesAndOrigins, validateSourcesBundle } from "../ingestion.ts";
import { formatPassageId, formatSourceId } from "../utils/ids.ts";
import { normalizeForSimilarity, sha256Short } from "../utils/text.ts";
import { deriveOriginIdFromUrl, normalizeHttpUrl } from "../utils/url.ts";
import { ClubPostsSelectionArraySchema, type ClubPost } from "./contracts.ts";

const MAX_PASSAGES_PER_POST = 2;
const MAX_PASSAGE_CHARS = 360;

const FACT_PRIORITY_PATTERNS: RegExp[] = [
  /hạn\s*(?:chót|đăng ký|nộp)?\s*:?/i,
  /\bđăng\s*ký\b/i,
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/,
  /\bngày\s+\d{1,2}(?:\s+tháng\s+\d{1,2})?/i,
  /\b\d{1,2}:\d{2}\b/,
  /\b(?:tổ chức|đơn vị|ban tổ chức|thời gian|địa điểm)\b/i,
];

function findCleanBreakEnd(text: string, start: number, maxChars: number): number {
  const hardEnd = Math.min(text.length, start + maxChars);
  if (hardEnd >= text.length) return text.length;
  const slice = text.slice(start, hardEnd);
  const lastNewline = slice.lastIndexOf("\n");
  if (lastNewline >= Math.floor(maxChars * 0.55)) {
    return start + lastNewline;
  }
  const lastSentence = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
  if (lastSentence >= Math.floor(maxChars * 0.5)) {
    return start + lastSentence + 1;
  }
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxChars * 0.45)) {
    return start + lastSpace;
  }
  return hardEnd;
}

function findCleanBreakStart(text: string, minStart: number, targetStart: number): number {
  const clamped = Math.max(minStart, targetStart);
  if (clamped <= minStart) return minStart;
  const searchWindow = text.slice(minStart, Math.min(text.length, clamped + 40));
  const newlineRel = searchWindow.indexOf("\n");
  if (newlineRel >= 0 && minStart + newlineRel >= clamped - 15) {
    return minStart + newlineRel + 1;
  }
  const spaceRel = searchWindow.indexOf(" ");
  if (spaceRel >= 0) {
    return minStart + spaceRel + 1;
  }
  return clamped;
}

function textMissingFactTokens(passage: string, post: ClubPost): string[] {
  const lower = passage.toLowerCase();
  const missing: string[] = [];
  if (post.registrationDeadline && !lower.includes(post.registrationDeadline.toLowerCase())) {
    missing.push(post.registrationDeadline);
  }
  if (post.eventDate && !lower.includes(post.eventDate.toLowerCase())) {
    missing.push(post.eventDate);
  }
  if (post.organizer && !lower.includes(post.organizer.toLowerCase())) {
    missing.push(post.organizer);
  }
  return missing;
}

/**
 * Extracts 1 to 2 contiguous verbatim substrings (each <= 360 chars) from a club post's text.
 * Any second excerpt targets remaining key facts (dates, deadlines, organizer) missing from the first.
 */
export function extractVerbatimClubPassages(post: ClubPost, maxChars = MAX_PASSAGE_CHARS): string[] {
  const raw = post.text.trim();
  if (!raw) return [];
  if (raw.length <= maxChars) return [raw];

  const firstEnd = findCleanBreakEnd(raw, 0, maxChars);
  const first = raw.slice(0, firstEnd).trimEnd();
  if (!first) return [raw.slice(0, maxChars)];

  let restOffset = firstEnd;
  while (restOffset < raw.length && /\s/.test(raw[restOffset])) {
    restOffset += 1;
  }
  if (restOffset >= raw.length) return [first];

  const remaining = raw.slice(restOffset);
  let targetIndex = -1;

  // Prefer matching explicit structured metadata missing from excerpt 1
  for (const token of textMissingFactTokens(first, post)) {
    const idx = remaining.toLowerCase().indexOf(token.toLowerCase());
    if (idx >= 0) {
      targetIndex = idx;
      break;
    }
  }

  // Otherwise locate the highest-priority date/deadline/organizer pattern in the remainder
  if (targetIndex < 0) {
    for (const pattern of FACT_PRIORITY_PATTERNS) {
      const m = pattern.exec(remaining);
      if (m && m.index >= 0) {
        targetIndex = m.index;
        break;
      }
    }
  }

  let secondStart = restOffset;
  if (targetIndex >= 0) {
    const absTarget = restOffset + targetIndex;
    const rawStart = Math.max(restOffset, absTarget - Math.floor(maxChars * 0.25));
    secondStart = findCleanBreakStart(raw, restOffset, rawStart);
    // Ensure the matched token still fits inside the <= maxChars window
    if (absTarget - secondStart > maxChars - 40) {
      secondStart = Math.max(restOffset, absTarget - 20);
    }
  }

  const secondEnd = findCleanBreakEnd(raw, secondStart, maxChars);
  const second = raw.slice(secondStart, secondEnd).trim();
  if (!second || second === first) return [first];

  return [first, second].slice(0, MAX_PASSAGES_PER_POST);
}

/**
 * Builds the canonical deduplication key for a club post using providerPostId or normalized permalink.
 */
export function getClubPostDedupKey(post: ClubPost): string {
  if (post.providerPostId) {
    return `provider:${post.clubId.toLowerCase()}:${post.providerPostId}`;
  }
  const normUrl = normalizeHttpUrl(post.url) ?? post.url.trim();
  return `url:${normUrl}`;
}

function hasUsableBody(post: ClubPost): boolean {
  return post.contentStatus !== "unavailable" && post.text.trim().length >= 10;
}

function mergeClubPostVersions(existing: ClubPost, incoming: ClubPost): ClubPost {
  const existingTime = Date.parse(existing.retrievedAt);
  const incomingTime = Date.parse(incoming.retrievedAt);
  const existingUsable = hasUsableBody(existing);
  const incomingUsable = hasUsableBody(incoming);

  // Never allow a transient failed/unavailable rescan to wipe previously extracted article_text
  let preferIncoming: boolean;
  if (existingUsable && !incomingUsable) {
    preferIncoming = false;
  } else if (!existingUsable && incomingUsable) {
    preferIncoming = true;
  } else {
    preferIncoming =
      (Number.isFinite(incomingTime) && Number.isFinite(existingTime) && incomingTime >= existingTime) ||
      (!existing.text && Boolean(incoming.text));
  }

  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  const needsReview = primary.needsReview ?? false;

  return {
    ...secondary,
    ...primary,
    clubName: primary.clubName ?? secondary.clubName,
    publishedAt: primary.publishedAt ?? secondary.publishedAt,
    eventDate: primary.eventDate ?? secondary.eventDate,
    eventEndDate: primary.eventEndDate ?? secondary.eventEndDate,
    registrationDeadline: primary.registrationDeadline ?? secondary.registrationDeadline,
    organizer: primary.organizer ?? secondary.organizer,
    providerPostId: primary.providerPostId ?? secondary.providerPostId,
    listingStatus: primary.listingStatus ?? secondary.listingStatus,
    dateStatus: primary.dateStatus ?? secondary.dateStatus,
    category: primary.category ?? secondary.category,
    relatedUrl: primary.relatedUrl ?? secondary.relatedUrl,
    originId: primary.originId !== undefined ? primary.originId : secondary.originId,
    originConfirmed:
      primary.originConfirmed !== undefined ? primary.originConfirmed : secondary.originConfirmed,
    needsReview: primary.needsReview,
    reviewReason: needsReview ? (primary.reviewReason ?? secondary.reviewReason) : undefined,
  };
}

/**
 * Deduplicates club posts by (clubId, providerPostId) or normalized permalink, keeping newer edits.
 */
export function deduplicateClubPosts(posts: ClubPost[]): ClubPost[] {
  const result: ClubPost[] = [];
  const byProviderKey = new Map<string, number>();
  const byUrlKey = new Map<string, number>();

  for (const post of posts) {
    const providerKey = post.providerPostId
      ? `${post.clubId.toLowerCase()}::${post.providerPostId}`
      : undefined;
    const normUrl = normalizeHttpUrl(post.url) ?? post.url.trim();

    let matchIdx: number | undefined;
    if (providerKey !== undefined && byProviderKey.has(providerKey)) {
      matchIdx = byProviderKey.get(providerKey);
    } else if (byUrlKey.has(normUrl)) {
      matchIdx = byUrlKey.get(normUrl);
    }

    if (matchIdx === undefined) {
      const nextIdx = result.length;
      result.push(post);
      if (providerKey !== undefined) byProviderKey.set(providerKey, nextIdx);
      byUrlKey.set(normUrl, nextIdx);
    } else {
      const merged = mergeClubPostVersions(result[matchIdx], post);
      result[matchIdx] = merged;
      if (merged.providerPostId) {
        byProviderKey.set(`${merged.clubId.toLowerCase()}::${merged.providerPostId}`, matchIdx);
      }
      const mergedNormUrl = normalizeHttpUrl(merged.url) ?? merged.url.trim();
      byUrlKey.set(mergedNormUrl, matchIdx);
    }
  }

  return result;
}

function isThirdPartyClubRepost(post: ClubPost): boolean {
  const org = post.organizer?.trim();
  if (!org) return false;
  const orgLower = org.toLowerCase();
  const clubNameLower = (post.clubName ?? "").trim().toLowerCase();
  const clubIdLower = post.clubId.trim().toLowerCase();
  if (clubNameLower && (orgLower.includes(clubNameLower) || clubNameLower.includes(orgLower))) {
    return false;
  }
  if (orgLower.includes(clubIdLower.replace(/-/g, " ")) || orgLower.includes(clubIdLower)) {
    return false;
  }
  return true;
}

/**
 * Converts 1 to 5 selected club posts into a deduplicated Harness SourcesInputFile.
 */
export function buildClubSourceBundle(posts: ClubPost[]): SourcesInputFile {
  const validated = ClubPostsSelectionArraySchema.parse(posts);
  const uniquePosts = deduplicateClubPosts(validated);
  if (uniquePosts.length < 1 || uniquePosts.length > 5) {
    throw new Error("Cần chọn từ 1 đến 5 bài tin CLB duy nhất có nội dung hợp lệ.");
  }

  const sources: Source[] = [];
  const passages: Passage[] = [];
  let passageCounter = 1;

  for (let i = 0; i < uniquePosts.length; i += 1) {
    const post = uniquePosts[i];
    const sourceId = formatSourceId(i + 1, "CLUB");
    const normUrl = normalizeHttpUrl(post.url) ?? post.url;
    const thirdParty = isThirdPartyClubRepost(post);
    const authorOrOrg =
      post.author?.trim() ||
      post.organizer?.trim() ||
      post.clubName?.trim() ||
      post.clubId;

    const resolvedOriginId =
      post.originId !== undefined
        ? post.originId
        : post.providerPostId
          ? `origin:club:${post.clubId}:${post.providerPostId}`
          : deriveOriginIdFromUrl(normUrl);

    const originConfirmed =
      post.originConfirmed !== undefined
        ? post.originConfirmed
        : post.sourceKind === "github_releases" || post.sourceKind === "github_trending"
          ? true
          : post.sourceKind === "tavily_discovery" || thirdParty
            ? false
            : resolvedOriginId !== null;

    sources.push({
      sourceId,
      title: post.title,
      url: normUrl,
      authorOrOrg,
      originId: resolvedOriginId,
      originConfirmed,
      visibility: "public",
      retrievedAt: post.retrievedAt,
      normalizedUrl: normUrl,
    });

    const excerpts = extractVerbatimClubPassages(post, MAX_PASSAGE_CHARS);
    for (const excerpt of excerpts) {
      passages.push({
        passageId: formatPassageId(passageCounter, "CP"),
        sourceId,
        text: excerpt,
        contentHash: sha256Short(normalizeForSimilarity(excerpt), 16),
      });
      passageCounter += 1;
    }
  }

  validateSourcesBundle(sources, passages);
  return deduplicateSourcesAndOrigins(sources, passages);
}
