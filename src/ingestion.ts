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

export function ingestReferenceFiles(
  referenceFiles: string[],
  baseDir = process.cwd(),
): { sources: Source[]; passages: Passage[] } {
  const sources: Source[] = [];
  const passages: Passage[] = [];
  let passageCounter = 1;

  for (let i = 0; i < referenceFiles.length; i += 1) {
    const rawPath = referenceFiles[i];
    const resolved = resolveInputFilePath(rawPath, baseDir);
    if (!isSupportedTextExtension(resolved)) {
      throw new Error(`Tài liệu tham khảo phải có định dạng .txt hoặc .md: ${rawPath}`);
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Không tìm thấy tài liệu tham khảo: ${rawPath}`);
    }
    const content = readTextFile(resolved);
    const fileName = path.basename(resolved);
    const sourceId = formatSourceId(i + 1, "INT");
    sources.push({
      sourceId,
      title: `Tài liệu nội bộ: ${fileName}`,
      authorOrOrg: "Creator (internal)",
      originId: `internal:${fileName}`,
      visibility: "internal",
      retrievedAt: new Date().toISOString(),
    });
    const chunks = chunkReferenceText(content);
    for (const chunk of chunks) {
      passages.push({
        passageId: formatPassageId(passageCounter, "IP"),
        sourceId,
        text: chunk,
        contentHash: sha256Short(normalizeForSimilarity(chunk), 16),
      });
      passageCounter += 1;
    }
  }

  return { sources, passages };
}

export function loadPreviousScripts(
  previousScriptPaths: string[],
  baseDir = process.cwd(),
): LoadedPreviousScript[] {
  const loaded: LoadedPreviousScript[] = [];
  for (const rawPath of previousScriptPaths) {
    const resolved = resolveInputFilePath(rawPath, baseDir);
    if (!isSupportedTextExtension(resolved)) {
      throw new Error(`Kịch bản cũ phải có định dạng .txt hoặc .md: ${rawPath}`);
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Không tìm thấy kịch bản cũ: ${rawPath}`);
    }
    const content = readTextFile(resolved);
    loaded.push({
      fileName: path.basename(resolved),
      filePath: resolved,
      content,
      paragraphs: splitParagraphs(content),
    });
  }
  return loaded;
}
