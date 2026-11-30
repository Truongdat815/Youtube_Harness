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

test("CreatorBriefSchema rejects empty topic or zero duration", () => {
  assert.equal(CreatorBriefSchema.safeParse({ topic: "", audience: "A", targetMinutes: 5 }).success, false);
  assert.equal(CreatorBriefSchema.safeParse({ topic: "Sky", audience: "A", targetMinutes: 0 }).success, false);
});

test("SourceSchema allows nullable originId and strict visibility values", () => {
  const src = SourceSchema.parse({
    sourceId: "SRC01",
    title: "Blog",
    originId: null,
    visibility: "public",
  });
  assert.equal(src.originId, null);
  assert.equal(
    SourceSchema.safeParse({ sourceId: "S", title: "T", originId: null, visibility: "secret" }).success,
    false,
  );
});

test("OutlineSchema enforces SXX sceneId pattern", () => {
  assert.equal(
    OutlineSchema.safeParse({
      version: 1,
      estimatedMinutes: 5,
      scenes: [{ sceneId: "BAD1", purpose: "p", keyPoints: ["k"], seconds: 30, passageIds: [] }],
    }).success,
    false,
  );
});

test("ClaimSchema validates allowed claim locations", () => {
  assert.equal(
    ClaimSchema.safeParse({ claimId: "C01", location: "title", text: "A", kind: "fact" }).success,
    true,
  );
  assert.equal(
    ClaimSchema.safeParse({ claimId: "C02", location: "description", text: "A", kind: "fact" }).success,
    true,
  );
  assert.equal(
    ClaimSchema.safeParse({ claimId: "C03", location: "scenes.S02.narration", text: "A", kind: "fact" }).success,
    true,
  );
  assert.equal(
    ClaimSchema.safeParse({ claimId: "C04", location: "scenes.S02.visualCue", text: "A", kind: "fact" }).success,
    false,
  );
});

test("ReviewDecisionSchema rejects empty or whitespace-only reason", () => {
  assert.equal(
    ReviewDecisionSchema.safeParse({ warningId: "W:1", action: "keep", reason: "   " }).success,
    false,
  );
  assert.equal(
    ReviewDecisionSchema.safeParse({ warningId: "W:1", action: "keep", reason: "Giữ cho series" }).success,
    true,
  );
});

test("DraftBundleSchema validates complete draft bundle", () => {
  const ok = DraftBundleSchema.safeParse({
    version: 1,
    outlineVersion: 1,
    title: "Tiêu đề",
    description: "Mô tả",
    scenes: [
      { sceneId: "S01", narration: "Lời thoại", visualCue: "Minh họa", seconds: 30, passageIds: ["P01"] },
    ],
  });
  assert.equal(ok.success, true);
});

test("isValidTransition allows expected workflow state paths", () => {
  assert.equal(isValidTransition("INITIALIZED", "AWAITING_BRIEF_ANGLE"), true);
  assert.equal(isValidTransition("AWAITING_OUTLINE_APPROVAL", "WRITING_DRAFT"), true);
  assert.equal(isValidTransition("DRAFT_READY_FOR_VERIFICATION", "VERIFYING"), true);
  assert.equal(isValidTransition("AWAITING_FINAL_APPROVAL", "FINAL_APPROVED"), true);
  assert.equal(isValidTransition("FINAL_APPROVED", "EXPORTED"), true);
});

test("assertValidTransition blocks illegal state skips", () => {
  assert.throws(() => assertValidTransition("INITIALIZED", "EXPORTED"));
  assert.throws(() => assertValidTransition("AWAITING_OUTLINE_APPROVAL", "EXPORTED"));
  assert.throws(() => assertValidTransition("NEEDS_REPAIR", "FINAL_APPROVED"));
  assert.throws(() => assertValidTransition("NEEDS_REPAIR", "EXPORTED"));
});

test("ALLOWED_TRANSITIONS from NEEDS_REPAIR never allows direct approval or export", () => {
  const targets = ALLOWED_TRANSITIONS.NEEDS_REPAIR;
  assert.equal(targets.includes("FINAL_APPROVED"), false);
  assert.equal(targets.includes("EXPORTED"), false);
  assert.equal(targets.includes("WRITING_DRAFT"), true);
  assert.equal(targets.includes("VERIFYING"), true);
});
