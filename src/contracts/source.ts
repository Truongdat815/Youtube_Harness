import { z } from "zod";
import { VisibilitySchema } from "./common.ts";

const SafeIdSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\r\n<>[\]]+$/, "ID không được chứa xuống dòng hoặc ký tự thẻ/ngoặc vuông");

const HttpUrlSchema = z
  .string()
  .url()
  .refine((u) => {
    try {
      const parsed = new URL(u);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "URL nguồn phải dùng giao thức http:// hoặc https://");

export const SourceSchema = z.object({
  sourceId: SafeIdSchema,
  title: z.string().trim().min(1),
  url: HttpUrlSchema.optional(),
  authorOrOrg: z.string().optional(),
  originId: z.string().min(1).nullable(),
  originConfirmed: z.boolean().optional(),
  visibility: VisibilitySchema,
  retrievedAt: z.string().optional(),
  normalizedUrl: z.string().optional(),
});
export type Source = z.infer<typeof SourceSchema>;

export const PassageSchema = z.object({
  passageId: SafeIdSchema,
  sourceId: SafeIdSchema,
  text: z.string().trim().min(1),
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
