import { z } from "zod";

export const OutlineSceneSchema = z.object({
  sceneId: z.string().regex(/^S\d{2,}$/, "sceneId phải có dạng S01, S02..."),
  purpose: z.string().min(1),
  keyPoints: z.array(z.string().min(1)).min(1),
  seconds: z.number().int().positive(),
  passageIds: z.array(z.string().min(1)),
});
export type OutlineScene = z.infer<typeof OutlineSceneSchema>;
