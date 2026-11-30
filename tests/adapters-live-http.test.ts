import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DeepSeekModelAdapter } from "../src/adapters/model.ts";
import { GeminiImageAdapter, MockImageAdapter } from "../src/adapters/gemini-image.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";
import { extractJsonFromModelText } from "../src/prompts/guard.ts";

const TEST_BRIEF = CreatorBriefSchema.parse({
  topic: "Vì sao bầu trời có màu xanh?",
  audience: "Học sinh",
  targetMinutes: 5,
  creatorAngle: "Giải thích trực quan",
});

test("extractJsonFromModelText extracts raw JSON and fenced JSON blocks", () => {
  assert.deepEqual(extractJsonFromModelText('{"ok": true}'), { ok: true });
  assert.deepEqual(extractJsonFromModelText('Here is JSON:\n```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepEqual(extractJsonFromModelText('prefix {"b": 2} suffix'), { b: 2 });
  assert.throws(() => extractJsonFromModelText("no json here"));
});
