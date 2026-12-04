import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CreatorBrief, DraftScene } from "../contracts.ts";
import { ensureDir, writeJsonAtomic } from "../utils/fs.ts";
import { defaultExecRunner, type ProcessExecRunner } from "../video/renderer.ts";
import type { SubtitleCue } from "../video/subtitles.ts";

const SAFE_SCENE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "python-motion-render.py",
);

export const PYTHON_MOTION_ENGINE_VERSION = "python-motion-v1";

export interface PythonMotionSceneRequest {
  brief: CreatorBrief;
  scene: DraftScene;
  sceneIndex: number;
  totalScenes: number;
  purpose?: string;
  keyPoints?: string[];
  imagePath?: string;
  audioPath: string;
  durationSec: number;
  sceneStartSec: number;
  totalVideoDurationSec: number;
  subtitleCues: SubtitleCue[];
  outputDir: string;
}

export interface PythonMotionSceneResult {
  sceneId: string;
  provider: "python";
  model: string;
  filePath: string;
  previewImagePath: string;
  mimeType: "video/mp4";
  createdAt: string;
}

export interface PythonMotionAdapterConfig {
  pythonBin: string;
  ffmpegBin: string;
  timeoutMs: number;
  scriptPath?: string;
  execRunner?: ProcessExecRunner;
}

export class PythonMotionAdapter {
  readonly providerName = "python" as const;
  readonly modelName = PYTHON_MOTION_ENGINE_VERSION;
  readonly motionModelName = PYTHON_MOTION_ENGINE_VERSION;
  private readonly pythonBin: string;
  private readonly ffmpegBin: string;
  private readonly timeoutMs: number;
  private readonly scriptPath: string;
  private readonly execRunner: ProcessExecRunner;

  constructor(config: PythonMotionAdapterConfig) {
    this.pythonBin = config.pythonBin.trim() || "python";
    this.ffmpegBin = config.ffmpegBin.trim() || "ffmpeg";
    this.timeoutMs = Math.max(15_000, config.timeoutMs || 180_000);
    this.scriptPath = config.scriptPath ?? DEFAULT_SCRIPT_PATH;
    this.execRunner = config.execRunner ?? defaultExecRunner;
  }

  async generateSceneVideo(req: PythonMotionSceneRequest): Promise<PythonMotionSceneResult> {
    if (!SAFE_SCENE_ID_RE.test(req.scene.sceneId)) {
      throw new Error(`sceneId không hợp lệ cho Python Motion Engine: ${req.scene.sceneId}`);
    }
    if (!fs.existsSync(this.scriptPath)) {
      throw new Error(`Không tìm thấy script dựng chuyển động Python: ${this.scriptPath}`);
    }

    const clipsDir = path.join(req.outputDir, "clips");
    const imagesDir = path.join(req.outputDir, "images");
    ensureDir(clipsDir);
    ensureDir(imagesDir);

    const outClipPath = path.join(clipsDir, `${req.scene.sceneId}.mp4`);
    const previewImagePath = req.imagePath
      ? req.imagePath
      : path.join(imagesDir, `${req.scene.sceneId}.png`);
    const tmpSpecDir = fs.mkdtempSync(path.join(os.tmpdir(), "ysh-pymotion-"));
    const specPath = path.join(tmpSpecDir, `${req.scene.sceneId}.json`);

    try {
      const spec = {
        sceneId: req.scene.sceneId,
        sceneIndex: req.sceneIndex,
        totalScenes: req.totalScenes,
        topic: req.brief.topic,
        heading: req.purpose?.trim() || req.brief.topic,
        purpose: req.purpose?.trim() || "",
        keyPoints: req.keyPoints ?? [],
        narration: req.scene.narration,
        visualCue: req.scene.visualCue,
        imagePath: req.imagePath ?? null,
        audioPath: req.audioPath,
        durationSec: req.durationSec,
        sceneStartSec: req.sceneStartSec,
        totalVideoDurationSec: req.totalVideoDurationSec,
        subtitleCues: req.subtitleCues,
      };
      writeJsonAtomic(specPath, spec);

      const pyArgs = [
        this.scriptPath,
        "--spec",
        specPath,
        "--out",
        outClipPath,
        "--ffmpeg",
        this.ffmpegBin,
      ];
      if (!req.imagePath) {
        pyArgs.push("--preview", previewImagePath);
      }

      await this.execRunner(this.pythonBin, pyArgs, { timeoutMs: this.timeoutMs });

      if (!fs.existsSync(outClipPath)) {
        throw new Error(`Python Motion Engine không tạo được clip cảnh ${req.scene.sceneId}.`);
      }

      return {
        sceneId: req.scene.sceneId,
        provider: "python",
        model: this.modelName,
        filePath: outClipPath,
        previewImagePath,
        mimeType: "video/mp4",
        createdAt: new Date().toISOString(),
      };
    } finally {
      try {
        fs.rmSync(tmpSpecDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors
      }
    }
  }
}
