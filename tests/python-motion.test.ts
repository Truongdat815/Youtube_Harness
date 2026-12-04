import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ImageAdapter, SceneVisualRequest } from "../src/adapters/gemini-image.ts";
import { MockModelAdapter } from "../src/adapters/model.ts";
import { MockSpeechAdapter } from "../src/adapters/nine-router-speech.ts";
import { PythonMotionAdapter } from "../src/adapters/python-motion.ts";
import { MockSearchAdapter } from "../src/adapters/search.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";
import { RunStore } from "../src/run-store.ts";
import { writeFileAtomic } from "../src/utils/fs.ts";
import { renderApprovedVideo } from "../src/video/render-video.ts";
import { createSimpleStoryboardPng, type ProcessExecRunner } from "../src/video/renderer.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

test("PythonMotionAdapter validates sceneId, writes UTF-8 spec JSON, and invokes python script cleanly", async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pymotion-adapter-"));
  const brief = CreatorBriefSchema.parse({
    topic: "Quy tắc 20-20-20 bảo vệ mắt",
    audience: "Sinh viên",
    targetMinutes: 1,
    creatorAngle: "Trải nghiệm thực tế khi học khuya",
    previousScripts: [],
  });

  const capturedSpecs: Array<Record<string, unknown>> = [];
  const fakeExec: ProcessExecRunner = async (_bin, args) => {
    const specIdx = args.indexOf("--spec");
    const outIdx = args.indexOf("--out");
    const prevIdx = args.indexOf("--preview");
    assert.ok(specIdx >= 0 && outIdx >= 0 && prevIdx >= 0);
    capturedSpecs.push(JSON.parse(fs.readFileSync(args[specIdx + 1], "utf8")));
    writeFileAtomic(args[outIdx + 1], Buffer.from("FAKE_PY_MOTION_MP4"));
    writeFileAtomic(args[prevIdx + 1], createSimpleStoryboardPng(0));
    return { stdout: "", stderr: "" };
  };

  const adapter = new PythonMotionAdapter({
    pythonBin: "python",
    ffmpegBin: "ffmpeg",
    timeoutMs: 30_000,
    execRunner: fakeExec,
  });

  await assert.rejects(
    () =>
      adapter.generateSceneVideo({
        brief,
        scene: { sceneId: "../evil", narration: "N", visualCue: "V", seconds: 5, passageIds: [] },
        sceneIndex: 0,
        totalScenes: 1,
        audioPath: path.join(outDir, "a.mp3"),
        durationSec: 5,
        sceneStartSec: 0,
        totalVideoDurationSec: 5,
        subtitleCues: [],
        outputDir: outDir,
      }),
    /sceneId không hợp lệ/,
  );

  const res = await adapter.generateSceneVideo({
    brief,
    scene: { sceneId: "S01", narration: "Mỗi 20 phút nhìn xa 6 mét.", visualCue: "Minh họa mắt", seconds: 10, passageIds: [] },
    sceneIndex: 0,
    totalScenes: 2,
    purpose: "Giới thiệu quy tắc 20-20-20",
    keyPoints: ["20 phút nghỉ 1 lần", "Nhìn xa 6 mét"],
    audioPath: path.join(outDir, "S01.mp3"),
    durationSec: 6.5,
    sceneStartSec: 0,
    totalVideoDurationSec: 13,
    subtitleCues: [{ index: 1, sceneId: "S01", startSec: 0, endSec: 6.5, text: "Mỗi 20 phút nhìn xa 6 mét." }],
    outputDir: outDir,
  });

  assert.equal(res.provider, "python");
  assert.ok(fs.existsSync(res.filePath));
  assert.ok(fs.existsSync(res.previewImagePath));
  assert.equal(capturedSpecs.length, 1);
  assert.equal(capturedSpecs[0].heading, "Giới thiệu quy tắc 20-20-20");
  assert.deepEqual(capturedSpecs[0].keyPoints, ["20 phút nghỉ 1 lần", "Nhìn xa 6 mét"]);
});

test("renderApprovedVideo supports VIDEO_SCENE_PROVIDER=python without requiring Gemini/ComfyUI image keys", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pymotion-render-"));
  const runsDir = path.join(tmpDir, "runs");
  const outBaseDir = path.join(tmpDir, "out");
  const envFilePath = path.join(tmpDir, ".env.pymotion");
  fs.writeFileSync(
    envFilePath,
    [
      "VIDEO_SCENE_PROVIDER=python",
      "TTS_PROVIDER=9router",
      "NINEROUTER_API_KEY=sk-test-key",
      "GEMINI_API_KEY=your_gemini_api_key_here",
    ].join("\n") + "\n",
    "utf8",
  );

  const store = new RunStore(runsDir);
  const workflow = new ScriptHarnessWorkflow({
    store,
    model: new MockModelAdapter({
      includeUnsupportedTitleStat: false,
      includeDuplicateParagraph: false,
    }),
    search: new MockSearchAdapter(),
    baseDir: process.cwd(),
  });
  const brief = CreatorBriefSchema.parse({
    topic: "Quy tắc 20-20-20",
    audience: "Sinh viên",
    targetMinutes: 1,
    creatorAngle: "Góc nhìn thực hành dễ nhớ",
    previousScripts: [],
  });
  const s1 = await workflow.start({ brief, mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);
  const decisions = (s2.report?.warnings ?? [])
    .filter((w) => w.requiresDecision)
    .map((w) => ({
      warningId: w.warningId,
      action: "acknowledge" as const,
      reason: "Xác nhận kiểm thử Python Motion Engine",
    }));
  workflow.approveFinal({
    runId: s1.runId,
    draftVersion: s2.draft!.version,
    reportVersion: s2.report!.reportVersion,
    decisions,
  });

  const fakeExecRunner: ProcessExecRunner = async (command, args) => {
    const bin = path.basename(command).toLowerCase();
    if (bin.includes("python")) {
      const outIdx = args.indexOf("--out");
      const prevIdx = args.indexOf("--preview");
      writeFileAtomic(args[outIdx + 1], Buffer.from("FAKE_PY_CLIP"));
      writeFileAtomic(args[prevIdx + 1], createSimpleStoryboardPng(0));
      return { stdout: "", stderr: "" };
    }
    if (bin.includes("ffprobe")) {
      const target = args[args.length - 1];
      if (target.endsWith(".mp4")) {
        return {
          stdout: JSON.stringify({
            streams: [
              { codec_type: "video", codec_name: "h264", width: 1920, height: 1080 },
              { codec_type: "audio", codec_name: "aac" },
            ],
            format: { duration: "12.000" },
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          streams: [{ codec_type: "audio", codec_name: "pcm_s16le" }],
          format: { duration: "4.000" },
        }),
        stderr: "",
      };
    }
    const outPath = args[args.length - 1];
    writeFileAtomic(outPath, Buffer.from("FAKE_FFMPEG_OUT"));
    return { stdout: "", stderr: "" };
  };

  // Inject pythonMotion via execRunner override in renderApprovedVideo by passing pythonBin + execRunner
  // Note: PythonMotionAdapter uses defaultExecRunner unless passed execRunner, so test via live render with mocked python script?
  // Let's verify renderApprovedVideo passes options.execRunner into PythonMotionAdapter!
  const manifest = await renderApprovedVideo(s1.runId, {
    runsDir,
    outputBaseDir: outBaseDir,
    mode: "live",
    envFilePath,
    preferFileEnv: true,
    speechAdapter: new MockSpeechAdapter(),
    execRunner: fakeExecRunner,
  });

  assert.equal(manifest.scenes.length > 0, true);
  assert.ok(manifest.scenes.every((sc) => sc.motion?.provider === "python"));
  assert.ok(manifest.scenes.every((sc) => sc.imageProvider === "python"));
  assert.ok(fs.existsSync(manifest.files.video));
  assert.ok(fs.existsSync(manifest.files.subtitles));

  // When an AI imageAdapter (e.g. 9Router GPT Image 2.5) is active, renderApprovedVideo passes imagePath into Python Motion Engine
  const receivedImagePaths: Array<string | null> = [];
  const fakeNineRouterImg: ImageAdapter = {
    providerName: "9router",
    modelName: "cx/gpt-image-2.5",
    async generateSceneImage(req: SceneVisualRequest) {
      const p = path.join(req.outputDir, "images", `${req.scene.sceneId}.png`);
      writeFileAtomic(p, createSimpleStoryboardPng(1));
      return {
        sceneId: req.scene.sceneId,
        prompt: req.scene.visualCue,
        provider: "9router",
        model: "cx/gpt-image-2.5",
        filePath: p,
        mimeType: "image/png",
        createdAt: new Date().toISOString(),
      };
    },
  };
  const inspectingExecRunner: ProcessExecRunner = async (command, args) => {
    if (path.basename(command).toLowerCase().includes("python")) {
      const specIdx = args.indexOf("--spec");
      const spec = JSON.parse(fs.readFileSync(args[specIdx + 1], "utf8")) as { imagePath?: string | null };
      receivedImagePaths.push(spec.imagePath ?? null);
      const outIdx = args.indexOf("--out");
      writeFileAtomic(args[outIdx + 1], Buffer.from("FAKE_PY_CLIP_WITH_IMG"));
      return { stdout: "", stderr: "" };
    }
    return fakeExecRunner(command, args);
  };
  const outWithImgDir = path.join(tmpDir, "out-with-img");
  const imgManifest = await renderApprovedVideo(s1.runId, {
    runsDir,
    outputBaseDir: outWithImgDir,
    mode: "live",
    envFilePath,
    preferFileEnv: true,
    imageAdapter: fakeNineRouterImg,
    speechAdapter: new MockSpeechAdapter(),
    execRunner: inspectingExecRunner,
  });
  assert.equal(receivedImagePaths.length, imgManifest.scenes.length);
  assert.ok(receivedImagePaths.every((p) => typeof p === "string" && p.endsWith(".png")));
  assert.ok(imgManifest.scenes.every((sc) => sc.imageProvider === "9router" && sc.motion?.provider === "python"));
});
