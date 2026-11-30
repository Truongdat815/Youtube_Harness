import test from "node:test";
import assert from "node:assert/strict";
import {
  assessAllClaims,
  buildAllEditorialWarnings,
  formatHumanLocation,
  resolveDraftLocationText,
  validateDraftSchemaAndRefs,
  validateEditorialDecisions,
  validateVerifierSchemaAndRefs,
} from "../src/evidence.ts";
import type { DraftBundle, Outline, Passage, Source } from "../src/contracts.ts";

const OUTLINE: Outline = {
  version: 1,
  estimatedMinutes: 5,
  scenes: [
    { sceneId: "S01", purpose: "Mở đầu", keyPoints: ["A"], seconds: 30, passageIds: ["P01"] },
    { sceneId: "S02", purpose: "Giải thích", keyPoints: ["B"], seconds: 60, passageIds: ["P01", "P02"] },
  ],
};

const DRAFT: DraftBundle = {
  version: 1,
  outlineVersion: 1,
  title: "Vì sao bầu trời xanh? 92% người nhầm lẫn",
  description: "Giải thích tán xạ Rayleigh",
  scenes: [
    { sceneId: "S01", narration: "Hồi nhỏ tôi hay ngắm bầu trời.", visualCue: "Sky", seconds: 30, passageIds: ["P01"] },
    {
      sceneId: "S02",
      narration: "Phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn.",
      visualCue: "Rayleigh",
      seconds: 60,
      passageIds: ["P01", "P02"],
    },
  ],
};

const SOURCES: Source[] = [
  { sourceId: "SRC01", title: "NASA", url: "https://science.nasa.gov", originId: "origin:nasa", visibility: "public" },
  { sourceId: "SRC02", title: "NOAA", url: "https://gml.noaa.gov", originId: "origin:noaa", visibility: "public" },
  { sourceId: "SRC03", title: "NASA Repost", url: "https://mirror.example.org", originId: "origin:nasa", visibility: "public" },
  { sourceId: "SRC04", title: "Unknown Blog", url: "https://blog.example.org", originId: null, visibility: "public" },
  { sourceId: "INT01", title: "Note nội bộ", originId: "internal:note.md", visibility: "internal" },
];

const PASSAGES: Passage[] = [
  { passageId: "P01", sourceId: "SRC01", text: "Tán xạ bước sóng ngắn mạnh hơn." },
  { passageId: "P02", sourceId: "SRC02", text: "Tán xạ Rayleigh ưu tiên bước sóng ngắn." },
  { passageId: "P03", sourceId: "SRC03", text: "Bản đăng lại NASA." },
  { passageId: "P04", sourceId: "SRC04", text: "Chụp ảnh bầu trời đẹp lúc sáng." },
  { passageId: "IP01", sourceId: "INT01", text: "Ghi chú riêng của creator." },
];

test("resolveDraftLocationText resolves title, description, and scene narrations", () => {
  assert.equal(resolveDraftLocationText(DRAFT, "title").text, DRAFT.title);
  assert.equal(resolveDraftLocationText(DRAFT, "description").text, DRAFT.description);
  assert.equal(resolveDraftLocationText(DRAFT, "scenes.S02.narration").found, true);
  assert.equal(resolveDraftLocationText(DRAFT, "scenes.S99.narration").found, false);
  assert.equal(formatHumanLocation("title"), "Tiêu đề (title)");
  assert.equal(formatHumanLocation("scenes.S02.narration"), "Cảnh S02");
});

test("validateDraftSchemaAndRefs reports UNKNOWN_PASSAGE_ID and UNKNOWN_SCENE_ID", () => {
  const broken = {
    ...DRAFT,
    scenes: [{ ...DRAFT.scenes[0], passageIds: ["E09"] }],
  };
  const res = validateDraftSchemaAndRefs(broken, OUTLINE, PASSAGES, SOURCES);
  assert.ok(res.errors.some((e) => e.code === "UNKNOWN_PASSAGE_ID" && e.location === "scenes.S01.passageIds"));
  assert.ok(res.errors.some((e) => e.code === "UNKNOWN_SCENE_ID" && e.location === "scenes.S02"));
});

test("validateVerifierSchemaAndRefs catches fabricated quote not in declared location", () => {
  const res = validateVerifierSchemaAndRefs(
    {
      claims: [{ claimId: "C01", location: "title", text: "Câu này không hề có trong tiêu đề", kind: "fact" }],
      evidenceLinks: [],
    },
    DRAFT,
    SOURCES,
    PASSAGES,
  );
  assert.ok(res.errors.some((e) => e.code === "QUOTE_NOT_FOUND_AT_LOCATION"));
});

test("validateVerifierSchemaAndRefs catches UNKNOWN_CLAIM_ID and UNKNOWN_PASSAGE_ID", () => {
  const res = validateVerifierSchemaAndRefs(
    {
      claims: [{ claimId: "C01", location: "title", text: "92% người nhầm lẫn", kind: "fact" }],
      evidenceLinks: [
        { claimId: "C99", passageId: "P01", verdict: "supports" },
        { claimId: "C01", passageId: "P99", verdict: "supports" },
      ],
    },
    DRAFT,
    SOURCES,
    PASSAGES,
  );
  assert.ok(res.errors.some((e) => e.code === "UNKNOWN_CLAIM_ID"));
  assert.ok(res.errors.some((e) => e.code === "UNKNOWN_PASSAGE_ID"));
});

test("assessAllClaims counts two links with same originId as 1 source", () => {
  const assessments = assessAllClaims(
    [{ claimId: "C01", location: "scenes.S02.narration", text: "Phân tử không khí tán xạ", kind: "fact" }],
    [
      { claimId: "C01", passageId: "P01", verdict: "supports" },
      { claimId: "C01", passageId: "P03", verdict: "supports" },
    ],
    SOURCES,
    PASSAGES,
  );
  assert.equal(assessments[0].supportingOriginCount, 1);
  assert.equal(assessments[0].evidenceLevel, "one_source");
});

test("assessAllClaims ignores partial, unrelated, and conflicts when counting supporting sources", () => {
  const assessments = assessAllClaims(
    [{ claimId: "C01", location: "scenes.S02.narration", text: "Phân tử không khí tán xạ", kind: "fact" }],
    [
      { claimId: "C01", passageId: "P01", verdict: "partial" },
      { claimId: "C01", passageId: "P02", verdict: "conflicts" },
      { claimId: "C01", passageId: "P04", verdict: "unrelated" },
    ],
    SOURCES,
    PASSAGES,
  );
  assert.equal(assessments[0].supportingOriginCount, 0);
  assert.equal(assessments[0].evidenceLevel, "no_source_found");
  assert.equal(assessments[0].hasConflict, true);
});

test("assessAllClaims classifies 2 distinct origins as two_plus_sources", () => {
  const assessments = assessAllClaims(
    [{ claimId: "C01", location: "scenes.S02.narration", text: "Phân tử không khí tán xạ", kind: "fact" }],
    [
      { claimId: "C01", passageId: "P01", verdict: "supports" },
      { claimId: "C01", passageId: "P02", verdict: "supports" },
      { claimId: "C01", passageId: "P03", verdict: "supports" },
    ],
    SOURCES,
    PASSAGES,
  );
  assert.equal(assessments[0].supportingOriginCount, 2);
  assert.equal(assessments[0].evidenceLevel, "two_plus_sources");
});

test("assessAllClaims flags internalOnly and unknownOrigin warnings", () => {
  const assessments = assessAllClaims(
    [
      { claimId: "C01", location: "scenes.S01.narration", text: "A", kind: "fact" },
      { claimId: "C02", location: "scenes.S02.narration", text: "B", kind: "fact" },
    ],
    [
      { claimId: "C01", passageId: "IP01", verdict: "supports" },
      { claimId: "C02", passageId: "P04", verdict: "supports" },
    ],
    SOURCES,
    PASSAGES,
  );
  assert.equal(assessments[0].internalOnly, true);
  assert.equal(assessments[1].hasUnknownOrigin, true);

  const warnings = buildAllEditorialWarnings({
    assessments,
    sources: SOURCES,
    searchStatus: "incomplete",
    similarityFlags: [],
  });
  assert.ok(warnings.some((w) => w.category === "internal_only_evidence"));
  assert.ok(warnings.some((w) => w.category === "unknown_source_origin"));
  assert.ok(warnings.some((w) => w.category === "search_incomplete"));
});

test("creator_view claims carry briefAttribution and do not trigger unverified_claim warning", () => {
  const assessments = assessAllClaims(
    [
      {
        claimId: "C01",
        location: "scenes.S01.narration",
        text: "Hồi nhỏ tôi hay ngắm bầu trời.",
        kind: "creator_view",
        briefAttribution: "CreatorBrief",
      },
    ],
    [],
    SOURCES,
    PASSAGES,
  );
  assert.equal(assessments[0].evidenceLevel, "creator_view");
  const warnings = buildAllEditorialWarnings({
    assessments,
    sources: SOURCES,
    searchStatus: "complete",
    similarityFlags: [],
  });
  assert.equal(warnings.length, 0);
});

test("validateEditorialDecisions validates coverage of all required warnings", () => {
  const report = {
    warnings: [
      {
        warningId: "W:unverified_claim:C01",
        category: "unverified_claim" as const,
        location: "title",
        message: "Thiếu nguồn",
        requiresDecision: true,
      },
    ],
  };
  assert.equal(validateEditorialDecisions(report, []).valid, false);
  assert.equal(
    validateEditorialDecisions(report, [
      { warningId: "W:unverified_claim:C01", action: "keep", reason: "Giữ theo ý creator" },
    ]).valid,
    true,
  );
  assert.equal(
    validateEditorialDecisions(report, [
      { warningId: "W:unknown:99", action: "keep", reason: "Sai ID" },
    ]).valid,
    false,
  );
});
