import { z } from "zod";

const optionalNullishString = z.preprocess(
  (v) => (v === null ? undefined : v),
  z.string().optional(),
);

export const DraftSceneSchema = z.object({
  sceneId: z.string().regex(/^S\d{2,}$/, "sceneId phải có dạng S01, S02..."),
  narration: z.string().trim().min(1),
  visualCue: z.string().trim().min(1),
  seconds: z.number().int().positive(),
  passageIds: z.array(z.string().trim().min(1)),
});
export type DraftScene = z.infer<typeof DraftSceneSchema>;

export const DraftBundleSchema = z.object({
  version: z.number().int().positive(),
  outlineVersion: z.number().int().positive(),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  scenes: z.array(DraftSceneSchema).min(1),
  revisionNote: optionalNullishString,
});
export type DraftBundle = z.infer<typeof DraftBundleSchema>;

export const GeneratedVisualSchema = z
  .object({
    sceneId: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    provider: z.enum(["gemini", "9router", "comfyui", "mock"]),
    model: z.string().trim().min(1),
    filePath: z.string(),
    mimeType: z.string().min(1),
    createdAt: z.string().min(1),
    draftVersion: z.number().int().positive().optional(),
    visualCueHash: z.string().optional(),
    error: z.string().optional(),
  })
  .refine((v) => Boolean(v.error) || v.filePath.trim().length > 0, {
    message: "filePath không được rỗng khi không có lỗi sinh ảnh",
    path: ["filePath"],
  });
export type GeneratedVisual = z.infer<typeof GeneratedVisualSchema>;
