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
import { normalizeUrl } from "./utils/url.ts";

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
      let end = Math.min(para.length, start + maxCharsPerPassage);
      if (end < para.length) {
        // Prefer breaking on sentence boundary or whitespace instead of slicing mid-word/mid-number
        const slice = para.slice(start, end);
        const lastSentence = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
        const lastSpace = slice.lastIndexOf(" ");
        if (lastSentence > maxCharsPerPassage * 0.5) {
          end = start + lastSentence + 1;
        } else if (lastSpace > maxCharsPerPassage * 0.4) {
          end = start + lastSpace;
        }
      }
      const chunk = para.slice(start, end).trim();
      if (chunk.length > 0) chunks.push(chunk);
      start = end;
      while (start < para.length && /\s/.test(para[start])) start += 1;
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
    const relPath = path.relative(path.resolve(baseDir), resolved).replace(/\\/g, "/") || fileName;
    const sourceId = formatSourceId(i + 1, "INT");
    sources.push({
      sourceId,
      title: `Tài liệu nội bộ: ${fileName}`,
      authorOrOrg: "Creator (internal)",
      originId: `internal:${relPath}`,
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

function splitScriptSegments(content: string): string[] {
  const paragraphs = splitParagraphs(content);
  if (paragraphs.length > 1) return paragraphs;
  // Fallback for single-newline separated scripts so copying a single line cannot evade similarity check
  const lines = content
    .normalize("NFC")
    .split(/\r?\n+/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0);
  return lines.length > 1 ? lines : paragraphs;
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
      paragraphs: splitScriptSegments(content),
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
      originConfirmed: s.originConfirmed ?? null,
      visibility: s.visibility,
    }))
    .sort((a, b) => a.sourceId.localeCompare(b.sourceId));

  const canonicalPassages = [...passages]
    .map((p) => ({
      passageId: p.passageId,
      sourceId: p.sourceId,
      // Always derive from p.text rather than trusting a potentially stale pre-existing contentHash
      hash: sha256Short(normalizeForSimilarity(p.text), 16),
    }))
    .sort((a, b) => a.passageId.localeCompare(b.passageId));

  return sha256Short(JSON.stringify({ sources: canonicalSources, passages: canonicalPassages }), 16);
}

export function deduplicateSourcesAndOrigins(
  sources: Source[],
  passages: Passage[],
): { sources: Source[]; passages: Passage[] } {
  const passageTextBySource = new Map<string, string>();

  // Always recompute contentHash from p.text so edits never carry stale hashes
  const enrichedPassages = passages.map((p) => ({
    ...p,
    contentHash: sha256Short(normalizeForSimilarity(p.text), 16),
  }));

  for (const p of enrichedPassages) {
    const prev = passageTextBySource.get(p.sourceId) ?? "";
    passageTextBySource.set(p.sourceId, prev ? `${prev} ${p.text}` : p.text);
  }

  // Two-pass clustering so originId:null near-reposts & same-URL copies unify reliably,
  // and a known originId is never wiped to null when preceded by an originId:null copy.
  interface PublicCluster {
    id: number;
    knownOriginId: string | null;
    memberIndices: number[];
    urls: Set<string>;
    contentHashes: Set<string>;
    fingerprints: Array<{ norm: string; shingles: Set<string> }>;
  }

  const clusters: PublicCluster[] = [];
  const sourceClusterIndex = new Map<number, number>();
  const normalizedUrlByIndex = new Map<number, string | undefined>();
  const contentHashByIndex = new Map<number, string>();

  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i];
    const normalizedUrl = src.url ? normalizeUrl(src.url) : src.normalizedUrl;
    normalizedUrlByIndex.set(i, normalizedUrl);
    if (src.visibility === "internal") continue;

    const combinedText = passageTextBySource.get(src.sourceId) ?? "";
    const normText = normalizeForSimilarity(combinedText);
    const contentHash = normText ? sha256Short(normText, 16) : "";
    contentHashByIndex.set(i, contentHash);
    const tokens = normText ? tokenizeByWhitespace(normText) : [];
    const shingles = buildShingles(tokens, SIMILARITY_DEFAULTS.shingleSize);

    let matchedCluster: PublicCluster | undefined;
    for (const cluster of clusters) {
      if (normalizedUrl && cluster.urls.has(normalizedUrl)) {
        matchedCluster = cluster;
        break;
      }
      if (contentHash && cluster.contentHashes.has(contentHash)) {
        matchedCluster = cluster;
        break;
      }
      if (src.originId && cluster.knownOriginId && src.originId === cluster.knownOriginId) {
        matchedCluster = cluster;
        break;
      }
      if (normText) {
        let nearDup = false;
        for (const fp of cluster.fingerprints) {
          if (fp.norm === normText) {
            nearDup = true;
            break;
          }
          if (shingles.size > 0 && fp.shingles.size > 0) {
            const score = computeJaccardSimilarity(shingles, fp.shingles);
            if (score >= SIMILARITY_DEFAULTS.repostDuplicateThreshold) {
              nearDup = true;
              break;
            }
          }
        }
        if (nearDup) {
          matchedCluster = cluster;
          break;
        }
      }
    }

    if (!matchedCluster) {
      matchedCluster = {
        id: clusters.length,
        knownOriginId: src.originId ?? null,
        memberIndices: [],
        urls: new Set(),
        contentHashes: new Set(),
        fingerprints: [],
      };
      clusters.push(matchedCluster);
    } else if (!matchedCluster.knownOriginId && src.originId) {
      matchedCluster.knownOriginId = src.originId;
    }

    matchedCluster.memberIndices.push(i);
    if (normalizedUrl) matchedCluster.urls.add(normalizedUrl);
    if (contentHash) matchedCluster.contentHashes.add(contentHash);
    if (normText) matchedCluster.fingerprints.push({ norm: normText, shingles });
    sourceClusterIndex.set(i, matchedCluster.id);
  }

  const enrichedSources = sources.map((src, idx) => {
    const normalizedUrl = normalizedUrlByIndex.get(idx);
    if (src.visibility === "internal") {
      return {
        ...src,
        normalizedUrl,
        originId: src.originId ?? `internal:${src.sourceId}`,
        originConfirmed: true,
      };
    }

    const cluster = clusters[sourceClusterIndex.get(idx)!];
    const isUnconfirmed = src.originConfirmed === false || src.originId === null;
    let finalOriginId: string | null = cluster.knownOriginId;
    if (!finalOriginId && cluster.memberIndices.length > 1) {
      const seed =
        [...cluster.contentHashes][0] ??
        [...cluster.urls][0] ??
        sources[cluster.memberIndices[0]].sourceId;
      finalOriginId = `unknown:cluster:${sha256Short(seed, 12)}`;
    }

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
