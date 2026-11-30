import path from "node:path";
import type { HarnessConfig } from "../config.ts";
import type { CreatorBrief, DraftScene, GeneratedVisual } from "../contracts.ts";
import { buildGeminiVisualPrompt } from "../prompts/visual.ts";
import { ensureDir, writeFileAtomic } from "../utils/fs.ts";

export interface SceneVisualRequest {
  brief: CreatorBrief;
  scene: DraftScene;
  outputDir: string;
}

export interface ImageAdapter {
  readonly providerName: "gemini" | "mock";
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
    const imagesDir = path.join(request.outputDir, "images");
    ensureDir(imagesDir);
    const filePath = path.join(imagesDir, `${request.scene.sceneId}.svg`);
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
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        inlineData?: {
          mimeType?: string;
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

function extensionFromMimeType(mimeType: string): string {
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return ".jpg";
  if (mimeType.includes("webp")) return ".webp";
  return ".png";
}

export class GeminiImageAdapter implements ImageAdapter {
  readonly providerName = "gemini" as const;
  readonly modelName: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: Pick<HarnessConfig, "geminiApiKey" | "geminiImageModel" | "geminiBaseUrl" | "geminiTimeoutMs">,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.apiKey = config.geminiApiKey;
    this.modelName = config.geminiImageModel;
    this.baseUrl = config.geminiBaseUrl.replace(/\/+$/, "");
    this.timeoutMs = config.geminiTimeoutMs;
    this.fetchImpl = fetchImpl;
  }

  private async requestImageBytes(prompt: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      if (this.modelName.toLowerCase().startsWith("imagen")) {
        const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.modelName)}:predict`;
        const response = await this.fetchImpl(endpoint, {
          method: "POST",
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
          const text = await response.text().catch(() => "");
          throw new Error(`Gemini Imagen API lỗi HTTP ${response.status}: ${text.slice(0, 240)}`);
        }
        const data = (await response.json()) as ImagenPredictResponse;
        const pred = data.predictions?.[0];
        if (!pred?.bytesBase64Encoded) {
          throw new Error("Gemini Imagen API không trả dữ liệu ảnh base64.");
        }
        return {
          buffer: Buffer.from(pred.bytesBase64Encoded, "base64"),
          mimeType: pred.mimeType ?? "image/png",
        };
      }

      const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.modelName)}:generateContent`;
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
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
        const text = await response.text().catch(() => "");
        throw new Error(`Gemini Image API lỗi HTTP ${response.status}: ${text.slice(0, 240)}`);
      }

      const data = (await response.json()) as GeminiGenerateContentResponse;
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const imagePart = parts.find((p) => p.inlineData?.data);
      if (!imagePart?.inlineData?.data) {
        throw new Error(
          `Gemini Image API không trả về ảnh (inlineData trống): ${data.error?.message ?? "no image part"}`,
        );
      }
      return {
        buffer: Buffer.from(imagePart.inlineData.data, "base64"),
        mimeType: imagePart.inlineData.mimeType ?? "image/png",
      };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`Gemini Image API vượt quá thời gian chờ (${this.timeoutMs}ms)`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async generateSceneImage(request: SceneVisualRequest): Promise<GeneratedVisual> {
    const { prompt } = buildGeminiVisualPrompt({
      brief: request.brief,
      scene: request.scene,
    });
    const { buffer, mimeType } = await this.requestImageBytes(prompt);
    const imagesDir = path.join(request.outputDir, "images");
    ensureDir(imagesDir);
    const ext = extensionFromMimeType(mimeType);
    const filePath = path.join(imagesDir, `${request.scene.sceneId}${ext}`);
    writeFileAtomic(filePath, buffer);

    return {
      sceneId: request.scene.sceneId,
      prompt,
      provider: "gemini",
      model: this.modelName,
      filePath,
      mimeType,
      createdAt: new Date().toISOString(),
    };
  }
}

export function createImageAdapter(config: HarnessConfig): ImageAdapter {
  if (config.mode === "live" && config.geminiApiKey) {
    return new GeminiImageAdapter(config);
  }
  return new MockImageAdapter();
}
