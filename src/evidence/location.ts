import type { DraftBundle } from "../contracts.ts";

export interface ResolvedLocation {
  found: boolean;
  text: string;
  sceneId?: string;
}

export function resolveDraftLocationText(
  draft: DraftBundle,
  location: string,
): ResolvedLocation {
  if (location === "title") {
    return { found: true, text: draft.title };
  }
  if (location === "description") {
    return { found: true, text: draft.description };
  }
  const sceneMatch = location.match(/^scenes\.(S\d{2,})\.narration$/);
  if (sceneMatch && sceneMatch[1]) {
    const sceneId = sceneMatch[1];
    const scene = draft.scenes.find((s) => s.sceneId === sceneId);
    if (!scene) {
      return { found: false, text: "", sceneId };
    }
    return { found: true, text: scene.narration, sceneId };
  }
  return { found: false, text: "" };
}

export function formatHumanLocation(location: string): string {
  if (location === "title") return "Tiêu đề (title)";
  if (location === "description") return "Mô tả (description)";
  const match = location.match(/^scenes\.(S\d{2,})\.narration$/);
  if (match && match[1]) {
    return `Cảnh ${match[1]}`;
  }
  return location;
}
