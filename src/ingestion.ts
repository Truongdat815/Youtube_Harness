import fs from "node:fs";
import path from "node:path";
import {
  SourcesInputFileSchema,
  type CreatorBrief,
  type Passage,
  type Source,
  type SourcesInputFile,
} from "./contracts.ts";
import { SIMILARITY_DEFAULTS } from "./constants.ts";
import { assertPathWithinBaseDir, readJsonFile, readTextFile } from "./utils/fs.ts";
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
  return assertPathWithinBaseDir(filePath, baseDir);
}

export function isSupportedTextExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".txt" || ext === ".md";
}

export function validateBriefInputFiles(brief: CreatorBrief, baseDir = process.cwd()): void {
  for (const rawPath of brief.referenceFiles ?? []) {
    const resolved = resolveInputFilePath(rawPath, baseDir);
    if (!isSupportedTextExtension(resolved)) {
      throw new Error(`Tài liệu tham khảo phải có định dạng .txt hoặc .md: ${rawPath}`);
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Không tìm thấy tài liệu tham khảo: ${rawPath}`);
    }
  }
  for (const rawPath of brief.previousScripts ?? []) {
    const resolved = resolveInputFilePath(rawPath, baseDir);
    if (!isSupportedTextExtension(resolved)) {
      throw new Error(`Kịch bản cũ phải có định dạng .txt hoặc .md: ${rawPath}`);
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Không tìm thấy kịch bản cũ: ${rawPath}`);
    }
  }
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
      originConfirmed: true,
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

export function validateSourcesBundle(sources: Source[], passages: Passage[]): void {
  const seenSourceIds = new Set<string>();
  for (const s of sources) {
    if (seenSourceIds.has(s.sourceId)) {
      throw new Error(`Danh sách nguồn không hợp lệ: trùng sourceId "${s.sourceId}".`);
    }
    seenSourceIds.add(s.sourceId);
  }

  const seenPassageIds = new Set<string>();
  for (const p of passages) {
    if (seenPassageIds.has(p.passageId)) {
      throw new Error(`Danh sách đoạn nguồn không hợp lệ: trùng passageId "${p.passageId}".`);
    }
    seenPassageIds.add(p.passageId);
    if (!seenSourceIds.has(p.sourceId)) {
      throw new Error(
        `Đoạn nguồn "${p.passageId}" tham chiếu sourceId "${p.sourceId}" không tồn tại trong danh sách sources.`,
      );
    }
  }
}

export function computeSourcesFingerprint(sources: Source[], passages: Passage[]): string {
  const canonicalSources = [...sources]
    .map((s) => ({
      sourceId: s.sourceId,
      url: s.normalizedUrl ?? s.url ?? "",
      originId: s.originId ?? null,
      visibility: s.visibility,
    }))
    .sort((a, b) => a.sourceId.localeCompare(b.sourceId));

  const canonicalPassages = [...passages]
    .map((p) => ({
      passageId: p.passageId,
      sourceId: p.sourceId,
      hash: p.contentHash ?? sha256Short(normalizeForSimilarity(p.text), 16),
    }))
    .sort((a, b) => a.passageId.localeCompare(b.passageId));

  return sha256Short(JSON.stringify({ sources: canonicalSources, passages: canonicalPassages }), 16);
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
        originConfirmed: true,
      };
    }

    const combinedText = passageTextBySource.get(src.sourceId) ?? "";
    const normText = normalizeForSimilarity(combinedText);
    const contentHash = normText ? sha256Short(normText, 16) : "";

    let resolvedOrigin: string | null = src.originId;
    const isUnconfirmed = src.originConfirmed === false || src.originId === null;

    // 1. Canonical URL match always unifies onto the first seen origin
    if (normalizedUrl && urlToOrigin.has(normalizedUrl)) {
      resolvedOrigin = urlToOrigin.get(normalizedUrl) ?? resolvedOrigin;
    }

    // 2. Identical normalized content ALWAYS unifies across different URLs (even if each URL had a derived originId)
    if (contentHash && contentHashToOrigin.has(contentHash)) {
      resolvedOrigin = contentHashToOrigin.get(contentHash) ?? resolvedOrigin;
    } else if (normText) {
      // 3. Near-identical repost detection via 5-token Jaccard >= 0.85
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

    if (resolvedOrigin === undefined) {
      resolvedOrigin = deriveOriginIdFromUrl(normalizedUrl);
    }

    // Register fingerprint key even when originId is null (using content hash cluster) so duplicate null-origin copies merge!
    const clusterKey =
      resolvedOrigin ?? (contentHash ? `unknown:content:${contentHash}` : `unknown:${src.sourceId}`);

    if (normalizedUrl && !urlToOrigin.has(normalizedUrl) && resolvedOrigin) {
      urlToOrigin.set(normalizedUrl, resolvedOrigin);
    }
    if (contentHash && !contentHashToOrigin.has(contentHash)) {
      contentHashToOrigin.set(contentHash, resolvedOrigin ?? clusterKey);
    }
    if (normText && resolvedOrigin) {
      const tokens = tokenizeByWhitespace(normText);
      seenPublicFingerprints.push({
        originId: resolvedOrigin,
        shingles: buildShingles(tokens, SIMILARITY_DEFAULTS.shingleSize),
        norm: normText,
      });
    }

    // If a duplicate matched a synthetic unknown cluster, keep originId as null only when unclustered;
    // when two unconfirmed/null sources share identical content, keep originConfirmed=false so creator still reviews provenance.
    const finalOriginId =
      resolvedOrigin && resolvedOrigin.startsWith("unknown:content:") ? null : resolvedOrigin;

    return {
      ...src,
      normalizedUrl,
      originId: finalOriginId,
      originConfirmed: isUnconfirmed ? false : (src.originConfirmed ?? true),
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
  validateSourcesBundle(parsed.sources, parsed.passages);
  return deduplicateSourcesAndOrigins(parsed.sources, parsed.passages);
}
