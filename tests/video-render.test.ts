import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ImageAdapter, SceneVisualRequest } from "../src/adapters/gemini-image.ts";
import { MockModelAdapter } from "../src/adapters/model.ts";
import {
  MockSpeechAdapter,
  type GeneratedAudio,
  type SceneSpeechRequest,
  type SpeechAdapter,
} from "../src/adapters/nine-router-speech.ts";
import { MockSearchAdapter } from "../src/adapters/search.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";
import { executeCli } from "../src/cli/commands.ts";
import { RunStore } from "../src/run-store.ts";
import { ensureDir, writeFileAtomic } from "../src/utils/fs.ts";
import { sha256Short } from "../src/utils/text.ts";
import { VideoRenderError } from "../src/video/contracts.ts";
import { renderApprovedVideo } from "../src/video/render-video.ts";
import { createSimpleStoryboardPng, type ProcessExecRunner } from "../src/video/renderer.ts";
import { buildSceneSubtitleCues, renderSrt } from "../src/video/subtitles.ts";
import { ScriptHarnessWorkflow } from "../src/workflow.ts";

async function createThreeSceneRun(options: { approveFinal?: boolean } = {}) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid runs dir "));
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
    topic: "Bản tin công nghệ tuần này: 9Router & FFmpeg",
    audience: "Lập trình viên Việt Nam",
    targetMinutes: 1,
    creatorAngle: "So sánh luồng sinh ảnh và giọng đọc tiếng Việt",
    previousScripts: [],
  });
  const s1 = await workflow.start({ brief, mode: "mock" });
  const s2 = await workflow.approveOutline(s1.runId, 1);

  // Force exact 3-scene fixture with distinct Vietnamese text & durations
  const snap = store.load(s1.runId);
  const v = snap.draft!;
  v.scenes = [
    {
      sceneId: "S01",
      narration: "Xin chào các bạn! Hôm nay mình thử nghiệm 9Router cho bản tin công nghệ.",
      visualCue: "Tiêu đề mở đầu với biểu đồ luồng dữ liệu 9Router",
      seconds: 10,
      passageIds: v.scenes[0].passageIds,
    },
    {
      sceneId: "S02",
      narration: "Đầu tiên là tạo ảnh storyboard rõ nét theo từng cảnh. Tiếp theo là đọc tiếng Việt tự nhiên.",
      visualCue: "Khung hình minh họa chuyển ảnh thành video 16:9",
      seconds: 15,
      passageIds: v.scenes[1]?.passageIds ?? [],
    },
    {
      sceneId: "S03",
      narration: "Cuối cùng, chúng ta kiểm tra phụ đề và xuất video hoàn chỉnh!",
      visualCue: "Màn hình tổng kết có dấu tích kiểm chứng",
      seconds: 12,
      passageIds: v.scenes[2]?.passageIds ?? [],
    },
  ];
  snap.draftHistory[snap.draftHistory.length - 1] = v;
  store.save(snap);

  if (options.approveFinal !== false) {
    workflow.approveFinal({
      runId: s1.runId,
      draftVersion: snap.draft!.version,
      reportVersion: snap.report!.reportVersion,
      decisions: [],
    });
  }
  return { runsDir, store, workflow, runId: s1.runId };
}

function createFakeFfmpegRunner(options: {
  audioDurations?: Record<string, number>;
  failConcat?: boolean;
  missingAudioStreamOnFinal?: boolean;
  onConcat?: () => void | Promise<void>;
} = {}): {
  execRunner: ProcessExecRunner;
  ffmpegCalls: Array<{ cmd: string; args: string[] }>;
} {
  const ffmpegCalls: Array<{ cmd: string; args: string[] }> = [];
  const durations = options.audioDurations ?? { S01: 8.5, S02: 12.25, S03: 9.75 };

  const execRunner: ProcessExecRunner = async (command, args) => {
    ffmpegCalls.push({ cmd: command, args: [...args] });
    const binName = path.basename(command).toLowerCase();

    if (binName.includes("ffprobe")) {
      const targetPath = args[args.length - 1];
      if (targetPath.endsWith(".mp4")) {
        const totalDur = Object.values(durations).reduce((a, b) => a + b, 0);
        return {
          stdout: JSON.stringify({
            streams: options.missingAudioStreamOnFinal
              ? [{ codec_type: "video", codec_name: "h264", width: 1920, height: 1080 }]
              : [
                  { codec_type: "video", codec_name: "h264", width: 1920, height: 1080 },
                  { codec_type: "audio", codec_name: "aac" },
                ],
            format: { duration: totalDur.toFixed(3) },
          }),
          stderr: "",
        };
      }
      const match = path.basename(targetPath).match(/^(S\d+)/);
      const dur = (match && durations[match[1]]) || 5.0;
      return {
        stdout: JSON.stringify({
          streams: [{ codec_type: "audio", codec_name: "pcm_s16le" }],
          format: { duration: dur.toFixed(3) },
        }),
        stderr: "",
      };
    }

    // ffmpeg invocation
    const outPath = args[args.length - 1];
    ensureDir(path.dirname(outPath));
    if (args.includes("concat")) {
      await options.onConcat?.();
      if (options.failConcat) {
        throw new Error("ffmpeg concat simulated error");
      }
      writeFileAtomic(outPath, Buffer.from("FAKE_MP4_HEADER_1920x1080_30FPS"));
      return { stdout: "", stderr: "concat ok" };
    }
    writeFileAtomic(outPath, Buffer.from("FAKE_SCENE_CLIP"));
    return { stdout: "", stderr: "clip ok" };
  };

  return { execRunner, ffmpegCalls };
}

test("subtitles split Vietnamese sentences monotonically within scene duration", () => {
  const cues = buildSceneSubtitleCues([
    {
      sceneId: "S01",
      narration: "Câu thứ nhất có dấu tiếng Việt! Câu thứ hai ngắn hơn.",
      startSec: 0,
      durationSec: 10,
    },
    {
      sceneId: "S02",
      narration: "Cảnh hai chỉ có một câu dài vừa đủ.",
      startSec: 10,
      durationSec: 8.5,
    },
  ]);

  assert.equal(cues.length, 3);
  assert.equal(cues[0].text, "Câu thứ nhất có dấu tiếng Việt!");
  assert.equal(cues[0].startSec, 0);
  assert.ok(cues[0].endSec > cues[0].startSec);
  assert.equal(cues[1].endSec, 10);
  assert.equal(cues[2].startSec, 10);
  assert.equal(cues[2].endSec, 18.5);
  const srt = renderSrt(cues);
  assert.ok(srt.includes("00:00:00,000 --> 00:00:"));
  assert.ok(srt.includes("Câu thứ nhất có dấu tiếng Việt!"));
});

test("renderApprovedVideo produces MP4, SRT, and versioned manifest for 3 Vietnamese scenes across Windows spaces path", async () => {
  const { runsDir, runId, store } = await createThreeSceneRun();
  const outBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid out with spaces "));
  const { execRunner, ffmpegCalls } = createFakeFfmpegRunner({
    audioDurations: { S01: 9.2, S02: 14.4, S03: 11.1 },
  });

  const manifest = await renderApprovedVideo(runId, {
    runsDir,
    outputBaseDir: outBaseDir,
    mode: "mock",
    ffmpegBin: "ffmpeg",
    ffprobeBin: "ffprobe",
    execRunner,
  });

  assert.equal(manifest.runId, runId);
  assert.equal(manifest.draftVersion, 1);
  assert.equal(manifest.reportVersion, 1);
  assert.equal(manifest.renderer, "ffmpeg");
  assert.equal(manifest.resolution, "1920x1080");
  assert.equal(manifest.fps, 30);
  assert.equal(manifest.scenes.length, 3);
  assert.deepEqual(
    manifest.scenes.map((s) => s.sceneId),
    ["S01", "S02", "S03"],
  );
  assert.equal(manifest.scenes[0].startSec, 0);
  assert.equal(manifest.scenes[0].endSec, 9.2);
  assert.equal(manifest.scenes[1].startSec, 9.2);
  assert.equal(manifest.scenes[2].endSec, 34.7);
  assert.ok(fs.existsSync(manifest.files.video));
  assert.ok(fs.existsSync(manifest.files.subtitles));
  assert.ok(fs.existsSync(manifest.files.manifest));

  const srtText = fs.readFileSync(manifest.files.subtitles, "utf8");
  assert.ok(srtText.includes("9Router cho bản tin công nghệ."));
  assert.ok(srtText.includes("00:00:34,700"));

  // Check exact FFmpeg args: 1920x1080, fps=30, libx264, aac 48000, safe=0 concat
  const sceneCmds = ffmpegCalls.filter(
    (c) => c.cmd === "ffmpeg" && !c.args.includes("concat"),
  );
  assert.equal(sceneCmds.length, 3);
  assert.ok(sceneCmds[0].args.includes("libx264"));
  assert.ok(sceneCmds[0].args.includes("48000"));
  assert.ok(sceneCmds[0].args.some((a) => a.includes("s=1920x1080:fps=30")));

  // Check snapshot recorded video_rendered event
  const updated = store.load(runId);
  assert.ok(updated.events.some((e) => e.type === "video_rendered"));
});

test("renderApprovedVideo blocks unapproved run BEFORE calling adapters and aborts publish if draft changes mid-render", async () => {
  // 1. Unapproved run is rejected before calling any adapter
  const unapproved = await createThreeSceneRun({ approveFinal: false });
  let mediaCalled = 0;
  const spyImageAdapter: ImageAdapter = {
    providerName: "9router",
    modelName: "gemini-3.1-flash-image",
    async generateSceneImage() {
      mediaCalled += 1;
      throw new Error("should not be called");
    },
  };
  await assert.rejects(
    () =>
      renderApprovedVideo(unapproved.runId, {
        runsDir: unapproved.runsDir,
        outputBaseDir: path.join(unapproved.runsDir, "out"),
        mode: "mock",
        imageAdapter: spyImageAdapter,
      }),
    /chưa có lần duyệt cuối/,
  );
  assert.equal(mediaCalled, 0);

  // 2. Approved run receives good render first, then mid-render mutation invalidates publish & preserves old good files
  const approved = await createThreeSceneRun({ approveFinal: true });
  const outBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-mid-mut-"));
  const firstRunner = createFakeFfmpegRunner();
  const firstManifest = await renderApprovedVideo(approved.runId, {
    runsDir: approved.runsDir,
    outputBaseDir: outBaseDir,
    mode: "mock",
    execRunner: firstRunner.execRunner,
  });
  const goodVideoContent = Buffer.from("PUBLISHED_GOOD_MP4_KEEP_ME");
  fs.writeFileSync(firstManifest.files.video, goodVideoContent);

  const mutRunner = createFakeFfmpegRunner({
    onConcat: async () => {
      // Simulate another revision mutating the run snapshot right before publication!
      const s = approved.store.load(approved.runId);
      s.finalApproval = undefined;
      s.status = "AWAITING_FINAL_APPROVAL";
      approved.store.save(s);
    },
  });

  await assert.rejects(
    () =>
      renderApprovedVideo(approved.runId, {
        runsDir: approved.runsDir,
        outputBaseDir: outBaseDir,
        mode: "mock",
        execRunner: mutRunner.execRunner,
      }),
    /chưa có lần duyệt cuối/,
  );
  // Prior published video must remain intact!
  assert.deepEqual(fs.readFileSync(firstManifest.files.video), goodVideoContent);
});

test("renderApprovedVideo reuses cached scene media on retry after partial failure and rejects SVG in live mode", async () => {
  const { runsDir, runId } = await createThreeSceneRun();
  const outBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-retry-"));
  const envFilePath = path.join(runsDir, "video-test.env");
  fs.writeFileSync(envFilePath, "VIDEO_SCENE_PROVIDER=still\nVIDEO_ALLOW_SVG_RASTERIZE=false\n");
  const { execRunner } = createFakeFfmpegRunner();

  let imageCalls = 0;
  let speechCalls = 0;
  let failScene2Once = true;

  const countingImageAdapter: ImageAdapter = {
    providerName: "9router",
    modelName: "gemini-3.1-flash-image",
    async generateSceneImage(req: SceneVisualRequest) {
      imageCalls += 1;
      const p = path.join(req.outputDir, "images", `${req.scene.sceneId}.png`);
      writeFileAtomic(p, createSimpleStoryboardPng(0));
      return {
        sceneId: req.scene.sceneId,
        prompt: req.scene.visualCue,
        provider: "9router",
        model: "gemini-3.1-flash-image",
        filePath: p,
        mimeType: "image/png",
        createdAt: new Date().toISOString(),
      };
    },
  };

  const countingSpeechAdapter: SpeechAdapter = {
    providerName: "9router",
    modelName: "edge-tts/vi-VN-HoaiMyNeural",
    voiceName: "vi-VN-HoaiMyNeural",
    async synthesizeSceneSpeech(req: SceneSpeechRequest): Promise<GeneratedAudio> {
      speechCalls += 1;
      if (req.scene.sceneId === "S02" && failScene2Once) {
        failScene2Once = false;
        throw new Error("Simulated TTS failure at S02");
      }
      const p = path.join(req.outputDir, "audio", `${req.scene.sceneId}.mp3`);
      writeFileAtomic(p, Buffer.alloc(128, 3));
      return {
        sceneId: req.scene.sceneId,
        provider: "9router",
        model: "edge-tts/vi-VN-HoaiMyNeural",
        voice: "vi-VN-HoaiMyNeural",
        filePath: p,
        mimeType: "audio/mpeg",
        narrationHash: sha256Short(req.scene.narration, 12),
        createdAt: new Date().toISOString(),
      };
    },
  };

  await assert.rejects(
    () =>
      renderApprovedVideo(runId, {
        runsDir,
        outputBaseDir: outBaseDir,
        mode: "live",
        envFilePath,
        preferFileEnv: true,
        imageAdapter: countingImageAdapter,
        speechAdapter: countingSpeechAdapter,
        execRunner,
      }),
    (err: unknown) => {
      assert.ok(err instanceof VideoRenderError);
      assert.equal(err.sceneErrors.length, 1);
      assert.equal(err.sceneErrors[0].sceneId, "S02");
      assert.equal(err.sceneErrors[0].stage, "audio");
      return true;
    },
  );
  assert.equal(imageCalls, 3); // S01, S02, S03 images cached
  assert.equal(speechCalls, 3); // S01 and S03 succeeded & cached, S02 failed

  // Retry succeeds and reuses all 3 images + S01 & S03 audio -> only S02 TTS is called once!
  const manifest = await renderApprovedVideo(runId, {
    runsDir,
    outputBaseDir: outBaseDir,
    mode: "live",
    envFilePath,
    preferFileEnv: true,
    imageAdapter: countingImageAdapter,
    speechAdapter: countingSpeechAdapter,
    execRunner,
  });
  assert.equal(manifest.scenes.length, 3);
  assert.equal(imageCalls, 3);
  assert.equal(speechCalls, 4);

  // Live mode rejects SVG visual cleanly
  const svgOnlyAdapter: ImageAdapter = {
    providerName: "gemini",
    modelName: "gemini-2.5-flash (svg-fallback)",
    async generateSceneImage(req: SceneVisualRequest) {
      const p = path.join(req.outputDir, "images", `${req.scene.sceneId}.svg`);
      writeFileAtomic(p, "<svg xmlns='http://www.w3.org/2000/svg'><rect width='10' height='10'/></svg>");
      return {
        sceneId: req.scene.sceneId,
        prompt: req.scene.visualCue,
        provider: "gemini",
        model: "gemini-2.5-flash (svg-fallback)",
        filePath: p,
        mimeType: "image/svg+xml",
        createdAt: new Date().toISOString(),
      };
    },
  };
  await assert.rejects(
    () =>
      renderApprovedVideo(runId, {
        runsDir,
        outputBaseDir: fs.mkdtempSync(path.join(os.tmpdir(), "vid-svg-rej-")),
        mode: "live",
        envFilePath,
        preferFileEnv: true,
        forceRegenerateMedia: true,
        imageAdapter: svgOnlyAdapter,
        speechAdapter: new MockSpeechAdapter(),
        execRunner,
      }),
    /SVG.*yêu cầu ảnh raster/,
  );
});

test("renderApprovedVideo rejects concurrent duplicate jobs and FFmpeg/FFprobe failures", async () => {
  const { runsDir, runId } = await createThreeSceneRun();
  const outBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-lock-"));

  let releaseSlow!: () => void;
  const waitSlow = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const slowRunner = createFakeFfmpegRunner({
    onConcat: async () => {
      await waitSlow;
    },
  });

  const p1 = renderApprovedVideo(runId, {
    runsDir,
    outputBaseDir: outBaseDir,
    mode: "mock",
    execRunner: slowRunner.execRunner,
  });

  // Give p1 a tick to acquire lock and reach concat
  await new Promise((r) => setTimeout(r, 30));

  await assert.rejects(
    () =>
      renderApprovedVideo(runId, {
        runsDir,
        outputBaseDir: outBaseDir,
        mode: "mock",
        execRunner: createFakeFfmpegRunner().execRunner,
      }),
    /Đang có tác vụ dựng video khác/,
  );

  releaseSlow();
  const doneManifest = await p1;
  assert.ok(fs.existsSync(doneManifest.files.video));

  // FFprobe missing audio track fails without overwriting prior good manifest/video
  const badProbeRunner = createFakeFfmpegRunner({ missingAudioStreamOnFinal: true });
  await assert.rejects(
    () =>
      renderApprovedVideo(runId, {
        runsDir,
        outputBaseDir: outBaseDir,
        mode: "mock",
        execRunner: badProbeRunner.execRunner,
      }),
    /hasAudio=false/,
  );

  // CLI render-video reports clear error when unapproved
  const unapp = await createThreeSceneRun({ approveFinal: false });
  const cliOut: string[] = [];
  const cliErr: string[] = [];
  const code = await executeCli(
    ["render-video", unapp.runId, "--runs-dir", unapp.runsDir, "--out", outBaseDir],
    { stdout: (t) => cliOut.push(t), stderr: (t) => cliErr.push(t) },
  );
  assert.equal(code, 1);
  assert.match(cliErr.join("\n"), /chưa có lần duyệt cuối/);
});

test("Video audit regressions: stale dead-PID lock reclaim, uncached corrupt audio retry, and ultra-short subtitle monotonicity", async () => {
  // 1. Subtitles remain monotonic when sceneDurationMs < sentences.length
  const shortCues = buildSceneSubtitleCues([
    {
      sceneId: "S01",
      narration: "Câu một rất ngắn. Câu hai cũng ngắn. Câu ba nữa. Câu bốn nữa.",
      startSec: 1,
      durationSec: 0.002,
    },
  ]);
  assert.equal(shortCues.length, 1);
  assert.equal(shortCues[0].startSec, 1);
  assert.equal(shortCues[0].endSec, 1.002);

  // 2. Stale dead-PID .render.lock is reclaimed automatically
  const { runsDir, runId } = await createThreeSceneRun();
  const envFilePath = path.join(runsDir, "video-test.env");
  fs.writeFileSync(envFilePath, "VIDEO_SCENE_PROVIDER=still\n");
  const outBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-stale-lock-"));
  const lockDir = path.join(outBaseDir, runId, "video");
  ensureDir(lockDir);
  const lockPath = path.join(lockDir, ".render.lock");
  fs.writeFileSync(
    lockPath,
    JSON.stringify({ runId, pid: 99999999, startedAt: new Date(Date.now() - 60_000).toISOString() }),
    "utf8",
  );

  // 3. Corrupt audio failing probeMedia is NOT cached and is deleted so retry succeeds
  let failProbeOnce = true;
  let speechAttempts = 0;
  const corruptThenGoodSpeech: SpeechAdapter = {
    providerName: "9router",
    modelName: "edge-tts/vi-VN-HoaiMyNeural",
    voiceName: "vi-VN-HoaiMyNeural",
    async synthesizeSceneSpeech(req: SceneSpeechRequest): Promise<GeneratedAudio> {
      speechAttempts += 1;
      const p = path.join(req.outputDir, "audio", `${req.scene.sceneId}.mp3`);
      writeFileAtomic(p, Buffer.alloc(128, 7));
      return {
        sceneId: req.scene.sceneId,
        provider: "9router",
        model: "edge-tts/vi-VN-HoaiMyNeural",
        voice: "vi-VN-HoaiMyNeural",
        filePath: p,
        mimeType: "audio/mpeg",
        narrationHash: sha256Short(req.scene.narration, 12),
        createdAt: new Date().toISOString(),
      };
    },
  };
  const baseFake = createFakeFfmpegRunner().execRunner;
  const flakyProbeRunner: ProcessExecRunner = async (command, args) => {
    const target = args[args.length - 1] ?? "";
    if (path.basename(command).toLowerCase().includes("ffprobe") && target.endsWith("S02.mp3") && failProbeOnce) {
      failProbeOnce = false;
      return {
        stdout: JSON.stringify({ streams: [], format: { duration: "0" } }),
        stderr: "",
      };
    }
    return baseFake(command, args);
  };
  const simpleImg: ImageAdapter = {
    providerName: "9router",
    modelName: "gemini-3.1-flash-image",
    async generateSceneImage(req: SceneVisualRequest) {
      const p = path.join(req.outputDir, "images", `${req.scene.sceneId}.png`);
      writeFileAtomic(p, createSimpleStoryboardPng(0));
      return {
        sceneId: req.scene.sceneId,
        prompt: req.scene.visualCue,
        provider: "9router",
        model: "gemini-3.1-flash-image",
        filePath: p,
        mimeType: "image/png",
        createdAt: new Date().toISOString(),
      };
    },
  };

  await assert.rejects(
    () =>
      renderApprovedVideo(runId, {
        runsDir,
        outputBaseDir: outBaseDir,
        mode: "live",
        envFilePath,
        preferFileEnv: true,
        imageAdapter: simpleImg,
        speechAdapter: corruptThenGoodSpeech,
        execRunner: flakyProbeRunner,
      }),
    /không có track âm thanh hợp lệ/,
  );
  // Corrupt S02 audio file must have been deleted and not cached
  assert.equal(fs.existsSync(path.join(outBaseDir, runId, "video", "audio", "S02.mp3")), false);

  const manifest = await renderApprovedVideo(runId, {
    runsDir,
    outputBaseDir: outBaseDir,
    mode: "live",
    envFilePath,
    preferFileEnv: true,
    imageAdapter: simpleImg,
    speechAdapter: corruptThenGoodSpeech,
    execRunner: flakyProbeRunner,
  });
  assert.equal(manifest.scenes.length, 3);
  assert.equal(speechAttempts, 4); // 3 initial + 1 retry for S02

  // 4. allowSvgRasterize=true rasterizes Gemini SVG fallback into PNG in live mode and cleans up temp SVG
  let rasterizedCount = 0;
  const svgFallbackImg: ImageAdapter = {
    providerName: "gemini",
    modelName: "gemini-2.5-flash-image",
    async generateSceneImage(req: SceneVisualRequest) {
      const p = path.join(req.outputDir, "images", `${req.scene.sceneId}.svg`);
      writeFileAtomic(p, "<svg xmlns='http://www.w3.org/2000/svg'><rect width='100' height='100'/></svg>");
      return {
        sceneId: req.scene.sceneId,
        prompt: req.scene.visualCue,
        provider: "gemini",
        model: "gemini-2.5-flash (svg-fallback)",
        filePath: p,
        mimeType: "image/svg+xml",
        createdAt: new Date().toISOString(),
      };
    },
  };
  const svgOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "vid-svg-rast-"));
  const svgManifest = await renderApprovedVideo(runId, {
    runsDir,
    outputBaseDir: svgOutDir,
    mode: "live",
    envFilePath,
    preferFileEnv: true,
    allowSvgRasterize: true,
    imageAdapter: svgFallbackImg,
    speechAdapter: new MockSpeechAdapter(),
    execRunner: baseFake,
    svgRasterizer: async (_svgPath, pngPath) => {
      rasterizedCount += 1;
      writeFileAtomic(pngPath, createSimpleStoryboardPng(rasterizedCount));
    },
  });
  assert.equal(svgManifest.scenes.length, 3);
  assert.equal(rasterizedCount, 3);
  assert.ok(svgManifest.scenes.every((s) => s.imagePath.endsWith(".png")));
});
