import fs from "node:fs";
import path from "node:path";
import {
  SourcesInputFileSchema,
  type Passage,
  type Source,
  type SourcesInputFile,
} from "./contracts.ts";
import { SIMILARITY_DEFAULTS } from "./constants.ts";
import { readJsonFile, readTextFile } from "./utils/fs.ts";
import { formatPassageId, formatSourceId } from "./utils/ids.ts";
import {
  buildShingles,
  computeJaccardSimilarity,
  normalizeForSimilarity,
  sha256Short,
  splitParagraphs,
  tokenizeByWhitespace,
} from "./utils/text.ts";
import { deriveOriginIdFromUrl, normalizeUrl } from "./utils/url.ts";

export interface LoadedPreviousScript {
  fileName: string;
  filePath: string;
  content: string;
  paragraphs: string[];
}

export function resolveInputFilePath(filePath: string, baseDir = process.cwd()): string {
  return path.isAbsolute(filePath) ? filePath : path.resolve(baseDir, filePath);
}

export function isSupportedTextExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".txt" || ext === ".md";
}

export function chunkReferenceText(content: string, maxCharsPerPassage = 900): string[] {
  const paragraphs = splitParagraphs(content);
  const chunks: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= maxCharsPerPassage) {
      chunks.push(para);
      continue;
    }
    let start = 0;
    while (start < para.length) {
      chunks.push(para.slice(start, start + maxCharsPerPassage).trim());
      start += maxCharsPerPassage;
    }
  }
  return chunks.filter((c) => c.length > 0);
}
