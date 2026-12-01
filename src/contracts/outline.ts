import { z } from "zod";

const optionalNullishString = z.preprocess(
  (v) => (v === null ? undefined : v),
  z.string().optional(),
);

export const OutlineSceneSchema = z.object({
  sceneId: z.string().regex(/^S\d{2,}$/, "sceneId phải có dạng S01, S02..."),
  purpose: z.string().trim().min(1),
  keyPoints: z.array(z.string().trim().min(1)).min(1),
  seconds: z.number().int().positive(),
  passageIds: z.array(z.string().trim().min(1)),
});
export type OutlineScene = z.infer<typeof OutlineSceneSchema>;

export const OutlineSchema = z.object({
  version: z.number().int().positive(),
  scenes: z
    .array(OutlineSceneSchema)
    .min(1)
    .refine(
      (scenes) => new Set(scenes.map((s) => s.sceneId)).size === scenes.length,
      "sceneId trong dàn ý không được trùng lặp",
    ),
  estimatedMinutes: z.number().positive(),
  revisionNote: optionalNullishString,
});
export type Outline = z.infer<typeof OutlineSchema>;
