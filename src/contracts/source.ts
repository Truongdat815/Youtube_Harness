import { z } from "zod";
import { VisibilitySchema } from "./common.ts";

export const SourceSchema = z.object({
  sourceId: z.string().min(1),
  title: z.string().min(1),
  url: z.string().url().optional(),
  authorOrOrg: z.string().optional(),
  originId: z.string().min(1).nullable(),
  originConfirmed: z.boolean().optional(),
  visibility: VisibilitySchema,
  retrievedAt: z.string().optional(),
  normalizedUrl: z.string().optional(),
});
export type Source = z.infer<typeof SourceSchema>;

export const PassageSchema = z.object({
  passageId: z.string().min(1),
  sourceId: z.string().min(1),
  text: z.string().min(1),
  contentHash: z.string().optional(),
});
export type Passage = z.infer<typeof PassageSchema>;

export const SearchQueryLogSchema = z.object({
  query: z.string().min(1),
  attempts: z.number().int().min(1),
  succeeded: z.boolean(),
  sourceIds: z.array(z.string()),
  errorMessage: z.string().optional(),
});
export type SearchQueryLog = z.infer<typeof SearchQueryLogSchema>;

export const SourcesInputFileSchema = z.object({
  sources: z.array(SourceSchema),
  passages: z.array(PassageSchema),
});
export type SourcesInputFile = z.infer<typeof SourcesInputFileSchema>;
