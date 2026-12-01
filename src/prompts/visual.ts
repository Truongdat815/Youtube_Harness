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

export function buildGeminiSvgStoryboardPrompt(input: {
  brief: CreatorBrief;
  scene: DraftScene;
}): { prompt: string; promptVersion: string } {
  const prompt = [
    "You are an expert educational YouTube vector illustrator (Kurzgesagt / clean modern science explainer style).",
    "Design a rich, visually compelling 16:9 storyboard illustration as a standalone SVG.",
    `Video topic: ${input.brief.topic}`,
    `Target audience: ${input.brief.audience}`,
    `Scene: ${input.scene.sceneId} (${input.scene.seconds}s)`,
    `Visual direction: ${input.scene.visualCue}`,
    `Scene narration context: ${input.scene.narration.slice(0, 260)}`,
    "",
    "STRICT OUTPUT & TECHNICAL RULES:",
    "1. Return ONLY raw valid SVG markup starting with <svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1280\" height=\"720\" viewBox=\"0 0 1280 720\"> and ending with </svg>. No explanation text.",
    "2. Create rich layered vector visuals directly depicting the visual direction: atmospheric background <linearGradient>/<radialGradient>, central scientific diagram or illustrated scene, clean icons, arrows, light rays/shapes, and subtle depth.",
    "3. Include 1 short Vietnamese title/header badge and 2-4 concise, high-contrast Vietnamese diagram labels (font-family=\"sans-serif\", font-size >= 22, never overlapping).",
    "4. Use ONLY pure SVG presentation attributes (fill, stroke, stroke-width, opacity, font-family, font-size, font-weight, text-anchor, rx, ry, transform, etc.).",
    "5. NEVER use <script>, <style>, inline style=\"...\", <foreignObject>, event handlers (on*), <image>, or any external http/https URLs.",
    "6. Keep the SVG concise and well-structured (50-110 lines, clean geometric vector shapes) and escape XML special characters (&amp;, &lt;, &gt;) so it always closes cleanly with </svg>.",
  ].join("\n");

  return { prompt, promptVersion: PROMPT_VERSIONS.visual };
}
