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

  const effectiveMinTokens = Math.max(1, minTokens);
  if (draftTokens.length < effectiveMinTokens || prevTokens.length < effectiveMinTokens) {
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

  const effectiveShingleSize = Math.max(
    1,
    Math.min(shingleSize, draftTokens.length, prevTokens.length),
  );
  const draftShingles = buildShingles(draftTokens, effectiveShingleSize);
  const prevShingles = buildShingles(prevTokens, effectiveShingleSize);
  const score = Number(computeJaccardSimilarity(draftShingles, prevShingles).toFixed(4));

  return {
    matched: score >= threshold,
    score,
    matchType: "jaccard",
    tokenCount: draftTokens.length,
  };
}

export interface SimilarityCheckResult {
  flags: SimilarityFlag[];
  note?: string;
}

export function checkDraftAgainstPreviousScripts(
  draft: DraftBundle,
  previousScripts: LoadedPreviousScript[],
  config: SimilarityConfig = {},
): SimilarityCheckResult {
  if (previousScripts.length === 0) {
    return {
      flags: [],
      note: "Chưa có dữ liệu đối chiếu",
    };
  }

  const flags: SimilarityFlag[] = [];
  let flagCounter = 1;

  for (const scene of draft.scenes) {
    const draftParagraphs = splitParagraphs(scene.narration);
    for (let dpIdx = 0; dpIdx < draftParagraphs.length; dpIdx += 1) {
      const draftPara = draftParagraphs[dpIdx];
      for (const prevScript of previousScripts) {
        for (const prevPara of prevScript.paragraphs) {
          const result = compareParagraphPair(draftPara, prevPara, config);
          if (result.matched) {
            flags.push({
              flagId: `SIM${String(flagCounter).padStart(2, "0")}-${scene.sceneId}-${prevScript.fileName}`,
              sceneId: scene.sceneId,
              previousFile: prevScript.fileName,
              draftExcerpt: draftPara,
              previousExcerpt: prevPara,
              score: result.score,
              matchType: result.matchType,
              tokenCount: result.tokenCount,
            });
            flagCounter += 1;
          }
        }
      }
    }
  }

  return { flags };
}
