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

export function compareParagraphPair(
  draftParagraph: string,
  previousParagraph: string,
  config: SimilarityConfig = {},
): ParagraphMatchResult {
  const shingleSize = config.shingleSize ?? SIMILARITY_DEFAULTS.shingleSize;
  const minTokens = config.minTokens ?? SIMILARITY_DEFAULTS.minTokens;
  const threshold = config.jaccardThreshold ?? SIMILARITY_DEFAULTS.jaccardThreshold;

  const normDraft = normalizeForSimilarity(draftParagraph);
  const normPrev = normalizeForSimilarity(previousParagraph);
  const draftTokens = tokenizeByWhitespace(normDraft);
  const prevTokens = tokenizeByWhitespace(normPrev);

  if (draftTokens.length < minTokens || prevTokens.length < minTokens) {
    return {
      matched: false,
      score: 0,
      matchType: "jaccard",
      tokenCount: draftTokens.length,
    };
  }

  if (normDraft === normPrev) {
    return {
      matched: true,
      score: 1,
      matchType: "exact",
      tokenCount: draftTokens.length,
    };
  }

  const draftShingles = buildShingles(draftTokens, shingleSize);
  const prevShingles = buildShingles(prevTokens, shingleSize);
  const score = computeJaccardSimilarity(draftShingles, prevShingles);

  return {
    matched: score >= threshold,
    score: Number(score.toFixed(4)),
    matchType: "jaccard",
    tokenCount: draftTokens.length,
  };
}
