import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunStore } from "../src/run-store.ts";

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-store-"));
  return new RunStore(dir);
}

const SAMPLE_BRIEF = {
  topic: "Vì sao bầu trời có màu xanh?",
  audience: "Học sinh",
  targetMinutes: 5,
  creatorAngle: "Giải thích bằng ví dụ trực quan",
  creatorExperiences: [],
  referenceFiles: [],
  previousScripts: [],
  constraints: [],
  researchQuestions: [],
  keywords: [],
};

test("createRun persists valid INITIALIZED snapshot", () => {
  const store = makeTempStore();
  const snap = store.createRun({ brief: SAMPLE_BRIEF, mode: "mock", runId: "run-001" });
  assert.equal(snap.status, "INITIALIZED");
  assert.equal(store.exists("run-001"), true);
  assert.equal(store.load("run-001").runId, "run-001");
});

test("load throws descriptive Vietnamese error for missing runId", () => {
  const store = makeTempStore();
  assert.throws(() => store.load("missing-id"), /Không tìm thấy phiên/);
});

test("listRunIds returns sorted persisted run IDs", () => {
  const store = makeTempStore();
  store.createRun({ brief: SAMPLE_BRIEF, mode: "mock", runId: "run-b" });
  store.createRun({ brief: SAMPLE_BRIEF, mode: "mock", runId: "run-a" });
  assert.deepEqual(store.listRunIds(), ["run-a", "run-b"]);
});

test("recordModelCallBeforeSend persists call counters before model execution", () => {
  const store = makeTempStore();
  const snap = store.createRun({ brief: SAMPLE_BRIEF, mode: "mock", runId: "run-budget", maxModelCalls: 3 });
  assert.equal(store.recordModelCallBeforeSend(snap, "outline"), true);
  assert.equal(store.recordModelCallBeforeSend(snap, "writer"), true);
  assert.equal(store.recordModelCallBeforeSend(snap, "verifier"), true);
  const reloaded = store.load("run-budget");
  assert.equal(reloaded.budget.usedModelCalls, 3);
  assert.equal(reloaded.budget.writerCalls, 1);
  assert.equal(reloaded.budget.verifierCalls, 1);
  assert.equal(reloaded.budget.outlineCalls, 1);
});

test("recordModelCallBeforeSend refuses calls once maxModelCalls is reached", () => {
  const store = makeTempStore();
  const snap = store.createRun({ brief: SAMPLE_BRIEF, mode: "mock", runId: "run-cap", maxModelCalls: 1 });
  assert.equal(store.recordModelCallBeforeSend(snap, "writer"), true);
  assert.equal(store.recordModelCallBeforeSend(snap, "verifier"), false);
  assert.equal(store.load("run-cap").budget.usedModelCalls, 1);
});

test("startNewBudgetCycle increments cycleId and preserves totalModelCalls", () => {
  const store = makeTempStore();
  const snap = store.createRun({ brief: SAMPLE_BRIEF, mode: "mock", runId: "run-cyc", maxModelCalls: 2 });
  store.recordModelCallBeforeSend(snap, "writer");
  store.recordModelCallBeforeSend(snap, "verifier");
  store.startNewBudgetCycle(snap, "Creator revise");
  const reloaded = store.load("run-cyc");
  assert.equal(reloaded.budget.cycleId, 2);
  assert.equal(reloaded.budget.usedModelCalls, 0);
  assert.equal(reloaded.budget.totalModelCalls, 2);
});
