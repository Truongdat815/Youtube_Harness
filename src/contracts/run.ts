import { z } from "zod";
import { ClubPostSchema } from "../club-news/contracts.ts";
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

export const BudgetStateSchema = z.object({
  cycleId: z.number().int().positive(),
  maxModelCalls: z.number().int().positive(),
  usedModelCalls: z.number().int().min(0),
  totalModelCalls: z.number().int().min(0),
  writerCalls: z.number().int().min(0),
  verifierCalls: z.number().int().min(0),
  outlineCalls: z.number().int().min(0),
  briefCalls: z.number().int().min(0),
});
export type BudgetState = z.infer<typeof BudgetStateSchema>;

export const RunEventSchema = z.object({
  timestamp: z.string().min(1),
  type: z.string().min(1),
  status: RunStatusSchema,
  detail: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type RunEvent = z.infer<typeof RunEventSchema>;

export const RepairStateSchema = z.object({
  step: z.string().min(1),
  reason: z.string().min(1),
  recordedAt: z.string().min(1),
});
export type RepairState = z.infer<typeof RepairStateSchema>;

export const RunSnapshotSchema = z.object({
  runId: z.string().min(1),
  mode: RunModeSchema,
  status: RunStatusSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  brief: CreatorBriefSchema,
  briefCheck: BriefCheckResultSchema.optional(),
  clubPosts: z.array(ClubPostSchema).optional(),
  sources: z.array(SourceSchema),
  passages: z.array(PassageSchema),
  searchStatus: SearchStatusSchema,
  searchLogs: z.array(SearchQueryLogSchema),
  outline: OutlineSchema.optional(),
  outlineHistory: z.array(OutlineSchema),
  outlineApproval: OutlineApprovalRecordSchema.optional(),
  draft: DraftBundleSchema.optional(),
  draftHistory: z.array(DraftBundleSchema),
  report: ReviewReportSchema.optional(),
  reportHistory: z.array(ReviewReportSchema),
  finalApproval: FinalApprovalRecordSchema.optional(),
  generatedVisuals: z.array(GeneratedVisualSchema),
  repairState: RepairStateSchema.optional(),
  budget: BudgetStateSchema,
  events: z.array(RunEventSchema),
  pendingRevisionNote: z.string().optional(),
  pendingRepairCount: z.number().int().min(0).default(0),
});
export type RunSnapshot = z.infer<typeof RunSnapshotSchema>;
