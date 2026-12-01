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

export const TechnicalErrorSchema = z.object({
  code: z.enum([
    "SCHEMA_INVALID",
    "UNKNOWN_SCENE_ID",
    "UNKNOWN_PASSAGE_ID",
    "UNKNOWN_SOURCE_ID",
    "UNKNOWN_CLAIM_ID",
    "QUOTE_NOT_FOUND_AT_LOCATION",
    "BUDGET_EXHAUSTED",
    "MODEL_CALL_FAILED",
  ]),
  location: z.string().min(1),
  message: z.string().min(1),
});
export type TechnicalError = z.infer<typeof TechnicalErrorSchema>;

export const EditorialWarningSchema = z.object({
  warningId: z.string().min(1),
  category: WarningCategorySchema,
  location: z.string().min(1),
  message: z.string().min(1),
  claimId: z.string().optional(),
  sourceIds: z.array(z.string()).optional(),
  passageIds: z.array(z.string()).optional(),
  requiresDecision: z.boolean(),
});
export type EditorialWarning = z.infer<typeof EditorialWarningSchema>;

export const ReviewDecisionSchema = z.object({
  warningId: z.string().min(1),
  action: DecisionActionSchema,
  reason: z.string().trim().min(1, "Quyết định giữ hoặc xác nhận cảnh báo phải có lý do rõ ràng"),
});
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const DecisionsFileSchema = z.object({
  decisions: z.array(ReviewDecisionSchema),
});
export type DecisionsFile = z.infer<typeof DecisionsFileSchema>;

export const ReviewReportSchema = z.object({
  reportVersion: z.number().int().positive(),
  draftVersion: z.number().int().positive(),
  sourcesHash: z.string().optional(),
  searchStatus: SearchStatusSchema,
  claims: z.array(ClaimSchema),
  evidenceLinks: z.array(EvidenceLinkSchema),
  assessments: z.array(ClaimAssessmentSchema),
  similarityFlags: z.array(SimilarityFlagSchema),
  similarityNote: z.string().optional(),
  warnings: z.array(EditorialWarningSchema),
  errors: z.array(TechnicalErrorSchema),
  repairCount: z.number().int().min(0),
  createdAt: z.string().min(1),
});
export type ReviewReport = z.infer<typeof ReviewReportSchema>;
