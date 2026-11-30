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
