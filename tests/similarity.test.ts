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

test("compareParagraphPair returns matched=false for distinct topics", () => {
  const a = "Mặt trời chiếu sáng xuống đại dương và làm bốc hơi nước tạo thành mây trắng lơ lửng trên cao trong ngày hè.";
  const b = "Lập trình TypeScript với Zod giúp kiểm tra kiểu dữ liệu đầu vào chặt chẽ và tránh lỗi runtime trong hệ thống CLI.";
  const res = compareParagraphPair(a, b);
  assert.equal(res.matched, false);
  assert.equal(res.score, 0);
});

test("checkDraftAgainstPreviousScripts reports note when no previous scripts exist", () => {
  const draft: DraftBundle = {
    version: 1,
    outlineVersion: 1,
    title: "T",
    description: "D",
    scenes: [{ sceneId: "S01", narration: "Lời thoại thử nghiệm.", visualCue: "V", seconds: 30, passageIds: [] }],
  };
  const res = checkDraftAgainstPreviousScripts(draft, []);
  assert.equal(res.flags.length, 0);
  assert.equal(res.note, "Chưa có dữ liệu đối chiếu");
});

test("checkDraftAgainstPreviousScripts catches demo duplicate scene against old-light-scattering.md", () => {
  const prev = loadPreviousScripts([
    "fixtures/previous-scripts/old-light-scattering.md",
    "fixtures/previous-scripts/old-weather-myths.txt",
  ]);
  const draft: DraftBundle = {
    version: 1,
    outlineVersion: 1,
    title: "T",
    description: "D",
    scenes: [
      {
        sceneId: "S02",
        narration:
          "Khi ánh sáng mặt trời đi vào bầu khí quyển Trái Đất, nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ khiến ánh sáng xanh bị tán xạ mạnh ra khắp mọi hướng xung quanh chúng ta.",
        visualCue: "V",
        seconds: 60,
        passageIds: [],
      },
    ],
  };
  const res = checkDraftAgainstPreviousScripts(draft, prev);
  assert.equal(res.flags.length, 1);
  assert.equal(res.flags[0].sceneId, "S02");
  assert.equal(res.flags[0].previousFile, "old-light-scattering.md");
});
