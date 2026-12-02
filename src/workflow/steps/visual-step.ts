import type { GeneratedVisual, RunSnapshot } from "../../contracts.ts";
import { MockImageAdapter } from "../../adapters/gemini-image.ts";
import { sha256Short } from "../../utils/text.ts";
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
  const draftVersion = snapshot.draft.version;

  for (const scene of snapshot.draft.scenes) {
    const visualCueHash = sha256Short(scene.visualCue, 12);
    try {
      const visual = await adapter.generateSceneImage({
        brief: snapshot.brief,
        scene,
        outputDir,
      });
      generated.push({
        ...visual,
        draftVersion: visual.draftVersion ?? draftVersion,
        visualCueHash: visual.visualCueHash ?? visualCueHash,
      });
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
        draftVersion,
        visualCueHash,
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
