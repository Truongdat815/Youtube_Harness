import { z } from "zod";

export const DraftSceneSchema = z.object({
  sceneId: z.string().regex(/^S\d{2,}$/, "sceneId phải có dạng S01, S02..."),
  narration: z.string().min(1),
  visualCue: z.string().min(1),
  seconds: z.number().int().positive(),
  passageIds: z.array(z.string().min(1)),
});
export type DraftScene = z.infer<typeof DraftSceneSchema>;
