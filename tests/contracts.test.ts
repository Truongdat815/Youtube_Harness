import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_TRANSITIONS,
  ClaimSchema,
  CreatorBriefSchema,
  DraftBundleSchema,
  OutlineSchema,
  ReviewDecisionSchema,
  SourceSchema,
  assertValidTransition,
  isValidTransition,
} from "../src/contracts.ts";

test("CreatorBriefSchema parses valid brief and populates default optional arrays", () => {
  const parsed = CreatorBriefSchema.parse({
    topic: "Vì sao bầu trời có màu xanh?",
    audience: "Học sinh",
    targetMinutes: 5,
    creatorAngle: "Giải thích bằng hình ảnh",
  });
  assert.deepEqual(parsed.referenceFiles, []);
  assert.deepEqual(parsed.previousScripts, []);
});
