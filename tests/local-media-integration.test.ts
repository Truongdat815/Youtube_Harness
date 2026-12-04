import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getMissingLiveEnvVars, loadConfig } from "../src/config.ts";
import { renderScenesWithFfmpeg } from "../src/video/renderer.ts";

function configFor(env: NodeJS.ProcessEnv) {
  return loadConfig({
    mode: "live",
    env,
    envFilePath: path.join(os.tmpdir(), "youtube-harness-local-media-missing.env"),
  });
}

test("local media does not require router or Gemini credentials", () => {
  const config = configFor({
    IMAGE_PROVIDER: "comfyui",
    VIDEO_SCENE_PROVIDER: "comfyui",
    TTS_PROVIDER: "windows",
  });
  assert.equal(config.imageProvider, "comfyui");
  assert.equal(config.videoSceneProvider, "comfyui");
  assert.equal(config.comfyUiUrl, "http://127.0.0.1:8188");
  assert.equal(config.windowsTtsVoice, "vi-VN");
  assert.deepEqual(
    getMissingLiveEnvVars(config, { requireModel: false, requireSearch: false, requireImage: true, requireTts: true }),
    [],
  );
  assert.throws(
    () => configFor({ IMAGE_PROVIDER: "comfyui", COMFYUI_URL: "http://127.0.0.1@example.com:8188" }),
    /COMFYUI_URL/,
  );
});

test("FFmpeg loops motion footage for the narration instead of treating it as a still image", async () => {
  const fs = await import("node:fs/promises");
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ysh-motion-"));
  try {
    const calls: string[][] = [];
    await renderScenesWithFfmpeg({
      tempDir,
      outVideoPath: path.join(tempDir, "result.mp4"),
      scenes: [{
        sceneId: "s1",
        imagePath: "storyboard.png",
        clipPath: "motion.mp4",
        audioPath: "narration.wav",
        durationSec: 3,
      }],
      execRunner: async (cmd, args) => {
        if (cmd === "ffmpeg") {
          calls.push(args);
          await fs.writeFile(args.at(-1)!, "fixture");
        }
        return {
          stdout: JSON.stringify({
            format: { duration: "3" },
            streams: [{ codec_type: "video", width: 1920, height: 1080 }, { codec_type: "audio" }],
          }),
          stderr: "",
        };
      },
    });
    const loopIndex = calls[0].indexOf("-stream_loop");
    assert.notEqual(loopIndex, -1);
    assert.deepEqual(calls[0].slice(loopIndex, loopIndex + 6), ["-stream_loop", "-1", "-i", "motion.mp4", "-i", "narration.wav"]);
    assert.ok(calls[0].includes("1:a:0"));
    assert.doesNotMatch(calls[0][calls[0].indexOf("-filter_complex") + 1], /zoompan/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
