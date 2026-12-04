import { randomInt } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { normalizeComfyUiUrl, type HarnessConfig } from "../config.ts";
import type { GeneratedVisual } from "../contracts.ts";
import { assertPathWithinBaseDir, writeFileAtomic } from "../utils/fs.ts";
import { resolveSafeSceneImagePath, type ImageAdapter, type SceneVisualRequest } from "./gemini-image.ts";

type ComfyUiConfig = Pick<HarnessConfig, "comfyUiUrl" | "comfyUiCheckpoint" | "comfyUiMotionModel" | "comfyUiTimeoutMs">;
type MediaKind = "image" | "video";

const jobSchema = z.object({ prompt_id: z.uuid() });
const recordsSchema = z.record(z.string(), z.unknown());
const outputSchema = z.object({
  filename: z.string().min(1),
  subfolder: z.string(),
  type: z.literal("output"),
});
const historySchema = z.object({
  status: z.object({
    status_str: z.string(),
    completed: z.boolean(),
    messages: z.array(z.tuple([z.string(), z.unknown()])).default([]),
  }),
  outputs: z.record(z.string(), z.object({
    images: z.array(outputSchema).optional(),
    gifs: z.array(outputSchema).optional(),
  })),
});

function buildWorkflow(text: string, checkpoint: string, motionModel?: string) {
  const motion = Boolean(motionModel);
  return {
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
    "6": { class_type: "CLIPTextEncode", inputs: { text, clip: ["4", 1] } },
    "7": { class_type: "CLIPTextEncode", inputs: { text: "text, watermark, blurry, low quality, deformed", clip: ["4", 1] } },
    "5": {
      class_type: "EmptyLatentImage",
      inputs: motion ? { width: 384, height: 256, batch_size: 16 } : { width: 512, height: 384, batch_size: 1 },
    },
    "3": {
      class_type: "KSampler",
      inputs: {
        model: [motion ? "10" : "4", 0], positive: ["6", 0], negative: ["7", 0],
        latent_image: ["5", 0], seed: randomInt(2 ** 32), steps: motion ? 4 : 18, cfg: motion ? 1 : 6,
        sampler_name: "euler", scheduler: motion ? "sgm_uniform" : "normal", denoise: 1,
      },
    },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    ...(motion ? {
      "10": {
        class_type: "ADE_AnimateDiffLoaderGen1",
        inputs: { model: ["4", 0], model_name: motionModel, beta_schedule: "sqrt_linear (AnimateDiff)" },
      },
      "11": {
        class_type: "VHS_VideoCombine",
        inputs: {
          images: ["8", 0], frame_rate: 8, loop_count: 0, filename_prefix: "Harness/Video", format: "video/h264-mp4",
          pix_fmt: "yuv420p", crf: 19, save_metadata: false, pingpong: false, save_output: true,
        },
      },
    } : {
      "11": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "Harness/Image" } },
    }),
  };
}

function hasPngSignature(bytes: Buffer): boolean {
  return bytes.length >= 45 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"));
}

function hasMp4Boxes(bytes: Buffer): boolean {
  const required = new Set(["moov", "mdat"]);
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (size < 8 || offset + size > bytes.length || (offset === 0 && type !== "ftyp")) return false;
    required.delete(type);
    offset += size;
  }
  return offset === bytes.length && required.size === 0;
}

function isSafeOutputName(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && !/[\\/:\x00-\x1f]/.test(name);
}

export class ComfyUiMediaAdapter implements ImageAdapter {
  readonly providerName = "comfyui" as const;
  readonly modelName: string;
  readonly motionModelName: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ComfyUiConfig, fetchImpl: typeof fetch = fetch) {
    try {
      this.baseUrl = normalizeComfyUiUrl(config.comfyUiUrl);
    } catch (error) {
      throw new Error("ComfyUI cần địa chỉ HTTP loopback.", { cause: error });
    }
    this.modelName = config.comfyUiCheckpoint;
    this.motionModelName = config.comfyUiMotionModel;
    this.timeoutMs = config.comfyUiTimeoutMs;
    this.fetchImpl = fetchImpl;
  }

  private async call(endpoint: string, signal: AbortSignal, init?: RequestInit): Promise<Response> {
    const response = await this.fetchImpl(this.baseUrl + endpoint, { ...init, signal, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) throw new Error("ComfyUI trả về HTTP redirect.");
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`ComfyUI ${endpoint} lỗi HTTP ${response.status}: ${detail.slice(0, 1200)}`);
    }
    return response;
  }

  private async generate(cue: string, kind: MediaKind): Promise<Buffer> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const prompt = buildWorkflow(cue, this.modelName, kind === "video" ? this.motionModelName : undefined);
      const queued = await this.call("/prompt", signal, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const job = jobSchema.safeParse(await queued.json());
      if (!job.success) throw new Error("ComfyUI trả về prompt_id không hợp lệ.");
      const jobId = job.data.prompt_id;
      let output: z.infer<typeof outputSchema> | undefined;
      while (!output) {
        const response = await this.call("/history/" + jobId, signal);
        const records = recordsSchema.parse(await response.json());
        if (records?.[jobId]) {
          const history = historySchema.parse(records[jobId]);
          if (!history.status.completed || history.status.status_str !== "success") {
            const failure = history.status.messages.find(([name]) => name === "execution_error" || name === "execution_interrupted");
            throw new Error("ComfyUI " + (failure ? JSON.stringify(failure).slice(0, 1200) : history.status.status_str));
          }
          const result = history.outputs["11"];
          output = (kind === "video" ? result?.gifs : result?.images)?.[0];
          if (!output) throw new Error("ComfyUI hoàn thành nhưng thiếu file đầu ra.");
        } else {
          await delay(1000, undefined, { signal });
        }
      }
      if (!isSafeOutputName(output.filename) || !output.filename.endsWith(kind === "video" ? ".mp4" : ".png")) {
        throw new Error("ComfyUI trả về filename không hợp lệ.");
      }
      if (output.subfolder && !output.subfolder.split("/").every(isSafeOutputName)) {
        throw new Error("ComfyUI trả về subfolder không hợp lệ.");
      }
      const query = new URLSearchParams({ filename: output.filename, subfolder: output.subfolder, type: output.type });
      const download = await this.call("/view?" + query, signal);
      const bytes = Buffer.from(await download.arrayBuffer());
      if (!(kind === "video" ? hasMp4Boxes(bytes) : hasPngSignature(bytes))) {
        throw new Error("ComfyUI trả về file không hợp lệ.");
      }
      return bytes;
    } catch (error) {
      if (signal.aborted) throw new Error(`ComfyUI vượt quá thời gian chờ (${this.timeoutMs}ms).`, { cause: error });
      if (error instanceof TypeError && error.message === "fetch failed") {
        throw new Error(`Không kết nối được ComfyUI tại ${this.baseUrl}. Hãy khởi động ComfyUI rồi thử lại.`, { cause: error });
      }
      throw error;
    }
  }

  async generateSceneImage({ scene, outputDir }: SceneVisualRequest): Promise<GeneratedVisual> {
    const filePath = resolveSafeSceneImagePath(outputDir, scene.sceneId, ".png");
    writeFileAtomic(filePath, await this.generate(scene.visualCue, "image"));
    return {
      sceneId: scene.sceneId,
      prompt: scene.visualCue,
      provider: this.providerName,
      model: this.modelName,
      filePath,
      mimeType: "image/png",
      createdAt: new Date().toISOString(),
    };
  }

  async generateSceneVideo({ scene, outputDir }: SceneVisualRequest): Promise<{ filePath: string; provider: "comfyui"; model: string }> {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(scene.sceneId)) throw new Error("sceneId không hợp lệ cho tên file video.");
    const filePath = assertPathWithinBaseDir(scene.sceneId + ".mp4", path.resolve(outputDir, "clips"));
    writeFileAtomic(filePath, await this.generate(scene.visualCue, "video"));
    return { filePath, provider: this.providerName, model: this.motionModelName };
  }
}
