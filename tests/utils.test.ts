import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildShingles,
  collapseWhitespace,
  computeJaccardSimilarity,
  containsNormalizedQuote,
  foldTypographicQuotes,
  normalizeForSimilarity,
  normalizeUnicodeNfc,
  sha256Short,
  splitParagraphs,
  tokenizeByWhitespace,
} from "../src/utils/text.ts";
import { deriveOriginIdFromUrl, extractDomain, normalizeUrl } from "../src/utils/url.ts";
import { readJsonFile, writeJsonAtomic } from "../src/utils/fs.ts";
import {
  formatClaimId,
  formatPassageId,
  formatSceneId,
  formatSourceId,
  generateRunId,
  makeWarningId,
} from "../src/utils/ids.ts";

test("normalizeUnicodeNfc unifies NFD and NFC Vietnamese strings", () => {
  const nfc = "bầu trời xanh".normalize("NFC");
  const nfd = "bầu trời xanh".normalize("NFD");
  assert.notEqual(nfc, nfd);
  assert.equal(normalizeUnicodeNfc(nfd), nfc);
});

test("foldTypographicQuotes normalizes smart quotes and dashes", () => {
  assert.equal(foldTypographicQuotes("“NASA” — ‘Rayleigh’"), '"NASA" - \'Rayleigh\'');
});

test("containsNormalizedQuote matches Vietnamese quote across NFD and quote differences", () => {
  const haystack = 'Theo NASA, “Ánh sáng bước sóng ngắn bị tán xạ mạnh hơn”.';
  const needle = "anh sang buoc song ngan".normalize("NFD");
  assert.equal(containsNormalizedQuote(haystack, "ánh sáng bước sóng ngắn bị tán xạ mạnh hơn".normalize("NFD")), true);
  assert.equal(containsNormalizedQuote(haystack, needle), false);
});

test("normalizeForSimilarity strips punctuation and lowercases Vietnamese", () => {
  assert.equal(collapseWhitespace("  a\n\t  b  "), "a b");
  assert.equal(normalizeForSimilarity("Xin chào, Trái Đất! (100%)"), "xin chào trái đất 100");
});

test("buildShingles produces expected 5-token shingles", () => {
  const tokens = tokenizeByWhitespace("một hai ba bốn năm sáu");
  const shingles = buildShingles(tokens, 5);
  assert.equal(shingles.size, 2);
  assert.equal(shingles.has("một hai ba bốn năm"), true);
  assert.equal(shingles.has("hai ba bốn năm sáu"), true);
});

test("computeJaccardSimilarity returns 1 for identical sets and 0 for disjoint sets", () => {
  const a = new Set(["x", "y"]);
  const b = new Set(["x", "y"]);
  const c = new Set(["z"]);
  assert.equal(computeJaccardSimilarity(a, b), 1);
  assert.equal(computeJaccardSimilarity(a, c), 0);
  assert.equal(computeJaccardSimilarity(new Set(["a", "b"]), new Set(["b", "c"])), 1 / 3);
});

test("splitParagraphs splits blank-line separated paragraphs", () => {
  const paras = splitParagraphs("Đoạn một\ncùng đoạn.\n\nĐoạn hai.\n\n\nĐoạn ba.");
  assert.equal(paras.length, 3);
  assert.equal(paras[0], "Đoạn một cùng đoạn.");
});

test("sha256Short is deterministic with requested length", () => {
  assert.equal(sha256Short("hello", 12), sha256Short("hello", 12));
  assert.equal(sha256Short("hello", 12).length, 12);
});

test("normalizeUrl canonicalizes tracking query params, www, trailing slash, and fragment", () => {
  const u1 = normalizeUrl("https://www.Science.NASA.gov/ems/03_behaviors/?utm_source=x&a=1#top");
  const u2 = normalizeUrl("https://science.nasa.gov/ems/03_behaviors?a=1");
  assert.equal(u1, u2);
});

test("extractDomain and deriveOriginIdFromUrl handle valid and invalid URLs", () => {
  assert.equal(extractDomain("https://www.gml.noaa.gov/about/redsky.html"), "gml.noaa.gov");
  assert.equal(extractDomain("not-a-url"), null);
  assert.ok(deriveOriginIdFromUrl("https://gml.noaa.gov/about/redsky.html")?.startsWith("origin:gml.noaa.gov:"));
  assert.equal(deriveOriginIdFromUrl("invalid"), null);
});

test("writeJsonAtomic writes JSON cleanly with zero leftover .tmp files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-fs-"));
  const target = path.join(dir, "snapshot.json");
  writeJsonAtomic(target, { ok: true, count: 42 });
  assert.deepEqual(readJsonFile(target), { ok: true, count: 42 });
  const files = fs.readdirSync(dir);
  assert.deepEqual(files, ["snapshot.json"]);
});

test("ID formatters and generateRunId produce expected conventions", () => {
  assert.equal(formatSceneId(2), "S02");
  assert.equal(formatSourceId(1), "SRC01");
  assert.equal(formatPassageId(3), "P03");
  assert.equal(formatClaimId(9), "C09");
  assert.equal(makeWarningId("unverified_claim", "C01"), "W:unverified_claim:C01");
  assert.match(generateRunId(), /^run-\d{14}-[a-f0-9]{6}$/);
});
