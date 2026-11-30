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
