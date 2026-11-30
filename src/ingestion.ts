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

export function deduplicateSourcesAndOrigins(
  sources: Source[],
  passages: Passage[],
): { sources: Source[]; passages: Passage[] } {
  const urlToOrigin = new Map<string, string>();
  const contentHashToOrigin = new Map<string, string>();
  const passageTextBySource = new Map<string, string>();

  const enrichedPassages = passages.map((p) => ({
    ...p,
    contentHash: p.contentHash ?? sha256Short(normalizeForSimilarity(p.text), 16),
  }));

  for (const p of enrichedPassages) {
    const prev = passageTextBySource.get(p.sourceId) ?? "";
    passageTextBySource.set(p.sourceId, prev ? `${prev} ${p.text}` : p.text);
  }

  const seenPublicFingerprints: Array<{ originId: string; shingles: Set<string>; norm: string }> = [];

  const enrichedSources = sources.map((src) => {
    const normalizedUrl = src.url ? normalizeUrl(src.url) : src.normalizedUrl;
    if (src.visibility === "internal") {
      return {
        ...src,
        normalizedUrl,
        originId: src.originId ?? `internal:${src.sourceId}`,
      };
    }

    // Preserve explicit originId from curated fixtures or upstream metadata
    let resolvedOrigin: string | null = src.originId;

    if (normalizedUrl && urlToOrigin.has(normalizedUrl)) {
      resolvedOrigin = urlToOrigin.get(normalizedUrl) ?? resolvedOrigin;
    }

    const combinedText = passageTextBySource.get(src.sourceId) ?? "";
    const normText = normalizeForSimilarity(combinedText);
    const contentHash = normText ? sha256Short(normText, 16) : "";

    if (!resolvedOrigin && contentHash && contentHashToOrigin.has(contentHash)) {
      resolvedOrigin = contentHashToOrigin.get(contentHash) ?? null;
    }

    // Detect near-identical reposts across different URLs in live mode
    if (!resolvedOrigin && normText) {
      const tokens = tokenizeByWhitespace(normText);
      const shingles = buildShingles(tokens, SIMILARITY_DEFAULTS.shingleSize);
      for (const existing of seenPublicFingerprints) {
        if (existing.norm === normText) {
          resolvedOrigin = existing.originId;
          break;
        }
        if (shingles.size > 0 && existing.shingles.size > 0) {
          const score = computeJaccardSimilarity(shingles, existing.shingles);
          if (score >= SIMILARITY_DEFAULTS.repostDuplicateThreshold) {
            resolvedOrigin = existing.originId;
            break;
          }
        }
      }
    }

    // If still unset and URL exists, keep explicit null if source explicitly lacked provenance,
    // otherwise derive canonical URL origin only when author/org or URL is trustworthy.
    if (resolvedOrigin === undefined) {
      resolvedOrigin = deriveOriginIdFromUrl(normalizedUrl);
    }

    if (resolvedOrigin) {
      if (normalizedUrl && !urlToOrigin.has(normalizedUrl)) {
        urlToOrigin.set(normalizedUrl, resolvedOrigin);
      }
      if (contentHash && !contentHashToOrigin.has(contentHash)) {
        contentHashToOrigin.set(contentHash, resolvedOrigin);
      }
      if (normText) {
        const tokens = tokenizeByWhitespace(normText);
        seenPublicFingerprints.push({
          originId: resolvedOrigin,
          shingles: buildShingles(tokens, SIMILARITY_DEFAULTS.shingleSize),
          norm: normText,
        });
      }
    }

    return {
      ...src,
      normalizedUrl,
      originId: resolvedOrigin,
    };
  });

  return { sources: enrichedSources, passages: enrichedPassages };
}

export function loadSourcesInputFile(filePath: string, baseDir = process.cwd()): SourcesInputFile {
  const resolved = resolveInputFilePath(filePath, baseDir);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Không tìm thấy file nguồn: ${filePath}`);
  }
  const raw = readJsonFile(resolved);
  const parsed = SourcesInputFileSchema.parse(raw);
  return deduplicateSourcesAndOrigins(parsed.sources, parsed.passages);
}
