import fs from "node:fs";
import path from "node:path";
import { ComfyUiMediaAdapter } from "../adapters/comfyui.ts";
import { PythonMotionAdapter } from "../adapters/python-motion.ts";
import { createImageAdapter, type ImageAdapter } from "../adapters/gemini-image.ts";
import { detectRasterImageType } from "../adapters/nine-router-image.ts";
import { createSpeechAdapter, type SpeechAdapter } from "../adapters/nine-router-speech.ts";
import { assertLiveEnvReady, getMissingLiveEnvVars, loadConfig } from "../config.ts";
import type { RunMode, RunSnapshot } from "../contracts.ts";
import { RunStore } from "../run-store.ts";
import { assertPathWithinBaseDir, ensureDir, readJsonFile, writeFileAtomic, writeJsonAtomic } from "../utils/fs.ts";
import { sha256Short } from "../utils/text.ts";
import { assertExportEligible } from "../workflow/guards.ts";
import {
  VideoManifestSchema,
  VideoRenderError,
  type VideoManifest,
  type VideoRenderSceneError,
  type VideoSceneManifestEntry,
} from "./contracts.ts";
import {
  createSimpleStoryboardPng,
  defaultExecRunner,
  probeMedia,
  renderScenesWithFfmpeg,
  type ProcessExecRunner,
} from "./renderer.ts";
import { buildSceneSubtitleCues, renderSrt } from "./subtitles.ts";
import { rasterizeSvgFileToPng, type SvgRasterizerFn } from "./svg-rasterizer.ts";

const ACTIVE_RENDER_KEYS = new Set<string>();

interface CachedImageMeta {
  draftVersion: number;
  visualCueHash: string;
  provider: string;
  model: string;
  filePath: string;
  mimeType: string;
}

interface CachedAudioMeta {
  draftVersion: number;
  narrationHash: string;
  provider: string;
  model: string;
  voice: string;
  filePath: string;
  mimeType: string;
}

type SceneMotion = NonNullable<VideoSceneManifestEntry["motion"]>;
type CachedMotion = SceneMotion & {
  draftVersion: number;
  visualCueHash: string;
  checkpoint: string;
};

interface MediaCacheMeta {
  images: Record<string, CachedImageMeta>;
  audio: Record<string, CachedAudioMeta>;
  clips: Record<string, CachedMotion>;
}

export interface RenderProgressEvent {
  stage: string;
  sceneId?: string;
  stepIndex?: number;
  totalSteps?: number;
}

export interface RenderVideoOptions {
  runsDir?: string;
  outputBaseDir?: string;
  mode?: RunMode;
  envFilePath?: string;
  preferFileEnv?: boolean;
  forceRegenerateMedia?: boolean;
  ffmpegBin?: string;
  ffprobeBin?: string;
  imageAdapter?: ImageAdapter;
  speechAdapter?: SpeechAdapter;
  execRunner?: ProcessExecRunner;
  allowSvgRasterize?: boolean;
  svgRasterizer?: SvgRasterizerFn;
  onProgress?: (event: RenderProgressEvent) => void | Promise<void>;
}

function resolveVersionVideoDir(
  outputBaseDir: string,
  runId: string,
  draftVersion: number,
  reportVersion: number,
): string {
  return path.resolve(
    outputBaseDir,
    runId,
    "video",
    `draft-${draftVersion}-report-${reportVersion}`,
  );
}

function loadMediaCache(cacheMetaPath: string): MediaCacheMeta {
  if (!fs.existsSync(cacheMetaPath)) {
    return { images: {}, audio: {}, clips: {} };
  }
  try {
    const raw = readJsonFile<Partial<MediaCacheMeta>>(cacheMetaPath);
    return {
      images: raw.images && typeof raw.images === "object" ? raw.images : {},
      audio: raw.audio && typeof raw.audio === "object" ? raw.audio : {},
      clips: raw.clips && typeof raw.clips === "object" ? raw.clips : {},
    };
  } catch {
    return { images: {}, audio: {}, clips: {} };
  }
}

function isUsableRasterFile(filePath: string): { ok: boolean; mimeType?: string; ext?: string } {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false };
  try {
    const buf = fs.readFileSync(filePath);
    const detected = detectRasterImageType(buf);
    if (!detected) return { ok: false };
    return { ok: true, mimeType: detected.mimeType, ext: detected.ext };
  } catch {
    return { ok: false };
  }
}

function isUsableAudioFile(filePath: string): boolean {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    return fs.statSync(filePath).size >= 64;
  } catch {
    return false;
  }
}

const STALE_LOCK_MAX_AGE_MS = 30 * 60 * 1000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means process exists but owned by another user; ESRCH means dead
    return code === "EPERM";
  }
}

function isStaleLockFile(lockPath: string): boolean {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown; startedAt?: unknown };
    const pid = typeof parsed.pid === "number" ? parsed.pid : -1;
    const startedMs = typeof parsed.startedAt === "string" ? Date.parse(parsed.startedAt) : NaN;
    if (pid > 0 && !isProcessAlive(pid)) {
      return true;
    }
    if (Number.isFinite(startedMs) && Date.now() - startedMs > STALE_LOCK_MAX_AGE_MS) {
      return true;
    }
    return false;
  } catch {
    try {
      const stat = fs.statSync(lockPath);
      return Date.now() - stat.mtimeMs > STALE_LOCK_MAX_AGE_MS;
    } catch {
      return true;
    }
  }
}

function acquireRenderLock(versionDir: string, lockKey: string): () => void {
  if (ACTIVE_RENDER_KEYS.has(lockKey)) {
    throw new Error(
      `Đang có tác vụ dựng video khác cho ${lockKey}. Vui lòng đợi tác vụ hiện tại hoàn tất.`,
    );
  }
  ensureDir(versionDir);
  const lockPath = path.join(versionDir, ".render.lock");

  const openExclusive = (): number => {
    try {
      return fs.openSync(lockPath, "wx");
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === "EEXIST") {
        if (isStaleLockFile(lockPath)) {
          try {
            fs.rmSync(lockPath, { force: true });
          } catch {
            // ignore race
          }
          try {
            return fs.openSync(lockPath, "wx");
          } catch (retryErr) {
            const re = retryErr as NodeJS.ErrnoException;
            if (re.code === "EEXIST") {
              throw new Error(
                `Phiên bản video ${lockKey} đang được dựng bởi một tiến trình khác (.render.lock).`,
              );
            }
            throw retryErr;
          }
        }
        throw new Error(
          `Phiên bản video ${lockKey} đang được dựng bởi một tiến trình khác (.render.lock).`,
        );
      }
      throw err;
    }
  };

  const fd = openExclusive();
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), "utf8");
    fs.closeSync(fd);
  } catch (writeErr) {
    try {
      fs.closeSync(fd);
    } catch {
      // already closed
    }
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw writeErr;
  }

  ACTIVE_RENDER_KEYS.add(lockKey);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ACTIVE_RENDER_KEYS.delete(lockKey);
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  };
}

/**
 * Reads an existing published video-manifest.json for the snapshot's currently approved versions.
 */
export function readPublishedVideoManifest(
  outputBaseDir: string,
  snapshot: RunSnapshot,
): VideoManifest | null {
  if (!snapshot.draft || !snapshot.report || !snapshot.finalApproval) {
    return null;
  }
  const versionDir = resolveVersionVideoDir(
    outputBaseDir,
    snapshot.runId,
    snapshot.finalApproval.draftVersion,
    snapshot.finalApproval.reportVersion,
  );
  const manifestPath = path.join(versionDir, "video-manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    return VideoManifestSchema.parse(readJsonFile(manifestPath));
  } catch {
    return null;
  }
}

/**
 * Generates missing scene images and Vietnamese TTS audio, measures durations with FFprobe,
 * renders a 1920x1080 30fps MP4 + subtitles.srt, and publishes only after re-verifying final approval.
 */
export async function renderApprovedVideo(
  runId: string,
  options: RenderVideoOptions = {},
): Promise<VideoManifest> {
  const baseCfg = loadConfig({
    mode: options.mode ?? "mock",
    runsDir: options.runsDir,
    envFilePath: options.envFilePath,
    preferFileEnv: options.preferFileEnv,
  });
  const store = new RunStore(baseCfg.runsDir);
  const initialSnapshot = store.load(runId);

  // Guard BEFORE touching credentials or making any paid media requests
  assertExportEligible(initialSnapshot);

  const expectedDraftVersion = initialSnapshot.draft!.version;
  const expectedReportVersion = initialSnapshot.report!.reportVersion;
  const expectedApprovedAt = initialSnapshot.finalApproval!.approvedAt;

  const effectiveMode: RunMode = options.mode ?? initialSnapshot.mode;
  const config = loadConfig({
    mode: effectiveMode,
    runsDir: options.runsDir,
    envFilePath: options.envFilePath,
    preferFileEnv: options.preferFileEnv,
  });

  const hasConfiguredImageProvider =
    Boolean(options.imageAdapter) ||
    getMissingLiveEnvVars(config, {
      requireModel: false,
      requireSearch: false,
      requireImage: true,
      requireTts: false,
    }).length === 0;

  if (effectiveMode === "live") {
    const usesPythonMotionPreflight = config.videoSceneProvider === "python" && !hasConfiguredImageProvider;
    assertLiveEnvReady(config, {
      requireModel: false,
      requireSearch: false,
      requireImage: !options.imageAdapter && !usesPythonMotionPreflight,
      requireTts: !options.speechAdapter,
    });
  }

  const ffmpegBin = options.ffmpegBin?.trim() || config.ffmpegBin;
  const ffprobeBin = options.ffprobeBin?.trim() || config.ffprobeBin;
  const allowSvgRasterize = options.allowSvgRasterize ?? config.videoAllowSvgRasterize;
  const svgRasterizer = options.svgRasterizer ?? rasterizeSvgFileToPng;
  // Preflight FFmpeg & FFprobe BEFORE spending paid image/TTS API calls
  if (!options.execRunner) {
    await defaultExecRunner(ffmpegBin, ["-version"], { timeoutMs: 10_000 });
    await defaultExecRunner(ffprobeBin, ["-version"], { timeoutMs: 10_000 });
  }

  const outputBaseDir = path.resolve(options.outputBaseDir ?? "output");
  const versionDir = resolveVersionVideoDir(
    outputBaseDir,
    runId,
    expectedDraftVersion,
    expectedReportVersion,
  );
  const lockKey = `${runId}@draft-${expectedDraftVersion}-report-${expectedReportVersion}`;
  const releaseLock = acquireRenderLock(versionDir, lockKey);

  const tempDir = path.join(versionDir, `.tmp-render-${process.pid}-${Date.now()}`);
  try {
    const mediaDir = path.join(versionDir, "media");
    const cacheMetaPath = path.join(mediaDir, "cache-meta.json");
    const mediaCache = loadMediaCache(cacheMetaPath);

    // Python Motion Engine composites AI scene images (e.g. 9Router GPT Image 2.5 / Gemini / ComfyUI) with camera motion & burned subtitles,
    // or falls back to procedural motion graphics when no image provider key is configured.
    const pythonMotion =
      effectiveMode === "live" && config.videoSceneProvider === "python"
        ? new PythonMotionAdapter({
            pythonBin: config.pythonBin,
            ffmpegBin,
            timeoutMs: config.pythonMotionTimeoutMs,
            execRunner: options.execRunner,
          })
        : undefined;
    const imageAdapter =
      options.imageAdapter ??
      (effectiveMode === "live" && (!pythonMotion || hasConfiguredImageProvider)
        ? createImageAdapter(config)
        : undefined);
    const speechAdapter = options.speechAdapter ?? createSpeechAdapter(config);
    const motionAdapter = effectiveMode === "live" && config.videoSceneProvider === "comfyui"
      ? new ComfyUiMediaAdapter(config)
      : undefined;
    const forceRegen = Boolean(options.forceRegenerateMedia);

    const scenes = initialSnapshot.draft!.scenes;
    const totalScenes = scenes.length;
    const sceneErrors: VideoRenderSceneError[] = [];

    const resolvedImages = new Map<
      string,
      { filePath: string; provider: string; model: string; mimeType: string }
    >();
    const resolvedAudio = new Map<
      string,
      { filePath: string; provider: string; model: string; voice: string; durationSec: number }
    >();

    const expectedImageProvider = imageAdapter ? imageAdapter.providerName : "mock";
    const expectedImageModel = imageAdapter ? imageAdapter.modelName : "mock-png-storyboard";

    for (let i = 0; i < scenes.length; i += 1) {
      const scene = scenes[i];
      await options.onProgress?.({
        stage: `Đang chuẩn bị ảnh cảnh ${scene.sceneId} (${i + 1}/${totalScenes})...`,
        sceneId: scene.sceneId,
        stepIndex: i + 1,
        totalSteps: totalScenes,
      });

      const visualCueHash = sha256Short(scene.visualCue, 12);
      const cachedImg = mediaCache.images[scene.sceneId];
      let imgEntry:
        | { filePath: string; provider: string; model: string; mimeType: string }
        | undefined;

      const isSafeCachedPath = (p: string, base: string): boolean => {
        try {
          assertPathWithinBaseDir(p, base);
          return true;
        } catch {
          return false;
        }
      };

      if (
        !forceRegen &&
        cachedImg &&
        cachedImg.draftVersion === expectedDraftVersion &&
        cachedImg.visualCueHash === visualCueHash &&
        cachedImg.provider === expectedImageProvider &&
        (cachedImg.model === expectedImageModel ||
          (allowSvgRasterize && cachedImg.model.includes("(svg-fallback)"))) &&
        cachedImg.mimeType !== "image/svg+xml" &&
        isSafeCachedPath(cachedImg.filePath, mediaDir)
      ) {
        const probeRaster = isUsableRasterFile(cachedImg.filePath);
        if (probeRaster.ok) {
          imgEntry = {
            filePath: cachedImg.filePath,
            provider: cachedImg.provider,
            model: cachedImg.model,
            mimeType: probeRaster.mimeType ?? cachedImg.mimeType,
          };
        }
      }

      if (!imgEntry && !forceRegen) {
        const snapVisual = [...initialSnapshot.generatedVisuals]
          .reverse()
          .find((v) => v.sceneId === scene.sceneId && !v.error && Boolean(v.filePath));
        if (
          snapVisual &&
          snapVisual.filePath &&
          snapVisual.provider === expectedImageProvider &&
          (expectedImageProvider !== "comfyui" || snapVisual.model === expectedImageModel) &&
          (!snapVisual.draftVersion || snapVisual.draftVersion === expectedDraftVersion) &&
          (!snapVisual.visualCueHash || snapVisual.visualCueHash === visualCueHash)
        ) {
          if (snapVisual.mimeType !== "image/svg+xml") {
            const snapRaster = isUsableRasterFile(snapVisual.filePath);
            if (snapRaster.ok) {
              try {
                const cachedCopyPath = path.join(
                  mediaDir,
                  "images",
                  `${scene.sceneId}${snapRaster.ext ?? ".png"}`,
                );
                writeFileAtomic(cachedCopyPath, fs.readFileSync(snapVisual.filePath));
                imgEntry = {
                  filePath: cachedCopyPath,
                  provider: snapVisual.provider,
                  model: snapVisual.model,
                  mimeType: snapRaster.mimeType ?? snapVisual.mimeType,
                };
              } catch {
                // Fall back to regenerating image if cached snapshot visual cannot be copied
              }
            }
          } else if (
            effectiveMode === "live" &&
            allowSvgRasterize &&
            fs.existsSync(snapVisual.filePath)
          ) {
            try {
              const pngPath = path.join(mediaDir, "images", `${scene.sceneId}.png`);
              await svgRasterizer(snapVisual.filePath, pngPath);
              const rasterCheck = isUsableRasterFile(pngPath);
              if (rasterCheck.ok) {
                imgEntry = {
                  filePath: pngPath,
                  provider: snapVisual.provider,
                  model: `${snapVisual.model} -> png`,
                  mimeType: "image/png",
                };
              }
            } catch {
              // Fall back to generating image if existing SVG cannot be rasterized
            }
          }
        }
      }

      let fatalLiveSvgError: string | undefined;
      if (!imgEntry) {
        try {
          if (imageAdapter) {
            const generated = await imageAdapter.generateSceneImage({
              brief: initialSnapshot.brief,
              scene,
              outputDir: mediaDir,
            });
            if (generated.mimeType === "image/svg+xml") {
              if (effectiveMode === "mock") {
                const pngBuf = createSimpleStoryboardPng(i, 1280, 720);
                const pngPath = path.join(mediaDir, "images", `${scene.sceneId}.png`);
                writeFileAtomic(pngPath, pngBuf);
                imgEntry = {
                  filePath: pngPath,
                  provider: "mock",
                  model: "mock-png-storyboard",
                  mimeType: "image/png",
                };
              } else if (allowSvgRasterize) {
                const pngPath = path.join(mediaDir, "images", `${scene.sceneId}.png`);
                try {
                  await svgRasterizer(generated.filePath, pngPath);
                } finally {
                  try {
                    fs.rmSync(generated.filePath, { force: true });
                  } catch {
                    // ignore cleanup
                  }
                }
                const rasterCheck = isUsableRasterFile(pngPath);
                if (!rasterCheck.ok) {
                  throw new Error(
                    `Không thể chuyển ảnh SVG cảnh ${scene.sceneId} sang PNG hợp lệ.`,
                  );
                }
                imgEntry = {
                  filePath: pngPath,
                  provider: generated.provider,
                  model: `${generated.model} -> png`,
                  mimeType: "image/png",
                };
              } else {
                try {
                  fs.rmSync(generated.filePath, { force: true });
                } catch {
                  // ignore cleanup
                }
                fatalLiveSvgError = `Ảnh cảnh ${scene.sceneId} hiện là SVG từ ${generated.model}; chế độ live yêu cầu ảnh raster PNG/JPEG/WebP để dựng MP4.`;
                throw new Error(fatalLiveSvgError);
              }
            } else {
              const rasterCheck = isUsableRasterFile(generated.filePath);
              if (!rasterCheck.ok) {
                throw new Error(
                  `File ảnh cảnh ${scene.sceneId} không hợp lệ hoặc không đọc được: ${generated.filePath}`,
                );
              }
              imgEntry = {
                filePath: generated.filePath,
                provider: generated.provider,
                model: generated.model,
                mimeType: rasterCheck.mimeType ?? generated.mimeType,
              };
            }
          } else {
            const pngBuf = createSimpleStoryboardPng(i, 1280, 720);
            const pngPath = path.join(mediaDir, "images", `${scene.sceneId}.png`);
            writeFileAtomic(pngPath, pngBuf);
            imgEntry = {
              filePath: pngPath,
              provider: "mock",
              model: "mock-png-storyboard",
              mimeType: "image/png",
            };
          }
        } catch (err) {
          sceneErrors.push({
            sceneId: scene.sceneId,
            stage: "image",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (imgEntry) {
        resolvedImages.set(scene.sceneId, imgEntry);
        mediaCache.images[scene.sceneId] = {
          draftVersion: expectedDraftVersion,
          visualCueHash,
          provider: imgEntry.provider,
          model: imgEntry.model,
          filePath: imgEntry.filePath,
          mimeType: imgEntry.mimeType,
        };
        writeJsonAtomic(cacheMetaPath, mediaCache);
      }

      await options.onProgress?.({
        stage: `Đang tạo lời đọc tiếng Việt cảnh ${scene.sceneId} (${i + 1}/${totalScenes})...`,
        sceneId: scene.sceneId,
        stepIndex: i + 1,
        totalSteps: totalScenes,
      });

      const narrationHash = sha256Short(scene.narration, 12);
      const cachedAudio = mediaCache.audio[scene.sceneId];
      if (fatalLiveSvgError) {
        // Fail fast so subsequent scenes don't burn paid TTS/image calls when live SVG fallback is active
        break;
      }

      let audioMeta:
        | { filePath: string; provider: string; model: string; voice: string; mimeType: string }
        | undefined;
      let audioFromCache = false;

      if (
        !forceRegen &&
        cachedAudio &&
        cachedAudio.draftVersion === expectedDraftVersion &&
        cachedAudio.narrationHash === narrationHash &&
        cachedAudio.provider === speechAdapter.providerName &&
        cachedAudio.model === speechAdapter.modelName &&
        cachedAudio.voice === speechAdapter.voiceName &&
        isSafeCachedPath(cachedAudio.filePath, mediaDir) &&
        isUsableAudioFile(cachedAudio.filePath)
      ) {
        audioMeta = {
          filePath: cachedAudio.filePath,
          provider: cachedAudio.provider,
          model: cachedAudio.model,
          voice: cachedAudio.voice,
          mimeType: cachedAudio.mimeType,
        };
        audioFromCache = true;
      }

      if (!audioMeta) {
        try {
          const generatedAudio = await speechAdapter.synthesizeSceneSpeech({
            scene,
            outputDir: mediaDir,
          });
          audioMeta = {
            filePath: generatedAudio.filePath,
            provider: generatedAudio.provider,
            model: generatedAudio.model,
            voice: generatedAudio.voice,
            mimeType: generatedAudio.mimeType,
          };
        } catch (err) {
          sceneErrors.push({
            sceneId: scene.sceneId,
            stage: "audio",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (audioMeta) {
        try {
          const audioProbe = await probeMedia(audioMeta.filePath, {
            ffprobeBin,
            execRunner: options.execRunner,
          });
          if (!audioProbe.hasAudio || audioProbe.durationSec <= 0) {
            throw new Error(
              `File audio cảnh ${scene.sceneId} không có track âm thanh hợp lệ (duration=${audioProbe.durationSec}s).`,
            );
          }
          // Only persist to mediaCache AFTER FFprobe verifies valid audio track & positive duration
          if (!audioFromCache) {
            mediaCache.audio[scene.sceneId] = {
              draftVersion: expectedDraftVersion,
              narrationHash,
              provider: audioMeta.provider,
              model: audioMeta.model,
              voice: audioMeta.voice,
              filePath: audioMeta.filePath,
              mimeType: audioMeta.mimeType,
            };
            writeJsonAtomic(cacheMetaPath, mediaCache);
          }
          resolvedAudio.set(scene.sceneId, {
            filePath: audioMeta.filePath,
            provider: audioMeta.provider,
            model: audioMeta.model,
            voice: audioMeta.voice,
            durationSec: audioProbe.durationSec,
          });
        } catch (err) {
          // Remove invalid/corrupt newly generated audio file so retries regenerate cleanly
          if (!audioFromCache) {
            try {
              fs.rmSync(audioMeta.filePath, { force: true });
            } catch {
              // ignore cleanup
            }
          } else {
            delete mediaCache.audio[scene.sceneId];
            writeJsonAtomic(cacheMetaPath, mediaCache);
          }
          sceneErrors.push({
            sceneId: scene.sceneId,
            stage: "probe",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const resolvedClips = new Map<string, SceneMotion>();
    if (pythonMotion && sceneErrors.length === 0) {
      const durations = scenes.map((sc) => Number(Math.max(0.25, resolvedAudio.get(sc.sceneId)!.durationSec).toFixed(3)));
      const totalVideoDurationSec = Number(durations.reduce((a, b) => a + b, 0).toFixed(3));
      let motionCursor = 0;
      for (const [index, scene] of scenes.entries()) {
        const dur = durations[index];
        const startSec = Number(motionCursor.toFixed(3));
        motionCursor = Number((motionCursor + dur).toFixed(3));
        await options.onProgress?.({
          stage: `Đang dựng chuyển động Python cảnh ${scene.sceneId} (${index + 1}/${totalScenes})...`,
          sceneId: scene.sceneId,
          stepIndex: index + 1,
          totalSteps: totalScenes,
        });
        const visualCueHash = sha256Short(scene.visualCue, 12);
        const sceneImg = resolvedImages.get(scene.sceneId);
        const sceneImagePath =
          sceneImg && sceneImg.provider !== "mock" && fs.existsSync(sceneImg.filePath)
            ? sceneImg.filePath
            : undefined;
        const imgKey = sceneImagePath ? `${sceneImg?.provider}:${sceneImg?.model}:${sha256Short(sceneImagePath, 8)}` : "no-img";
        const motionKey = `${sha256Short(scene.narration, 12)}:${dur}:${startSec}:${totalVideoDurationSec}:${imgKey}`;
        const expectedClipPath = path.join(mediaDir, "clips", `${scene.sceneId}.mp4`);
        const expectedPreviewPath = sceneImagePath ?? path.join(mediaDir, "images", `${scene.sceneId}.png`);
        const cached = mediaCache.clips[scene.sceneId];
        try {
          if (
            !forceRegen &&
            cached?.provider === "python" &&
            cached.model === pythonMotion.modelName &&
            cached.draftVersion === expectedDraftVersion &&
            cached.visualCueHash === visualCueHash &&
            cached.checkpoint === motionKey &&
            cached.filePath === expectedClipPath &&
            fs.existsSync(expectedClipPath) &&
            fs.existsSync(expectedPreviewPath)
          ) {
            resolvedClips.set(scene.sceneId, { provider: "python", model: cached.model, filePath: cached.filePath });
          } else {
            const outlineScene = initialSnapshot.outline?.scenes.find((s) => s.sceneId === scene.sceneId);
            const clip = await pythonMotion.generateSceneVideo({
              brief: initialSnapshot.brief,
              scene,
              sceneIndex: index,
              totalScenes,
              purpose: outlineScene?.purpose,
              keyPoints: outlineScene?.keyPoints,
              imagePath: sceneImagePath,
              audioPath: resolvedAudio.get(scene.sceneId)!.filePath,
              durationSec: dur,
              sceneStartSec: startSec,
              totalVideoDurationSec,
              subtitleCues: buildSceneSubtitleCues([
                { sceneId: scene.sceneId, narration: scene.narration, startSec, durationSec: dur },
              ]),
              outputDir: mediaDir,
            });
            const probe = await probeMedia(clip.filePath, { ffprobeBin, execRunner: options.execRunner });
            if (!probe.hasVideo || probe.durationSec <= 0) {
              throw new Error("Clip Python Motion thiếu hình hoặc thời lượng hợp lệ.");
            }
            resolvedClips.set(scene.sceneId, { provider: "python", model: clip.model, filePath: clip.filePath });
            mediaCache.clips[scene.sceneId] = {
              provider: "python",
              model: clip.model,
              filePath: clip.filePath,
              draftVersion: expectedDraftVersion,
              visualCueHash,
              checkpoint: motionKey,
            };
            writeJsonAtomic(cacheMetaPath, mediaCache);
          }
          if (!sceneImagePath && fs.existsSync(expectedPreviewPath)) {
            resolvedImages.set(scene.sceneId, {
              filePath: expectedPreviewPath,
              provider: "python",
              model: pythonMotion.modelName,
              mimeType: "image/png",
            });
          }
        } catch (err) {
          sceneErrors.push({ sceneId: scene.sceneId, stage: "motion", message: err instanceof Error ? err.message : String(err) });
          break;
        }
      }
    }
    if (motionAdapter && sceneErrors.length === 0) {
      for (const [index, scene] of scenes.entries()) {
        await options.onProgress?.({
          stage: `Đang tạo clip chuyển động cảnh ${scene.sceneId} (${index + 1}/${totalScenes})...`,
          sceneId: scene.sceneId,
          stepIndex: index + 1,
          totalSteps: totalScenes,
        });

        const visualCueHash = sha256Short(scene.visualCue, 12);
        const cached = mediaCache.clips[scene.sceneId];
        const probeClip = (filePath: string) => probeMedia(filePath, { ffprobeBin, execRunner: options.execRunner });
        try {
          if (!forceRegen && cached?.draftVersion === expectedDraftVersion && cached.visualCueHash === visualCueHash &&
              cached.provider === motionAdapter.providerName && cached.model === motionAdapter.motionModelName &&
              cached.checkpoint === motionAdapter.modelName && cached.filePath === path.join(mediaDir, "clips", scene.sceneId + ".mp4")) {
            const probe = await probeClip(cached.filePath).catch(() => undefined);
            if (probe?.hasVideo && probe.durationSec > 0) {
              resolvedClips.set(scene.sceneId, cached);
              continue;
            }
          }

          const clip = await motionAdapter.generateSceneVideo({ brief: initialSnapshot.brief, scene, outputDir: mediaDir });
          const probe = await probeClip(clip.filePath);
          if (!probe.hasVideo || probe.durationSec <= 0) throw new Error("Clip ComfyUI thiếu hình hoặc thời lượng hợp lệ.");
          resolvedClips.set(scene.sceneId, clip);
          mediaCache.clips[scene.sceneId] = { ...clip, draftVersion: expectedDraftVersion, visualCueHash, checkpoint: motionAdapter.modelName };
          writeJsonAtomic(cacheMetaPath, mediaCache);
        } catch (err) {
          sceneErrors.push({ sceneId: scene.sceneId, stage: "motion", message: err instanceof Error ? err.message : String(err) });
          break;
        }
      }
    }

    if (sceneErrors.length > 0) {
      const summary = sceneErrors
        .map((e) => `${e.sceneId} [${e.stage}]: ${e.message}`)
        .join("; ");
      throw new VideoRenderError(
        `Không thể chuẩn bị đủ tài nguyên dựng video: ${summary}`,
        sceneErrors,
      );
    }

    let cursorSec = 0;
    let totalPlannedSeconds = 0;
    const subtitleInputs = [];
    const renderInputs = [];
    const sceneManifestEntries: VideoSceneManifestEntry[] = [];

    for (const scene of scenes) {
      const img = resolvedImages.get(scene.sceneId)!;
      const aud = resolvedAudio.get(scene.sceneId)!;
      const motion = resolvedClips.get(scene.sceneId);
      const actualDurationSec = Number(Math.max(0.25, aud.durationSec).toFixed(3));
      const startSec = Number(cursorSec.toFixed(3));
      const endSec = Number((cursorSec + actualDurationSec).toFixed(3));
      cursorSec = endSec;
      totalPlannedSeconds += scene.seconds;

      subtitleInputs.push({
        sceneId: scene.sceneId,
        narration: scene.narration,
        startSec,
        durationSec: actualDurationSec,
      });
      renderInputs.push({
        sceneId: scene.sceneId,
        imagePath: img.filePath,
        clipPath: motion?.filePath,
        audioPath: aud.filePath,
        durationSec: actualDurationSec,
      });
      sceneManifestEntries.push({
        sceneId: scene.sceneId,
        plannedSeconds: scene.seconds,
        actualDurationSec,
        durationDeltaSec: Number((actualDurationSec - scene.seconds).toFixed(3)),
        startSec,
        endSec,
        imageProvider: img.provider,
        imageModel: img.model,
        imagePath: path.relative(versionDir, img.filePath).replace(/\\/g, "/"),
        motion: motion && {
          provider: motion.provider,
          model: motion.model,
          filePath: path.relative(versionDir, motion.filePath).replace(/\\/g, "/"),
        },
        audioProvider: aud.provider,
        ttsModel: aud.model,
        ttsVoice: aud.voice,
        audioPath: path.relative(versionDir, aud.filePath).replace(/\\/g, "/"),
      });
    }

    ensureDir(tempDir);
    const srtContent = renderSrt(buildSceneSubtitleCues(subtitleInputs));

    const tempVideoPath = path.join(tempDir, "video.mp4");
    const outputProbe = await renderScenesWithFfmpeg({
      scenes: renderInputs,
      tempDir,
      outVideoPath: tempVideoPath,
      ffmpegBin,
      ffprobeBin,
      execRunner: options.execRunner,
      onSceneProgress: (sceneId, idx, total) => {
        void Promise.resolve(
          options.onProgress?.({
            stage: `Đang mã hóa video cảnh ${sceneId} (${idx}/${total})...`,
            sceneId,
            stepIndex: idx,
            totalSteps: total,
          }),
        ).catch(() => {
          // Swallow async progress listener failures so Node 24 never sees unhandledRejection
        });
      },
    });

    // Re-check approval & versions RIGHT BEFORE publishing output files!
    const latestSnapshot = store.load(runId);
    assertExportEligible(latestSnapshot);
    if (
      latestSnapshot.draft?.version !== expectedDraftVersion ||
      latestSnapshot.report?.reportVersion !== expectedReportVersion ||
      latestSnapshot.finalApproval?.draftVersion !== expectedDraftVersion ||
      latestSnapshot.finalApproval?.reportVersion !== expectedReportVersion ||
      latestSnapshot.finalApproval?.approvedAt !== expectedApprovedAt
    ) {
      throw new Error(
        `Phiên ${runId} đã thay đổi bản nháp hoặc hiệu lực duyệt cuối trong lúc dựng video (dự kiến draft v${expectedDraftVersion}/report v${expectedReportVersion}, hiện tại draft v${latestSnapshot.draft?.version ?? 0}/report v${latestSnapshot.report?.reportVersion ?? 0}). Hủy công bố video cũ.`,
      );
    }

    const finalVideoPath = path.join(versionDir, "video.mp4");
    const finalSrtPath = path.join(versionDir, "subtitles.srt");
    const finalManifestPath = path.join(versionDir, "video-manifest.json");

    // Validate VideoManifestSchema BEFORE overwriting previously published video.mp4 / subtitles.srt!
    const totalActualDurationSec = Number(outputProbe.durationSec.toFixed(3));
    const manifest: VideoManifest = VideoManifestSchema.parse({
      runId,
      draftVersion: expectedDraftVersion,
      reportVersion: expectedReportVersion,
      renderer: "ffmpeg",
      mode: effectiveMode,
      resolution: "1920x1080",
      fps: 30,
      imageProvider: sceneManifestEntries[0]?.imageProvider ?? expectedImageProvider,
      imageModel: sceneManifestEntries[0]?.imageModel ?? expectedImageModel,
      ttsModel: speechAdapter.modelName,
      ttsVoice: speechAdapter.voiceName,
      totalPlannedSeconds,
      totalActualDurationSec,
      durationDeltaSec: Number((totalActualDurationSec - totalPlannedSeconds).toFixed(3)),
      createdAt: new Date().toISOString(),
      files: {
        video: finalVideoPath,
        subtitles: finalSrtPath,
        manifest: finalManifestPath,
      },
      probe: outputProbe,
      scenes: sceneManifestEntries,
    });

    fs.renameSync(tempVideoPath, finalVideoPath);
    writeFileAtomic(finalSrtPath, srtContent);
    writeJsonAtomic(finalManifestPath, manifest);

    store.appendEvent(
      latestSnapshot,
      "video_rendered",
      `Đã dựng video MP4 (${manifest.totalActualDurationSec}s, ${manifest.scenes.length} cảnh) cho draft v${expectedDraftVersion}/report v${expectedReportVersion}.`,
      {
        video: finalVideoPath,
        subtitles: finalSrtPath,
        manifest: finalManifestPath,
        draftVersion: expectedDraftVersion,
        reportVersion: expectedReportVersion,
      },
    );
    store.save(latestSnapshot);

    return manifest;
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
    releaseLock();
  }
}
