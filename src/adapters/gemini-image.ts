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
