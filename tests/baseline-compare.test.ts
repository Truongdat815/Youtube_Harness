import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildBaselineComparison,
  renderBaselineComparisonMarkdown,
  summarizeReviewReport,
} from "../src/benchmark-compare.ts";
import { executeCli } from "../src/cli/commands.ts";

test("buildBaselineComparison calculates reductions in unverified claims and similarity flags", () => {
  const direct = summarizeReviewReport("Direct", {
    reportVersion: 1,
    draftVersion: 1,
    searchStatus: "complete",
    claims: [],
    evidenceLinks: [],
    assessments: [
      {
        claimId: "C01",
        location: "title",
        text: "92%",
        kind: "fact",
        evidenceLevel: "no_source_found",
        evidenceLabel: "Chưa tìm thấy",
        supportingOriginCount: 0,
        supportingOriginIds: [],
        supportingPassageIds: [],
        supportingSourceIds: [],
        conflictingPassageIds: [],
        hasConflict: false,
        internalOnly: false,
        hasUnknownOrigin: false,
      },
    ],
    similarityFlags: [
      {
        flagId: "SIM01",
        sceneId: "S02",
        previousFile: "old.md",
        draftExcerpt: "a",
        previousExcerpt: "a",
        score: 1,
        matchType: "exact",
        tokenCount: 15,
      },
    ],
    warnings: [],
    errors: [],
    repairCount: 0,
    createdAt: new Date().toISOString(),
  });
  const revised = { ...direct, label: "Harness", unverifiedClaims: 0, similarityFlagCount: 0, supportedClaims: 1 };
  const cmp = buildBaselineComparison({
    topic: "Bầu trời xanh",
    modelName: "deepseek-chat",
    directBaseline: direct,
    harnessRevised: revised,
  });
  assert.equal(cmp.delta.unverifiedClaimsReduced, 1);
  assert.equal(cmp.delta.similarityFlagsReduced, 1);
  assert.ok(renderBaselineComparisonMarkdown(cmp).includes("So sánh Viết trực tiếp"));
});

test("CLI compare-baseline generates Markdown and JSON comparison artifacts in mock mode", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-out-"));
  const out: string[] = [];
  const code = await executeCli(
    ["compare-baseline", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--out", outDir],
    { stdout: (t) => out.push(t), stderr: () => {} },
  );
  assert.equal(code, 0);
  assert.equal(fs.existsSync(path.join(outDir, "comparison-mock.md")), true);
  assert.equal(fs.existsSync(path.join(outDir, "comparison-mock.json")), true);
});
