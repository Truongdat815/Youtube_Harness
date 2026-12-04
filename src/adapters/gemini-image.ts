import path from "node:path";
import { isConfiguredSecret, type HarnessConfig } from "../config.ts";
import type { CreatorBrief, DraftScene, GeneratedVisual } from "../contracts.ts";
import { buildGeminiSvgStoryboardPrompt, buildGeminiVisualPrompt } from "../prompts/visual.ts";
import { assertPathWithinBaseDir, ensureDir, writeFileAtomic } from "../utils/fs.ts";
import { redactSecret } from "../utils/text.ts";

import { NineRouterImageAdapter } from "./nine-router-image.ts";
import { ComfyUiMediaAdapter } from "./comfyui.ts";

const SAFE_SCENE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_FREE_SVG_FALLBACK_MODEL = "gemini-2.5-flash";

export function resolveSafeSceneImagePath(outputDir: string, sceneId: string, ext: string): string {
  if (!SAFE_SCENE_ID_REGEX.test(sceneId)) {
    throw new Error(`sceneId không hợp lệ cho tên file ảnh: ${sceneId}`);
  }
  const imagesDir = path.resolve(outputDir, "images");
  ensureDir(imagesDir);
  return assertPathWithinBaseDir(`${sceneId}${ext}`, imagesDir);
}

export interface SceneVisualRequest {
  brief: CreatorBrief;
  scene: DraftScene;
  outputDir: string;
}

export interface ImageAdapter {
  readonly providerName: "gemini" | "9router" | "comfyui" | "mock";
  readonly modelName: string;
  generateSceneImage(request: SceneVisualRequest): Promise<GeneratedVisual>;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapLines(text: string, maxChars = 58): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    if ((current + " " + w).trim().length > maxChars) {
      if (current) lines.push(current.trim());
      current = w;
    } else {
      current = (current + " " + w).trim();
    }
  }
  if (current) lines.push(current.trim());
  return lines.slice(0, 6);
}

export class MockImageAdapter implements ImageAdapter {
  readonly providerName = "mock" as const;
  readonly modelName = "mock-gemini-storyboard";

  async generateSceneImage(request: SceneVisualRequest): Promise<GeneratedVisual> {
    const { prompt } = buildGeminiVisualPrompt({
      brief: request.brief,
      scene: request.scene,
    });
    const filePath = resolveSafeSceneImagePath(request.outputDir, request.scene.sceneId, ".svg");
    const cueLines = wrapLines(request.scene.visualCue, 64);

    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">`,
      `  <defs>`,
      `    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">`,
      `      <stop offset="0%" stop-color="#0f172a"/>`,
      `      <stop offset="100%" stop-color="#1d4ed8"/>`,
      `    </linearGradient>`,
      `  </defs>`,
      `  <rect width="1280" height="720" fill="url(#bg)"/>`,
      `  <rect x="48" y="48" width="1184" height="624" rx="24" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.25)" stroke-width="2"/>`,
      `  <text x="96" y="130" fill="#93c5fd" font-family="Arial, sans-serif" font-size="28" font-weight="bold">SCENE ${escapeXml(request.scene.sceneId)} · ${request.scene.seconds}s · STORYBOARD MOCK</text>`,
      `  <text x="96" y="195" fill="#ffffff" font-family="Arial, sans-serif" font-size="38" font-weight="bold">${escapeXml(request.brief.topic.slice(0, 62))}</text>`,
      ...cueLines.map(
        (line, idx) =>
          `  <text x="96" y="${290 + idx * 46}" fill="#e2e8f0" font-family="Arial, sans-serif" font-size="28">${escapeXml(line)}</text>`,
      ),
      `</svg>`,
    ].join("\n");

    writeFileAtomic(filePath, svg);
    return {
      sceneId: request.scene.sceneId,
      prompt,
      provider: "mock",
      model: this.modelName,
      filePath,
      mimeType: "image/svg+xml",
      createdAt: new Date().toISOString(),
    };
  }
}

interface GeminiGenerateContentResponse {
  promptFeedback?: {
    blockReason?: string;
  };
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{
        text?: string;
        inlineData?: {
          mimeType?: string;
          data?: string;
        };
        inline_data?: {
          mime_type?: string;
          data?: string;
        };
      }>;
    };
  }>;
  error?: { message?: string };
}

interface ImagenPredictResponse {
  predictions?: Array<{
    bytesBase64Encoded?: string;
    mimeType?: string;
  }>;
  error?: { message?: string };
}

export function extensionFromMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("svg")) return ".svg";
  if (lower.includes("jpeg") || lower.includes("jpg")) return ".jpg";
  if (lower.includes("webp")) return ".webp";
  return ".png";
}

function isRasterImageModelName(modelName: string): boolean {
  const lower = modelName.toLowerCase();
  return lower.startsWith("imagen") || lower.includes("image");
}

export function extractAndSanitizeSvg(rawText: string): string {
  const match = rawText.match(/<svg\b[\s\S]*?<\/svg>/i);
  if (!match) {
    throw new Error("Gemini SVG fallback không trả về khối <svg>...</svg> hợp lệ.");
  }

  let svg = match[0];

  // Strip dangerous / CSP-disallowed container elements and external media tags
  svg = svg.replace(/<(script|style|foreignObject|iframe|object|embed|audio|video)\b[\s\S]*?<\/\1>/gi, "");
  svg = svg.replace(/<(script|style|foreignObject|iframe|object|embed|audio|video|image)\b[^>]*\/?>/gi, "");

  // Strip inline event handlers (onload, onclick, etc.)
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // Strip inline style="..." attributes (blocked by CSP default-src 'none'; sandbox)
  svg = svg.replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");

  // Allow only safe internal fragment references (#id) in href / xlink:href
  svg = svg.replace(
    /\s+(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (full, dbl: string | undefined, sgl: string | undefined) => {
      const val = (dbl ?? sgl ?? "").trim();
      if (/^#[a-zA-Z0-9_-]+$/.test(val)) {
        return full;
      }
      return "";
    },
  );

  // Strip any remaining javascript: or external url(...) inside presentation attributes
  svg = svg.replace(/url\(\s*['"]?\s*(?:https?:|data:|javascript:)[^)]*\)/gi, "none");

  // Ensure root <svg> has required xmlns and 16:9 viewBox
  svg = svg.replace(/^<svg\b([^>]*)>/i, (_open, attrs: string) => {
    let nextAttrs = attrs;
    if (!/\bxmlns\s*=/i.test(nextAttrs)) {
      nextAttrs += ' xmlns="http://www.w3.org/2000/svg"';
    }
    if (!/\bviewBox\s*=/i.test(nextAttrs)) {
      nextAttrs += ' viewBox="0 0 1280 720"';
    }
    if (!/\bwidth\s*=/i.test(nextAttrs)) {
      nextAttrs += ' width="1280"';
    }
    if (!/\bheight\s*=/i.test(nextAttrs)) {
      nextAttrs += ' height="720"';
    }
    return `<svg${nextAttrs}>`;
  });

  if (!/<(?:rect|circle|ellipse|path|polygon|polyline|line|text|g)\b/i.test(svg)) {
    throw new Error("Gemini SVG fallback trả về SVG rỗng (không có hình vẽ).");
  }

  return svg.trim();
}

class GeminiImageHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "GeminiImageHttpError";
    this.status = status;
  }
}

const MAX_GEMINI_IMAGE_BYTES = 25 * 1024 * 1024;

function detectGeminiRasterHeader(buffer: Buffer): { mimeType: string } | null {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_GEMINI_IMAGE_BYTES) {
    return null;
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: "image/png" };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: "image/jpeg" };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mimeType: "image/webp" };
  }
  return null;
}

export class GeminiImageAdapter implements ImageAdapter {
  readonly providerName = "gemini" as const;
  readonly modelName: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly svgFallbackModel: string;
  private rasterQuotaExhausted = false;

  constructor(
    config: Pick<HarnessConfig, "geminiApiKey" | "geminiImageModel" | "geminiBaseUrl" | "geminiTimeoutMs">,
    fetchImpl: typeof fetch = fetch,
    svgFallbackModel = DEFAULT_FREE_SVG_FALLBACK_MODEL,
  ) {
    this.apiKey = config.geminiApiKey;
    this.modelName = config.geminiImageModel.trim().replace(/^models\//i, "");
    const normalizedBase = config.geminiBaseUrl.trim().replace(/\/+$/, "");
    let parsedBase: URL;
    try {
      parsedBase = new URL(normalizedBase);
    } catch {
      throw new Error(`GEMINI_BASE_URL không hợp lệ: "${config.geminiBaseUrl}"`);
    }
    if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
      throw new Error(`GEMINI_BASE_URL chỉ hỗ trợ http:// hoặc https://: "${config.geminiBaseUrl}"`);
    }
    this.baseUrl = normalizedBase;
    this.timeoutMs =
      Number.isFinite(config.geminiTimeoutMs) && config.geminiTimeoutMs > 0
        ? config.geminiTimeoutMs
        : 60_000;
    this.fetchImpl = fetchImpl;
    this.svgFallbackModel = svgFallbackModel.trim().replace(/^models\//i, "");
  }

  private async requestRasterImageBytes(prompt: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      if (this.modelName.toLowerCase().startsWith("imagen")) {
        const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.modelName)}:predict`;
        const response = await this.fetchImpl(endpoint, {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": this.apiKey,
          },
          body: JSON.stringify({
            instances: [{ prompt }],
            parameters: { sampleCount: 1, aspectRatio: "16:9" },
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const text = redactSecret(await response.text().catch(() => ""), this.apiKey);
          throw new GeminiImageHttpError(
            response.status,
            `Gemini Imagen API lỗi HTTP ${response.status}: ${text.slice(0, 240)}`,
          );
        }
        let data: ImagenPredictResponse;
        try {
          const rawJson = (await response.json()) as unknown;
          if (!rawJson || typeof rawJson !== "object") {
            throw new Error("JSON payload rỗng hoặc không phải object");
          }
          data = rawJson as ImagenPredictResponse;
        } catch (parseErr) {
          throw new Error(
            `Gemini Imagen API trả về dữ liệu không phải JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
          );
        }
        const pred = data.predictions?.[0];
        const b64 = pred?.bytesBase64Encoded?.trim();
        if (!b64) {
          throw new Error("Gemini Imagen API không trả dữ liệu ảnh base64.");
        }
        const buffer = Buffer.from(b64, "base64");
        const detected = detectGeminiRasterHeader(buffer);
        if (!detected) {
          throw new Error("Gemini Imagen API trả dữ liệu ảnh base64 rỗng/không hợp lệ.");
        }
        return {
          buffer,
          mimeType: detected.mimeType,
        };
      }

      const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.modelName)}:generateContent`;
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = redactSecret(await response.text().catch(() => ""), this.apiKey);
        throw new GeminiImageHttpError(
          response.status,
          `Gemini Image API lỗi HTTP ${response.status}: ${text.slice(0, 240)}`,
        );
      }

      let data: GeminiGenerateContentResponse;
      try {
        const rawJson = (await response.json()) as unknown;
        if (!rawJson || typeof rawJson !== "object") {
          throw new Error("JSON payload rỗng hoặc không phải object");
        }
        data = rawJson as GeminiGenerateContentResponse;
      } catch (parseErr) {
        throw new Error(
          `Gemini Image API trả về dữ liệu không phải JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        );
      }

      for (const candidate of data.candidates ?? []) {
        for (const part of candidate.content?.parts ?? []) {
          const inlineData = part.inlineData;
          const inlineSnake = part.inline_data;
          const b64 = (inlineData?.data ?? inlineSnake?.data ?? "").trim();
          const mime = (inlineData?.mimeType ?? inlineSnake?.mime_type ?? "image/png").trim().toLowerCase();
          if (!b64 || mime.includes("svg")) continue;
          if (!mime || mime.startsWith("image/")) {
            const buffer = Buffer.from(b64, "base64");
            const detected = detectGeminiRasterHeader(buffer);
            if (detected) {
              return { buffer, mimeType: detected.mimeType };
            }
          }
        }
      }

      const blockReason = data.promptFeedback?.blockReason;
      const finishReason = data.candidates?.[0]?.finishReason;
      const reasonDetail = redactSecret(
        data.error?.message ??
          (blockReason ? `prompt blocked (${blockReason})` : undefined) ??
          (finishReason ? `finishReason=${finishReason}` : "no image part"),
        this.apiKey,
      );
      throw new Error(`Gemini Image API không trả về ảnh (inlineData trống): ${reasonDetail}`);
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new Error(`Gemini Image API vượt quá thời gian chờ (${this.timeoutMs}ms)`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestSvgVectorBytes(
    request: SceneVisualRequest,
    targetModel: string,
  ): Promise<{ buffer: Buffer; mimeType: string; prompt: string }> {
    const { prompt } = buildGeminiSvgStoryboardPrompt({
      brief: request.brief,
      scene: request.scene,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const endpoint = `${this.baseUrl}/models/${encodeURIComponent(targetModel)}:generateContent`;
      const generationConfig: Record<string, unknown> = {
        temperature: 0.4,
        maxOutputTokens: 8192,
      };
      if (/^gemini-(?:2\.5|3)/i.test(targetModel)) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }

      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = redactSecret(await response.text().catch(() => ""), this.apiKey);
        throw new GeminiImageHttpError(
          response.status,
          `Gemini SVG API (${targetModel}) lỗi HTTP ${response.status}: ${text.slice(0, 240)}`,
        );
      }

      let data: GeminiGenerateContentResponse;
      try {
        const rawJson = (await response.json()) as unknown;
        if (!rawJson || typeof rawJson !== "object") {
          throw new Error("JSON payload rỗng hoặc không phải object");
        }
        data = rawJson as GeminiGenerateContentResponse;
      } catch (parseErr) {
        throw new Error(
          `Gemini SVG API trả về dữ liệu không phải JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        );
      }

      const rawText = (data.candidates ?? [])
        .flatMap((c) => c.content?.parts ?? [])
        .map((p) => p.text ?? "")
        .join("\n");
      const sanitizedSvg = extractAndSanitizeSvg(rawText);
      return {
        buffer: Buffer.from(sanitizedSvg, "utf8"),
        mimeType: "image/svg+xml",
        prompt,
      };
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new Error(`Gemini SVG API vượt quá thời gian chờ (${this.timeoutMs}ms)`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async generateSceneImage(request: SceneVisualRequest): Promise<GeneratedVisual> {
    const useSvgDirectly = !isRasterImageModelName(this.modelName) || this.rasterQuotaExhausted;
    let prompt: string;
    let buffer: Buffer;
    let mimeType: string;
    let usedModel = this.modelName;

    if (useSvgDirectly) {
      const targetModel = isRasterImageModelName(this.modelName)
        ? this.svgFallbackModel
        : this.modelName;
      const svgRes = await this.requestSvgVectorBytes(request, targetModel);
      prompt = svgRes.prompt;
      buffer = svgRes.buffer;
      mimeType = svgRes.mimeType;
      usedModel = isRasterImageModelName(this.modelName)
        ? `${targetModel} (svg-fallback)`
        : targetModel;
    } else {
      const rasterPrompt = buildGeminiVisualPrompt({
        brief: request.brief,
        scene: request.scene,
      }).prompt;
      try {
        const rasterRes = await this.requestRasterImageBytes(rasterPrompt);
        prompt = rasterPrompt;
        buffer = rasterRes.buffer;
        mimeType = rasterRes.mimeType;
      } catch (err) {
        const canFallbackToFreeSvg =
          err instanceof GeminiImageHttpError && (err.status === 429 || err.status === 404);
        if (!canFallbackToFreeSvg) {
          throw err;
        }
        this.rasterQuotaExhausted = true;
        const svgRes = await this.requestSvgVectorBytes(request, this.svgFallbackModel);
        prompt = svgRes.prompt;
        buffer = svgRes.buffer;
        mimeType = svgRes.mimeType;
        usedModel = `${this.svgFallbackModel} (svg-fallback)`;
      }
    }

    const ext = extensionFromMimeType(mimeType);
    const filePath = resolveSafeSceneImagePath(request.outputDir, request.scene.sceneId, ext);
    writeFileAtomic(filePath, buffer);

    return {
      sceneId: request.scene.sceneId,
      prompt,
      provider: "gemini",
      model: usedModel,
      filePath,
      mimeType,
      createdAt: new Date().toISOString(),
    };
  }
}

export function createImageAdapter(config: HarnessConfig): ImageAdapter {
  if (config.mode !== "live") {
    return new MockImageAdapter();
  }
  if (config.imageProvider === "comfyui") return new ComfyUiMediaAdapter(config);
  if (config.imageProvider === "9router") {
    return isConfiguredSecret(config.nineRouterApiKey)
      ? new NineRouterImageAdapter(config)
      : new MockImageAdapter();
  }
  if (isConfiguredSecret(config.geminiApiKey)) {
    return new GeminiImageAdapter(config);
  }
  return new MockImageAdapter();
}
