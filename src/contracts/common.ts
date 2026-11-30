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
