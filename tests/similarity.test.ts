import test from "node:test";
import assert from "node:assert/strict";
import { checkDraftAgainstPreviousScripts, compareParagraphPair } from "../src/similarity.ts";
import { loadPreviousScripts } from "../src/ingestion.ts";
import type { DraftBundle } from "../src/contracts.ts";

test("compareParagraphPair detects exact match across punctuation and casing", () => {
  const p1 = "Khi ánh sáng mặt trời đi vào bầu khí quyển Trái Đất, nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ.";
  const p2 = "khi ánh sáng mặt trời đi vào bầu khí quyển trái đất nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ!";
  const res = compareParagraphPair(p1, p2);
  assert.equal(res.matched, true);
  assert.equal(res.matchType, "exact");
  assert.equal(res.score, 1);
});

test("compareParagraphPair detects 5-token Jaccard overlap above 0.60", () => {
  const p1 = "Khi ánh sáng mặt trời đi vào bầu khí quyển Trái Đất nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ khiến ánh sáng xanh bị tán xạ mạnh ra khắp mọi hướng";
  const p2 = "Khi ánh sáng mặt trời đi vào bầu khí quyển Trái Đất nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ khiến ánh sáng xanh lam bị tán xạ mạnh ra xung quanh";
  const res = compareParagraphPair(p1, p2);
  assert.equal(res.matched, true);
  assert.equal(res.matchType, "jaccard");
  assert.ok(res.score >= 0.6);
});

test("compareParagraphPair skips paragraphs shorter than 12 tokens", () => {
  const short = "Chào mừng các bạn quay lại kênh";
  const res = compareParagraphPair(short, short);
  assert.equal(res.matched, false);
});
