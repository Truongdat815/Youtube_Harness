import test from "node:test";
import assert from "node:assert/strict";
import { readJsonFile } from "../src/utils/fs.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  scoreVerifierOutput,
} from "../src/verifier-eval.ts";

const DATASET = VerifierBenchmarkDatasetSchema.parse(
  readJsonFile("fixtures/verifier-benchmark/dataset.json"),
);

test("scoreVerifierOutput reports 0 missed claims and 0 false-positive supports on perfect output", () => {
  const report = scoreVerifierOutput(
    DATASET,
    {
      claims: [
        { claimId: "P1", location: "title", text: "Tỷ lệ hoàn thành tăng 30% trong nhóm A", kind: "fact" },
        {
          claimId: "P2",
          location: "scenes.S02.narration",
          text: "Các phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.",
          kind: "fact",
        },
      ],
      evidenceLinks: [
        { claimId: "P1", passageId: "BP01", verdict: "supports" },
        { claimId: "P1", passageId: "BP02", verdict: "conflicts" },
        { claimId: "P1", passageId: "BP03", verdict: "partial" },
        { claimId: "P1", passageId: "BP04", verdict: "unrelated" },
        { claimId: "P2", passageId: "BP05", verdict: "supports" },
        { claimId: "P2", passageId: "BP06", verdict: "supports" },
      ],
    },
    { modelName: "deepseek-chat", providerName: "deepseek" },
  );
  assert.equal(report.missedClaimsCount, 0);
  assert.equal(report.falsePositiveSupportsCount, 0);
  assert.equal(report.totalNonSupportPairs, 3);
  assert.equal(report.errorCases.length, 0);
});

test("scoreVerifierOutput counts missed title-only claim", () => {
  const report = scoreVerifierOutput(
    DATASET,
    {
      claims: [
        {
          claimId: "P2",
          location: "scenes.S02.narration",
          text: "Các phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.",
          kind: "fact",
        },
      ],
      evidenceLinks: [
        { claimId: "P2", passageId: "BP05", verdict: "supports" },
        { claimId: "P2", passageId: "BP06", verdict: "supports" },
      ],
    },
    { modelName: "deepseek-chat", providerName: "deepseek" },
  );
  assert.equal(report.missedClaimsCount, 1);
  assert.equal(report.missedClaimsRate, 0.5);
  assert.ok(report.errorCases.some((e) => e.type === "missed_claim" && e.location === "title"));
});

test("scoreVerifierOutput flags partial/conflicts/unrelated mislabeled as supports", () => {
  const report = scoreVerifierOutput(
    DATASET,
    {
      claims: [
        { claimId: "P1", location: "title", text: "Tỷ lệ hoàn thành tăng 30% trong nhóm A", kind: "fact" },
        {
          claimId: "P2",
          location: "scenes.S02.narration",
          text: "Các phân tử không khí tán xạ ánh sáng bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.",
          kind: "fact",
        },
      ],
      evidenceLinks: [
        { claimId: "P1", passageId: "BP01", verdict: "supports" },
        { claimId: "P1", passageId: "BP02", verdict: "supports" }, // false positive (conflicts)
        { claimId: "P1", passageId: "BP03", verdict: "supports" }, // false positive (partial)
        { claimId: "P1", passageId: "BP04", verdict: "unrelated" },
        { claimId: "P2", passageId: "BP05", verdict: "supports" },
        { claimId: "P2", passageId: "BP06", verdict: "supports" },
      ],
    },
    { modelName: "deepseek-chat", providerName: "deepseek" },
  );
  assert.equal(report.falsePositiveSupportsCount, 2);
  assert.equal(report.totalNonSupportPairs, 3);
  const md = renderVerifierEvalMarkdown(report);
  assert.ok(md.includes("false_positive_supports"));
  assert.ok(md.includes("deepseek-chat"));
});
