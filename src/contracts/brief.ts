import { z } from "zod";

export const CreatorBriefSchema = z.object({
  topic: z.string().trim().min(1, "Chủ đề (topic) không được để trống"),
  audience: z.string().trim().min(1, "Khán giả mục tiêu (audience) không được để trống"),
  targetMinutes: z.number().positive("Thời lượng dự kiến phải lớn hơn 0"),
  creatorAngle: z.string().trim().optional().default(""),
  creatorExperiences: z.array(z.string().trim().min(1)).optional().default([]),
  referenceFiles: z.array(z.string().trim().min(1)).optional().default([]),
  previousScripts: z.array(z.string().trim().min(1)).optional().default([]),
  constraints: z.array(z.string().trim().min(1)).optional().default([]),
  researchQuestions: z.array(z.string().trim().min(1)).optional().default([]),
  keywords: z.array(z.string().trim().min(1)).optional().default([]),
});
export type CreatorBrief = z.infer<typeof CreatorBriefSchema>;

export const BriefQuestionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  rationale: z.string().optional(),
});
export type BriefQuestion = z.infer<typeof BriefQuestionSchema>;

export const BriefCheckResultSchema = z.object({
  ready: z.boolean(),
  missingFields: z.array(z.string()),
  questions: z.array(BriefQuestionSchema),
});
export type BriefCheckResult = z.infer<typeof BriefCheckResultSchema>;
