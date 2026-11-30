import type { DraftBundle, SimilarityFlag } from "./contracts.ts";
import { SIMILARITY_DEFAULTS } from "./constants.ts";
import type { LoadedPreviousScript } from "./ingestion.ts";
import {
  buildShingles,
  computeJaccardSimilarity,
  normalizeForSimilarity,
  splitParagraphs,
  tokenizeByWhitespace,
} from "./utils/text.ts";

export interface SimilarityConfig {
  shingleSize?: number;
  minTokens?: number;
  jaccardThreshold?: number;
}

export interface ParagraphMatchResult {
  matched: boolean;
  score: number;
  matchType: "exact" | "jaccard";
  tokenCount: number;
}
