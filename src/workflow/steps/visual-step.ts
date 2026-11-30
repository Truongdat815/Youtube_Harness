import type { GeneratedVisual, RunSnapshot } from "../../contracts.ts";
import { MockImageAdapter } from "../../adapters/gemini-image.ts";
import type { WorkflowDependencies } from "../types.ts";

export async function runVisualGenerationStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
  outputDir: string,
): Promise<GeneratedVisual[]> {
  if (!snapshot.draft) {
    throw new Error("Chưa có bản nháp để tạo hình ảnh minh họa theo từng cảnh.");
  }

  const adapter = deps.imageAdapter ?? new MockImageAdapter();
  const generated: GeneratedVisual[] = [];

  for (const scene of snapshot.draft.scenes) {
    try {
      const visual = await adapter.generateSceneImage({
        brief: snapshot.brief,
        scene,
        outputDir,
      });
      generated.push(visual);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      generated.push({
        sceneId: scene.sceneId,
        prompt: scene.visualCue,
        provider: adapter.providerName,
        model: adapter.modelName,
        filePath: "",
        mimeType: "image/png",
        createdAt: new Date().toISOString(),
        error: msg,
      });
    }
  }

  snapshot.generatedVisuals = generated;
  deps.store.appendEvent(
    snapshot,
    "visuals_generated",
    `Đã tạo ${generated.filter((v) => !v.error).length}/${generated.length} ảnh minh họa cảnh bằng ${adapter.providerName} (${adapter.modelName}).`,
  );
  deps.store.save(snapshot);

  return generated;
}
