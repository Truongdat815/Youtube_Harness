import {
  type CreatorBrief,
  type Passage,
  type SearchQueryLog,
  type SearchStatus,
  type Source,
} from "../contracts.ts";
import { WORKFLOW_LIMITS } from "../constants.ts";
import type { HarnessConfig } from "../config.ts";
import { deduplicateSourcesAndOrigins, ingestReferenceFiles } from "../ingestion.ts";
import { formatPassageId, formatSourceId } from "../utils/ids.ts";
import { normalizeForSimilarity, sha256Short } from "../utils/text.ts";
import { deriveOriginIdFromUrl, extractDomain, normalizeUrl } from "../utils/url.ts";

export interface SearchHit {
  title: string;
  url?: string;
  authorOrOrg?: string;
  originId?: string | null;
  passageText: string;
}

export interface SearchAdapter {
  search(query: string, options?: { maxResults?: number; timeoutMs?: number }): Promise<SearchHit[]>;
}

export function buildPublicSearchQueries(
  brief: CreatorBrief,
  maxQueries = WORKFLOW_LIMITS.maxSearchQueries,
): string[] {
  // Strictly built from public brief fields (topic, researchQuestions, keywords).
  // Never leaks internal referenceFiles content into external search queries.
  const queries: string[] = [];
  const pushUnique = (q: string) => {
    const clean = q.trim();
    if (!clean) return;
    if (!queries.some((existing) => existing.toLowerCase() === clean.toLowerCase())) {
      queries.push(clean);
    }
  };

  pushUnique(brief.topic);
  for (const rq of brief.researchQuestions ?? []) {
    pushUnique(rq);
  }
  if (brief.keywords && brief.keywords.length > 0) {
    pushUnique(`${brief.topic} ${brief.keywords.slice(0, 3).join(" ")}`);
  }
  if (queries.length < 2) {
    pushUnique(`${brief.topic} cơ chế khoa học NASA NOAA`);
  }
  return queries.slice(0, maxQueries);
}
