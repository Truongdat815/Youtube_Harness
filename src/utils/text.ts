import crypto from "node:crypto";

export function normalizeUnicodeNfc(input: string): string {
  return input.normalize("NFC");
}

export function foldTypographicQuotes(input: string): string {
  return input
    .replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u2013\u2014]/g, "-");
}

export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

export function normalizeForQuoteCheck(input: string): string {
  const nfc = normalizeUnicodeNfc(input);
  const folded = foldTypographicQuotes(nfc).toLowerCase();
  return collapseWhitespace(folded);
}

export function normalizeForSimilarity(input: string): string {
  const nfc = normalizeUnicodeNfc(input).toLowerCase();
  const withoutPunct = nfc.replace(/[^\p{L}\p{N}\s]/gu, " ");
  return collapseWhitespace(withoutPunct);
}

export function tokenizeByWhitespace(input: string): string[] {
  const normalized = normalizeForSimilarity(input);
  if (!normalized) return [];
  return normalized.split(" ").filter(Boolean);
}

export function buildShingles(tokens: string[], shingleSize = 5): Set<string> {
  const shingles = new Set<string>();
  if (tokens.length < shingleSize || shingleSize <= 0) {
    return shingles;
  }
  for (let i = 0; i <= tokens.length - shingleSize; i += 1) {
    shingles.add(tokens.slice(i, i + shingleSize).join(" "));
  }
  return shingles;
}

export function computeJaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function splitParagraphs(input: string): string[] {
  return normalizeUnicodeNfc(input)
    .split(/\r?\n\s*\r?\n+/)
    .map((p) => collapseWhitespace(p))
    .filter((p) => p.length > 0);
}

export function sha256Short(input: string, length = 12): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex").slice(0, length);
}

export function containsNormalizedQuote(haystack: string, needle: string): boolean {
  const normHaystack = normalizeForQuoteCheck(haystack);
  const normNeedle = normalizeForQuoteCheck(needle);
  if (!normNeedle) return false;
  if (normHaystack.includes(normNeedle)) return true;
  // Secondary check ignoring trailing/internal punctuation variance
  const alphaHaystack = normalizeForSimilarity(haystack);
  const alphaNeedle = normalizeForSimilarity(needle);
  return alphaNeedle.length > 0 && alphaHaystack.includes(alphaNeedle);
}
