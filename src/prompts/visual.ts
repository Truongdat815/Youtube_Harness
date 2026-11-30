import type { CreatorBrief, DraftScene } from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";

export function buildGeminiVisualPrompt(input: {
  brief: CreatorBrief;
  scene: DraftScene;
}): { prompt: string; promptVersion: string } {
  const prompt = [
    "Create a crisp 16:9 educational YouTube storyboard illustration.",
    `Video topic: ${input.brief.topic}.`,
    `Target audience: ${input.brief.audience}.`,
    `Scene ${input.scene.sceneId} visual direction: ${input.scene.visualCue}.`,
    "Style: modern clean scientific explainer illustration, clear focal point, high contrast, cinematic lighting, zero watermarks, avoid dense embedded text.",
  ].join(" ");

  return { prompt, promptVersion: PROMPT_VERSIONS.visual };
}
