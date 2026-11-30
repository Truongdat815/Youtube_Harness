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
