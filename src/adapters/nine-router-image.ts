import type { HarnessConfig } from "../config.ts";
import type { GeneratedVisual } from "../contracts.ts";
import { buildGeminiVisualPrompt } from "../prompts/visual.ts";
import { writeFileAtomic } from "../utils/fs.ts";
import { redactSecret } from "../utils/text.ts";
import {
  resolveSafeSceneImagePath,
  type ImageAdapter,
  type SceneVisualRequest,
} from "./gemini-image.ts";

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const DEFAULT_IMAGE_SIZE = "1792x1024";

export function resolveNineRouterEndpoint(baseUrl: string, endpointPath: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`NINEROUTER_URL không hợp lệ: "${baseUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`NINEROUTER_URL chỉ hỗ trợ http:// hoặc https://: "${baseUrl}"`);
  }
  const cleanPath = endpointPath.trim().replace(/^\/+/, "").replace(/^v1\//i, "");
  return `${cleaned}/v1/${cleanPath}`;
}

export function detectRasterImageType(
  buffer: Buffer,
): { mimeType: string; ext: string } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer.length > MAX_IMAGE_BYTES) {
    return null;
  }
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: ".png" };
  }
  // JPEG signature: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: ".jpg" };
  }
  // WebP signature: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mimeType: "image/webp", ext: ".webp" };
  }
  return null;
}

interface NineRouterImageResponse {
  data?: Array<{
    b64_json?: string;
    url?: string;
    revised_prompt?: string;
  }>;
  error?: { message?: string };
}

/**
 * Generates 16:9 scene storyboard illustrations via a 9Router OpenAI-compatible image endpoint.
 */
export class NineRouterImageAdapter implements ImageAdapter {
  readonly providerName = "9router" as const;
  readonly modelName: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly size: string;

  constructor(
    config: Pick<
      HarnessConfig,
      "nineRouterApiKey" | "nineRouterUrl" | "nineRouterImageModel" | "nineRouterTimeoutMs"
    >,
    fetchImpl: typeof fetch = fetch,
    options: { size?: string } = {},
  ) {
    this.apiKey = config.nineRouterApiKey.trim();
    this.baseUrl = config.nineRouterUrl.trim().replace(/\/+$/, "");
    this.modelName = config.nineRouterImageModel.trim();
    this.timeoutMs =
      Number.isFinite(config.nineRouterTimeoutMs) && config.nineRouterTimeoutMs > 0
        ? config.nineRouterTimeoutMs
        : 60_000;
    this.fetchImpl = fetchImpl;
    this.size = options.size?.trim() || DEFAULT_IMAGE_SIZE;
  }

  async generateSceneImage(request: SceneVisualRequest): Promise<GeneratedVisual> {
    const { prompt } = buildGeminiVisualPrompt({
      brief: request.brief,
      scene: request.scene,
    });
    const endpoint = resolveNineRouterEndpoint(this.baseUrl, "images/generations");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelName,
          prompt,
          n: 1,
          size: this.size,
          response_format: "b64_json",
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = redactSecret(await response.text().catch(() => ""), this.apiKey);
        throw new Error(
          `9Router Image API lỗi HTTP ${response.status} tại cảnh ${request.scene.sceneId}: ${text.slice(0, 240)}`,
        );
      }

      let payload: NineRouterImageResponse;
      try {
        const rawJson = (await response.json()) as unknown;
        if (!rawJson || typeof rawJson !== "object") {
          throw new Error("JSON payload rỗng hoặc không phải object");
        }
        payload = rawJson as NineRouterImageResponse;
      } catch (parseErr) {
        throw new Error(
          `9Router Image API trả về JSON không hợp lệ tại cảnh ${request.scene.sceneId}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        );
      }

      if (payload.error?.message) {
        throw new Error(
          `9Router Image API báo lỗi tại cảnh ${request.scene.sceneId}: ${redactSecret(payload.error.message, this.apiKey)}`,
        );
      }

      const first = payload.data?.[0];
      const rawB64 = first?.b64_json?.trim();
      if (!rawB64) {
        if (first?.url) {
          throw new Error(
            `9Router Image API chỉ trả về URL ngoài thay vì b64_json tại cảnh ${request.scene.sceneId} (chỉ chấp nhận b64_json cục bộ để đảm bảo an toàn).`,
          );
        }
        throw new Error(
          `9Router Image API không trả về dữ liệu ảnh (data[0].b64_json trống) tại cảnh ${request.scene.sceneId}.`,
        );
      }

      const strippedB64 = rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
      const buffer = Buffer.from(strippedB64, "base64");
      if (buffer.length > MAX_IMAGE_BYTES) {
        throw new Error(
          `Ảnh từ 9Router vượt quá giới hạn kích thước (${buffer.length} bytes) tại cảnh ${request.scene.sceneId}.`,
        );
      }
      const detected = detectRasterImageType(buffer);
      if (!detected) {
        throw new Error(
          `Dữ liệu ảnh từ 9Router không phải PNG/JPEG/WebP hợp lệ tại cảnh ${request.scene.sceneId}.`,
        );
      }

      const filePath = resolveSafeSceneImagePath(
        request.outputDir,
        request.scene.sceneId,
        detected.ext,
      );
      writeFileAtomic(filePath, buffer);

      return {
        sceneId: request.scene.sceneId,
        prompt,
        provider: "9router",
        model: this.modelName,
        filePath,
        mimeType: detected.mimeType,
        createdAt: new Date().toISOString(),
      };
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new Error(
          `9Router Image API vượt quá thời gian chờ (${this.timeoutMs}ms) tại cảnh ${request.scene.sceneId}.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
