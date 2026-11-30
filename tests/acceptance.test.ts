import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockImageAdapter } from "../src/adapters/gemini-image.ts";
import { MockModelAdapter, type MockModelOptions } from "../src/adapters/model.ts";
import { MockSearchAdapter, type MockSearchOptions } from "../src/adapters/search.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";
import { loadSourcesInputFile } from "../src/ingestion.ts";
import { RunStore } from "../src/run-store.ts";
import { readJsonFile } from "../src/utils/fs.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

function createTestHarness(options: {
  modelOptions?: MockModelOptions;
  searchOptions?: MockSearchOptions;
  maxModelCallsPerCycle?: number;
  maxTechnicalRepairRounds?: number;
  onCheckpoint?: (stage: string, snapshot: unknown) => void;
} = {}) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-out-"));
  const store = new RunStore(runsDir);
  const model = new MockModelAdapter(options.modelOptions);
  const search = new MockSearchAdapter(options.searchOptions);
  const workflow = new ScriptHarnessWorkflow({
    store,
    model,
    search,
    imageAdapter: new MockImageAdapter(),
    baseDir: process.cwd(),
    maxModelCallsPerCycle: options.maxModelCallsPerCycle,
    maxTechnicalRepairRounds: options.maxTechnicalRepairRounds,
    onCheckpoint: options.onCheckpoint,
  });
  return { runsDir, outDir, store, model, search, workflow };
}

function loadFixtureBrief(filePath = "fixtures/brief.json") {
  return CreatorBriefSchema.parse(readJsonFile(filePath));
}

test("Acceptance 01: Thiếu góc nhìn creator -> hỏi thêm và chưa gọi Writer", async () => {
  const { workflow, model } = createTestHarness();
  const brief = loadFixtureBrief("fixtures/brief-missing-angle.json");
  const snap = await workflow.start({ brief, mode: "mock" });
  assert.equal(snap.status, "AWAITING_BRIEF_ANGLE");
  assert.ok((snap.briefCheck?.questions.length ?? 0) >= 2);
  assert.equal(model.getCallCount("writer"), 0);
});

test("Acceptance 02: Creator chưa duyệt dàn ý -> phiên dừng ở AWAITING_OUTLINE_APPROVAL", async () => {
  const { workflow, model } = createTestHarness();
  const snap = await workflow.start({ brief: loadFixtureBrief(), mode: "mock" });
  assert.equal(snap.status, "AWAITING_OUTLINE_APPROVAL");
  assert.equal(snap.outline?.version, 1);
  assert.equal(snap.draft, undefined);
  assert.equal(model.getCallCount("writer"), 0);
});
