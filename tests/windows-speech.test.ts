import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  createSilentWavBuffer,
  type SceneSpeechRequest,
} from "../src/adapters/nine-router-speech.ts";
import { WindowsSpeechAdapter } from "../src/adapters/windows-speech.ts";

const config = { windowsTtsVoice: "vi-VN", windowsTtsTimeoutMs: 1_500 };
const narration = 'Chào bạn! Dấu nháy "đôi" và \'đơn\'.\nDòng thứ hai.';

function sceneRequest(t: TestContext): SceneSpeechRequest {
  const outputDir = mkdtempSync(path.join(tmpdir(), "ysh-windows-speech-"));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  return {
    scene: { sceneId: "S01", narration, visualCue: "Giới thiệu", seconds: 2, passageIds: [] },
    outputDir,
  };
}

test("Windows speech records the narration and saves synthesized WAV in the scene's audio directory", async (t) => {
  const request = sceneRequest(t);
  const wav = createSilentWavBuffer(0.25);
  const adapter = new WindowsSpeechAdapter(config, async (text, voice, timeoutMs) => {
    assert.equal(text, narration);
    assert.equal(voice, "vi-VN");
    assert.equal(timeoutMs, 1_500);
    return wav;
  });

  const result = await adapter.synthesizeSceneSpeech(request);
  assert.equal(result.sceneId, "S01");
  assert.equal(result.provider, "windows");
  assert.equal(result.model, "windows-onecore");
  assert.equal(result.voice, "vi-VN");
  assert.equal(result.narrationHash, "2e898c14c2c7");
  assert.equal(result.mimeType, "audio/wav");
  assert.equal(result.filePath, path.join(request.outputDir, "audio", "S01.wav"));
  assert.deepEqual(readFileSync(result.filePath), wav);
});

test("Windows speech preserves the existing WAV if synthesis returns truncated audio", async (t) => {
  const request = sceneRequest(t);
  const original = createSilentWavBuffer(0.25);
  const initial = new WindowsSpeechAdapter(config, async () => original);
  const { filePath } = await initial.synthesizeSceneSpeech(request);
  const truncated = Buffer.from(createSilentWavBuffer(0.5).subarray(0, 128));
  // The RIFF length matches the response, but the data chunk ends beyond it.
  truncated.writeUInt32LE(truncated.length - 8, 4);
  const adapter = new WindowsSpeechAdapter(config, async () => truncated);

  await assert.rejects(adapter.synthesizeSceneSpeech(request), /WAV.*S01/);
  assert.deepEqual(readFileSync(filePath), original);
});

test("Windows speech rejects unsafe scene IDs before synthesis", async (t) => {
  const request = sceneRequest(t);
  request.scene.sceneId = "../S01";
  const outsideFile = path.join(request.outputDir, "S01.wav");
  writeFileSync(outsideFile, "pre-existing file");
  const adapter = new WindowsSpeechAdapter(config, async () => {
    assert.fail("The scene ID should be rejected before invoking Windows TTS");
  });

  await assert.rejects(adapter.synthesizeSceneSpeech(request), /sceneId không hợp lệ/);
  assert.equal(readFileSync(outsideFile, "utf8"), "pre-existing file");
});
