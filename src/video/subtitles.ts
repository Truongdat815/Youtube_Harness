export interface SubtitleCue {
  index: number;
  sceneId: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SceneSubtitleInput {
  sceneId: string;
  narration: string;
  startSec: number;
  durationSec: number;
}

/**
 * Splits Vietnamese narration into readable sentence chunks while keeping every word intact.
 */
export function splitNarrationIntoSentences(narration: string): string[] {
  const normalized = narration.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const sentences: string[] = [];
  for (const para of paragraphs) {
    const parts = para
      .split(/(?<=[.!?…])\s+(?=[\p{L}\p{N}"“'‘(])/u)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (parts.length > 0) {
      sentences.push(...parts);
    } else {
      sentences.push(para.replace(/\s+/g, " ").trim());
    }
  }
  return sentences;
}

/**
 * Formats non-negative seconds into SRT timestamp `HH:MM:SS,mmm`.
 */
export function formatSrtTimestamp(seconds: number): string {
  const clampedMs = Math.max(0, Math.round(seconds * 1000));
  const ms = clampedMs % 1000;
  const totalSec = Math.floor(clampedMs / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

/**
 * Builds sentence-level SRT cues constrained strictly within each scene's FFprobe-measured interval.
 */
export function buildSceneSubtitleCues(scenes: SceneSubtitleInput[]): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  let cueIndex = 1;

  for (const scene of scenes) {
    const sceneStartMs = Math.max(0, Math.round(scene.startSec * 1000));
    const sceneDurationMs = Math.max(1, Math.round(scene.durationSec * 1000));
    const sceneEndMs = sceneStartMs + sceneDurationMs;

    const sentences = splitNarrationIntoSentences(scene.narration);
    if (sentences.length === 0) {
      continue;
    }

    const weights = sentences.map((s) => Math.max(1, s.replace(/\s+/g, "").length));
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);

    let cursorMs = sceneStartMs;
    for (let i = 0; i < sentences.length; i += 1) {
      const isLast = i === sentences.length - 1;
      let nextEndMs = isLast
        ? sceneEndMs
        : cursorMs + Math.max(1, Math.round((sceneDurationMs * weights[i]) / totalWeight));

      const remainingSlices = sentences.length - 1 - i;
      const maxAllowedEnd = sceneEndMs - remainingSlices;
      if (nextEndMs > maxAllowedEnd) {
        nextEndMs = Math.max(cursorMs + 1, maxAllowedEnd);
      }
      if (nextEndMs <= cursorMs) {
        nextEndMs = Math.min(sceneEndMs, cursorMs + 1);
      }

      cues.push({
        index: cueIndex,
        sceneId: scene.sceneId,
        startSec: cursorMs / 1000,
        endSec: nextEndMs / 1000,
        text: sentences[i],
      });
      cueIndex += 1;
      cursorMs = nextEndMs;
    }
  }

  return cues;
}

export function renderSrt(cues: SubtitleCue[]): string {
  if (cues.length === 0) return "";
  return (
    cues
      .map(
        (cue) =>
          `${cue.index}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text}`,
      )
      .join("\n\n") + "\n"
  );
}
