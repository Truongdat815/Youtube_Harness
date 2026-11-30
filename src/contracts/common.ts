import { z } from "zod";

export const RunModeSchema = z.enum(["mock", "live"]);
export type RunMode = z.infer<typeof RunModeSchema>;

export const ModelRoleSchema = z.enum([
  "ask_brief",
  "outline",
  "writer",
  "verifier",
  "chat_brief",
]);
export type ModelRole = z.infer<typeof ModelRoleSchema>;

export const RunStatusSchema = z.enum([
  "INITIALIZED",
  "AWAITING_BRIEF_ANGLE",
  "COLLECTING_SOURCES",
  "GENERATING_OUTLINE",
  "AWAITING_OUTLINE_APPROVAL",
  "WRITING_DRAFT",
  "DRAFT_READY_FOR_VERIFICATION",
  "VERIFYING",
  "NEEDS_REPAIR",
  "AWAITING_FINAL_APPROVAL",
  "FINAL_APPROVED",
  "EXPORTED",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ALLOWED_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  INITIALIZED: ["AWAITING_BRIEF_ANGLE", "COLLECTING_SOURCES", "NEEDS_REPAIR"],
  AWAITING_BRIEF_ANGLE: ["COLLECTING_SOURCES", "AWAITING_BRIEF_ANGLE", "NEEDS_REPAIR"],
  COLLECTING_SOURCES: ["GENERATING_OUTLINE", "NEEDS_REPAIR"],
  GENERATING_OUTLINE: ["AWAITING_OUTLINE_APPROVAL", "NEEDS_REPAIR"],
  AWAITING_OUTLINE_APPROVAL: ["GENERATING_OUTLINE", "WRITING_DRAFT", "NEEDS_REPAIR"],
  WRITING_DRAFT: ["DRAFT_READY_FOR_VERIFICATION", "NEEDS_REPAIR"],
  DRAFT_READY_FOR_VERIFICATION: ["VERIFYING", "NEEDS_REPAIR"],
  VERIFYING: [
    "WRITING_DRAFT",
    "DRAFT_READY_FOR_VERIFICATION",
    "NEEDS_REPAIR",
    "AWAITING_FINAL_APPROVAL",
  ],
  NEEDS_REPAIR: ["COLLECTING_SOURCES", "GENERATING_OUTLINE", "WRITING_DRAFT", "VERIFYING"],
  AWAITING_FINAL_APPROVAL: [
    "GENERATING_OUTLINE",
    "WRITING_DRAFT",
    "VERIFYING",
    "FINAL_APPROVED",
    "NEEDS_REPAIR",
  ],
  FINAL_APPROVED: [
    "EXPORTED",
    "GENERATING_OUTLINE",
    "WRITING_DRAFT",
    "VERIFYING",
    "AWAITING_FINAL_APPROVAL",
  ],
  EXPORTED: [
    "EXPORTED",
    "GENERATING_OUTLINE",
    "WRITING_DRAFT",
    "VERIFYING",
    "AWAITING_FINAL_APPROVAL",
  ],
};

export const SearchStatusSchema = z.enum(["complete", "incomplete"]);
export type SearchStatus = z.infer<typeof SearchStatusSchema>;

export const VisibilitySchema = z.enum(["public", "internal"]);
export type Visibility = z.infer<typeof VisibilitySchema>;

export const ClaimKindSchema = z.enum(["fact", "creator_view"]);
export type ClaimKind = z.infer<typeof ClaimKindSchema>;

export const EvidenceVerdictSchema = z.enum([
  "supports",
  "partial",
  "unrelated",
  "conflicts",
]);
export type EvidenceVerdict = z.infer<typeof EvidenceVerdictSchema>;

export const EvidenceLevelSchema = z.enum([
  "two_plus_sources",
  "one_source",
  "no_source_found",
  "creator_view",
]);
export type EvidenceLevel = z.infer<typeof EvidenceLevelSchema>;

export const WarningCategorySchema = z.enum([
  "unverified_claim",
  "conflicting_evidence",
  "internal_only_evidence",
  "unknown_source_origin",
  "search_incomplete",
  "similarity_overlap",
]);
export type WarningCategory = z.infer<typeof WarningCategorySchema>;

export const DecisionActionSchema = z.enum(["keep", "acknowledge"]);
export type DecisionAction = z.infer<typeof DecisionActionSchema>;
