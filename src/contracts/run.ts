import { z } from "zod";
import { RunModeSchema, RunStatusSchema, SearchStatusSchema } from "./common.ts";
import { BriefCheckResultSchema, CreatorBriefSchema } from "./brief.ts";
import { PassageSchema, SearchQueryLogSchema, SourceSchema } from "./source.ts";
import { OutlineSchema } from "./outline.ts";
import { DraftBundleSchema, GeneratedVisualSchema } from "./draft.ts";
import { ReviewDecisionSchema, ReviewReportSchema } from "./review.ts";

export const OutlineApprovalRecordSchema = z.object({
  outlineVersion: z.number().int().positive(),
  approvedBy: z.string().min(1),
  approvedAt: z.string().min(1),
});
export type OutlineApprovalRecord = z.infer<typeof OutlineApprovalRecordSchema>;

export const FinalApprovalRecordSchema = z.object({
  draftVersion: z.number().int().positive(),
  reportVersion: z.number().int().positive(),
  approvedBy: z.string().min(1),
  approvedAt: z.string().min(1),
  decisions: z.array(ReviewDecisionSchema),
});
export type FinalApprovalRecord = z.infer<typeof FinalApprovalRecordSchema>;
