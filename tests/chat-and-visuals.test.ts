import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockImageAdapter } from "../src/adapters/gemini-image.ts";
import { MockModelAdapter } from "../src/adapters/model.ts";
import { MockSearchAdapter } from "../src/adapters/search.ts";
import { DeepSeekBriefChatSession } from "../src/chat-brief.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";
import { RunStore } from "../src/run-store.ts";
import { readJsonFile } from "../src/utils/fs.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

test("DeepSeekBriefChatSession collects topic, audience, duration, and creatorAngle sequentially", async () => {
  const session = new DeepSeekBriefChatSession(new MockModelAdapter());
  const t1 = await session.sendUserMessage("Vì sao bầu trời có màu xanh?");
  assert.equal(t1.ready, false);
  assert.equal(t1.draftBrief.topic, "Vì sao bầu trời có màu xanh?");

  const t2 = await session.sendUserMessage("Học sinh và người mới học vật lý");
  assert.equal(t2.ready, false);

  const t3 = await session.sendUserMessage("Khoảng 6 phút");
  assert.equal(t3.ready, false);
  assert.equal(t3.draftBrief.targetMinutes, 6);

  const t4 = await session.sendUserMessage("Giải thích bằng hình ảnh trực quan từ trải nghiệm ngắm trời sau mưa");
  assert.equal(t4.ready, true);
  assert.ok(t4.finalBrief);
  assert.equal(t4.finalBrief.targetMinutes, 6);
});

test("DeepSeekBriefChatSession records full conversation history", async () => {
  const session = new DeepSeekBriefChatSession(new MockModelAdapter());
  await session.sendUserMessage("Bầu trời xanh");
  await session.sendUserMessage("Khán giả trẻ");
  const state = session.getState();
  assert.equal(state.history.length, 4);
  assert.equal(state.history[0].role, "user");
  assert.equal(state.history[1].role, "assistant");
});

test("workflow.generateImages produces one storyboard image per draft scene", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vis-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "vis-out-"));
  const workflow = new ScriptHarnessWorkflow({
    store: new RunStore(runsDir),
    model: new MockModelAdapter({ includeUnsupportedTitleStat: false, includeDuplicateParagraph: false }),
    search: new MockSearchAdapter(),
    imageAdapter: new MockImageAdapter(),
    baseDir: process.cwd(),
  });
  const brief = CreatorBriefSchema.parse(readJsonFile("fixtures/brief-no-history.json"));
  const s1 = await workflow.start({ brief, mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);

  const visuals = await workflow.generateImages(s1.runId, outDir);
  assert.equal(visuals.length, s2.draft!.scenes.length);
  for (const v of visuals) {
    assert.equal(fs.existsSync(v.filePath), true);
  }
});

test("workflow.export with withImages=true embeds relative image links in script.md", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vis-exp-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "vis-exp-out-"));
  const workflow = new ScriptHarnessWorkflow({
    store: new RunStore(runsDir),
    model: new MockModelAdapter({ includeUnsupportedTitleStat: false, includeDuplicateParagraph: false }),
    search: new MockSearchAdapter(),
    imageAdapter: new MockImageAdapter(),
    baseDir: process.cwd(),
  });
  const brief = CreatorBriefSchema.parse(readJsonFile("fixtures/brief-no-history.json"));
  const s1 = await workflow.start({ brief, mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: s2.draft!.version,
    reportVersion: s2.report!.reportVersion,
    decisions: [],
  });

  const { result } = await workflow.export(s1.runId, outDir, { withImages: true });
  const scriptMd = fs.readFileSync(result.files.script, "utf8");
  assert.ok(scriptMd.includes("![Hình minh họa cảnh S01](images/S01.svg)"));
  const runReport = readJsonFile<{ generatedVisuals: unknown[] }>(result.files.runReport);
  assert.equal(runReport.generatedVisuals.length, 4);
});
