import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import type { RunSnapshot } from "../src/contracts.ts";
import { renderEvidenceMarkdown } from "../src/export/evidence-md.ts";
import { renderYoutubeMetadataMarkdown } from "../src/export/metadata-md.ts";
import { buildRunReportJson } from "../src/export/run-report-json.ts";
import { renderScriptMarkdown } from "../src/export/script-md.ts";

function makeApprovedSnapshot(): RunSnapshot {
  const now = "2026-11-30T10:00:00.000Z";
  return {
    runId: "run-export-test",
    mode: "mock",
    status: "FINAL_APPROVED",
    createdAt: now,
    updatedAt: now,
    brief: {
      topic: "Vì sao bầu trời có màu xanh?",
      audience: "Học sinh",
      targetMinutes: 5,
      creatorAngle: "Trực quan dễ hiểu",
      creatorExperiences: [],
      referenceFiles: [],
      previousScripts: [],
      constraints: [],
      researchQuestions: [],
      keywords: [],
    },
    sources: [
      {
        sourceId: "SRC01",
        title: "NASA Science",
        url: "https://science.nasa.gov/ems/03_behaviors/",
        authorOrOrg: "NASA",
        originId: "origin:nasa",
        visibility: "public",
      },
      {
        sourceId: "SRC02",
        title: "NASA Mirror",
        url: "https://mirror.example.org/nasa",
        authorOrOrg: "Mirror",
        originId: "origin:nasa",
        visibility: "public",
      },
      {
        sourceId: "INT01",
        title: "Tài liệu nội bộ: secret-notes.md",
        authorOrOrg: "Creator (internal)",
        originId: "internal:secret-notes.md",
        visibility: "internal",
      },
    ],
    passages: [
      { passageId: "P01", sourceId: "SRC01", text: "Ánh sáng xanh tán xạ mạnh hơn." },
      { passageId: "P02", sourceId: "SRC02", text: "Bản đăng lại NASA." },
      { passageId: "IP01", sourceId: "INT01", text: "Ghi chú riêng nội bộ." },
    ],
    searchStatus: "complete",
    searchLogs: [],
    outline: {
      version: 1,
      estimatedMinutes: 5,
      scenes: [
        { sceneId: "S01", purpose: "Mở đầu", keyPoints: ["A"], seconds: 45, passageIds: ["P01"] },
        { sceneId: "S02", purpose: "Giải thích", keyPoints: ["B"], seconds: 75, passageIds: ["P01"] },
      ],
    },
    outlineHistory: [],
    outlineApproval: { outlineVersion: 1, approvedBy: "creator", approvedAt: now },
    draft: {
      version: 2,
      outlineVersion: 1,
      title: "Vì sao bầu trời có màu xanh? | Giải thích khoa học",
      description: "Mô tả ngắn gọn về tán xạ Rayleigh.",
      scenes: [
        { sceneId: "S01", narration: "Mở đầu cảnh 1.", visualCue: "Bright sky", seconds: 45, passageIds: ["P01"] },
        { sceneId: "S02", narration: "Ánh sáng xanh tán xạ mạnh hơn.", visualCue: "Diagram", seconds: 75, passageIds: ["P01"] },
      ],
    },
    draftHistory: [],
    report: {
      reportVersion: 3,
      draftVersion: 2,
      searchStatus: "complete",
      claims: [
        { claimId: "C01", location: "scenes.S02.narration", text: "Ánh sáng xanh | tán xạ mạnh hơn", kind: "fact" },
      ],
      evidenceLinks: [
        { claimId: "C01", passageId: "P01", verdict: "supports" },
        { claimId: "C01", passageId: "P02", verdict: "supports" },
      ],
      assessments: [
        {
          claimId: "C01",
          location: "scenes.S02.narration",
          text: "Ánh sáng xanh | tán xạ mạnh hơn",
          kind: "fact",
          evidenceLevel: "one_source",
          evidenceLabel: "1 nguồn hỗ trợ",
          supportingOriginCount: 1,
          supportingOriginIds: ["origin:nasa"],
          supportingPassageIds: ["P01", "P02"],
          supportingSourceIds: ["SRC01", "SRC02"],
          conflictingPassageIds: [],
          hasConflict: false,
          internalOnly: false,
          hasUnknownOrigin: false,
        },
      ],
      similarityFlags: [],
      similarityNote: "Chưa có dữ liệu đối chiếu",
      warnings: [],
      errors: [],
      repairCount: 0,
      createdAt: now,
    },
    reportHistory: [],
    finalApproval: {
      draftVersion: 2,
      reportVersion: 3,
      approvedBy: "creator",
      approvedAt: now,
      decisions: [],
    },
    generatedVisuals: [
      {
        sceneId: "S01",
        prompt: "Bright sky",
        provider: "gemini",
        model: "gemini-2.5-flash-image",
        filePath: path.resolve("output/images/S01.png"),
        mimeType: "image/png",
        createdAt: now,
      },
    ],
    budget: {
      cycleId: 1,
      maxModelCalls: 12,
      usedModelCalls: 3,
      totalModelCalls: 3,
      writerCalls: 1,
      verifierCalls: 1,
      outlineCalls: 1,
      briefCalls: 0,
    },
    events: [],
    pendingRepairCount: 0,
  };
}

test("renderScriptMarkdown formats cumulative scene timestamps and embeds generated visual", () => {
  const md = renderScriptMarkdown(makeApprovedSnapshot(), path.resolve("output"));
  assert.ok(md.includes("## Cảnh S01 (00:00 · 45s)"));
  assert.ok(md.includes("## Cảnh S02 (00:45 · 75s)"));
  assert.ok(md.includes("![Hình minh họa cảnh S01](images/S01.png)"));
});

test("renderEvidenceMarkdown escapes Markdown table pipes and lists internal passages", () => {
  const md = renderEvidenceMarkdown(makeApprovedSnapshot());
  assert.ok(md.includes("Ánh sáng xanh \\| tán xạ mạnh hơn"));
  assert.ok(md.includes("secret-notes.md"));
  assert.ok(md.includes("Chưa có dữ liệu đối chiếu"));
});

test("renderYoutubeMetadataMarkdown deduplicates public originId and hides internal sources", () => {
  const md = renderYoutubeMetadataMarkdown(makeApprovedSnapshot());
  assert.ok(md.includes("NASA Science"));
  assert.equal(md.includes("NASA Mirror"), false);
  assert.equal(md.includes("secret-notes.md"), false);
  assert.ok(md.includes("00:00 Cảnh S01"));
  assert.ok(md.includes("00:45 Cảnh S02"));
});

test("buildRunReportJson captures version pair, approvals, budget, and exported file list", () => {
  const payload = buildRunReportJson(makeApprovedSnapshot(), [
    "script.md",
    "evidence.md",
    "youtube-metadata.md",
    "run-report.json",
  ]);
  assert.equal(payload.versions.draftVersion, 2);
  assert.equal(payload.versions.reportVersion, 3);
  assert.equal(payload.exportedFiles.length, 4);
  assert.equal(payload.generatedVisuals.length, 1);
});
