import { z } from "zod";

export const DraftSceneSchema = z.object({
  sceneId: z.string().regex(/^S\d{2,}$/, "sceneId phải có dạng S01, S02..."),
  narration: z.string().min(1),
  visualCue: z.string().min(1),
  seconds: z.number().int().positive(),
  passageIds: z.array(z.string().min(1)),
});
export type DraftScene = z.infer<typeof DraftSceneSchema>;

export const DraftBundleSchema = z.object({
  version: z.number().int().positive(),
  outlineVersion: z.number().int().positive(),
  title: z.string().min(1),
  description: z.string().min(1),
  scenes: z.array(DraftSceneSchema).min(1),
  revisionNote: z.string().optional(),
});
export type DraftBundle = z.infer<typeof DraftBundleSchema>;

export const GeneratedVisualSchema = z.object({
  sceneId: z.string().min(1),
  prompt: z.string().min(1),
  provider: z.enum(["gemini", "mock"]),
  model: z.string().min(1),
  filePath: z.string().min(1),
  mimeType: z.string().min(1),
  createdAt: z.string().min(1),
  error: z.string().optional(),
});
export type GeneratedVisual = z.infer<typeof GeneratedVisualSchema>;
