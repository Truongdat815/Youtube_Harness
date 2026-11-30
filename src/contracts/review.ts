import { z } from "zod";
import { DecisionActionSchema, SearchStatusSchema, WarningCategorySchema } from "./common.ts";
import { ClaimAssessmentSchema, ClaimSchema, EvidenceLinkSchema } from "./evidence.ts";

export const SimilarityFlagSchema = z.object({
  flagId: z.string().min(1),
  sceneId: z.string().min(1),
  previousFile: z.string().min(1),
  draftExcerpt: z.string().min(1),
  previousExcerpt: z.string().min(1),
  score: z.number().min(0).max(1),
  matchType: z.enum(["exact", "jaccard"]),
  tokenCount: z.number().int().min(1),
});
export type SimilarityFlag = z.infer<typeof SimilarityFlagSchema>;
