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
