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
