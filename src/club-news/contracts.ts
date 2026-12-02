import { z } from "zod";

export const ClubSourceKindSchema = z.enum([
  "manual_facebook",
  "club_website",
  "meta_graph",
  "tavily_discovery",
]);
export type ClubSourceKind = z.infer<typeof ClubSourceKindSchema>;

export const ClubPostDateStatusSchema = z.enum(["published", "event_date", "unconfirmed"]);
export type ClubPostDateStatus = z.infer<typeof ClubPostDateStatusSchema>;

export const IsoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày phải đúng định dạng YYYY-MM-DD");

const HttpUrlSchema = z
  .string()
  .trim()
  .url("URL bài tin không hợp lệ")
  .refine((u) => {
    try {
      const parsed = new URL(u);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "URL bài tin phải dùng giao thức http:// hoặc https://");

export const ClubPostSchema = z.object({
  clubId: z.string().trim().min(1, "Thiếu clubId"),
  clubName: z.string().trim().min(1).optional(),
  url: HttpUrlSchema,
  title: z.string().trim().min(1, "Thiếu tiêu đề bài tin"),
  text: z.string().trim().default(""),
  sourceKind: ClubSourceKindSchema,
  publishedAt: z.string().trim().min(1).optional(),
  retrievedAt: z.string().trim().min(1, "Thiếu retrievedAt"),
  eventDate: z.string().trim().min(1).optional(),
  registrationDeadline: z.string().trim().min(1).optional(),
  organizer: z.string().trim().min(1).optional(),
  providerPostId: z.string().trim().min(1).optional(),
  listingStatus: z.string().trim().min(1).optional(),
  dateStatus: ClubPostDateStatusSchema.optional(),
  category: z.string().trim().min(1).optional(),
  relatedUrl: HttpUrlSchema.optional(),
  originId: z.string().trim().min(1).nullable().optional(),
  originConfirmed: z.boolean().optional(),
  needsReview: z.boolean().optional(),
  reviewReason: z.string().trim().min(1).optional(),
});
export type ClubPost = z.infer<typeof ClubPostSchema>;

export const ClubPostSelectionSchema = ClubPostSchema.refine(
  (p) => p.text.trim().length >= 10,
  "Bài tin được chọn cần có caption/nội dung gốc (tối thiểu 10 ký tự), không chấp nhận bài chỉ có link hoặc tiêu đề.",
);

export const ClubPostsSelectionArraySchema = z
  .array(ClubPostSelectionSchema)
  .min(1, "Cần chọn ít nhất 1 bài tin CLB.")
  .max(5, "Chỉ được chọn tối đa 5 bài tin CLB cho một phiên.");

export const ScanWindowSchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    timezone: z.string().trim().min(1).default("Asia/Ho_Chi_Minh"),
  })
  .refine((w) => w.from <= w.to, "Ngày bắt đầu (from) không được sau ngày kết thúc (to).");
export type ScanWindow = z.infer<typeof ScanWindowSchema>;

export const ClubScanStatusSchema = z.enum(["complete", "partial", "failed"]);
export type ClubScanStatus = z.infer<typeof ClubScanStatusSchema>;

export const ClubScanItemErrorSchema = z.object({
  itemId: z.string().optional(),
  url: z.string().optional(),
  message: z.string().min(1),
});
export type ClubScanItemError = z.infer<typeof ClubScanItemErrorSchema>;

export const ClubScanResultSchema = z.object({
  clubId: z.string().min(1),
  clubName: z.string().min(1),
  sourceKind: ClubSourceKindSchema,
  window: ScanWindowSchema,
  scannedAt: z.string().min(1),
  status: ClubScanStatusSchema,
  posts: z.array(ClubPostSchema),
  errors: z.array(ClubScanItemErrorSchema).default([]),
});
export type ClubScanResult = z.infer<typeof ClubScanResultSchema>;

export const ClubScanBundleSchema = z.object({
  scannedAt: z.string().min(1),
  window: ScanWindowSchema,
  results: z.array(ClubScanResultSchema),
});
export type ClubScanBundle = z.infer<typeof ClubScanBundleSchema>;

export const ClubNewsArchiveStatusSchema = z.enum([
  "ready",
  "missing_archive",
  "empty",
  "partial_or_failed",
]);
export type ClubNewsArchiveStatus = z.infer<typeof ClubNewsArchiveStatusSchema>;

export const ClubNewsSelectionInputSchema = z
  .object({
    window: ScanWindowSchema,
    postIds: z
      .array(z.string().trim().min(1, "Mã bài (postId) không được để trống."))
      .min(1, "Cần chọn ít nhất 1 mã bài (postId).")
      .max(5, "Chỉ được chọn tối đa 5 mã bài (postId)."),
  })
  .refine(
    (val) => new Set(val.postIds).size === val.postIds.length,
    "Danh sách postIds chứa mã bài trùng lặp.",
  );
export type ClubNewsSelectionInput = z.infer<typeof ClubNewsSelectionInputSchema>;

export const ClubIdSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,47}$/,
    "clubId chỉ gồm chữ thường a-z, số 0-9 và dấu gạch ngang '-' (1–48 ký tự).",
  );

export const ClubConfigSchema = z.object({
  clubId: ClubIdSchema,
  clubName: z.string().trim().min(1, "Thiếu tên CLB (clubName)").max(120),
  enabled: z.boolean().default(true),
  queries: z
    .array(z.string().trim().min(1, "Từ khóa tìm kiếm không được trống").max(200))
    .min(1, "CLB cần ít nhất 1 từ khóa tìm kiếm Tavily.")
    .max(5, "Tối đa 5 từ khóa tìm kiếm cho mỗi CLB."),
  includeDomains: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  excludeDomains: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  homepageUrl: HttpUrlSchema.optional(),
  maxResults: z.number().int().min(1).max(10).default(5),
  notes: z.string().trim().max(300).optional(),
});
export type ClubConfig = z.infer<typeof ClubConfigSchema>;

export const ClubRegistryFileSchema = z
  .object({
    version: z.literal(1).default(1),
    clubs: z.array(ClubConfigSchema).max(50, "Danh sách hỗ trợ tối đa 50 CLB."),
  })
  .refine(
    (val) => {
      const ids = val.clubs.map((c) => c.clubId);
      return new Set(ids).size === ids.length;
    },
    "Danh sách clubs.json chứa clubId trùng lặp.",
  );
export type ClubRegistryFile = z.infer<typeof ClubRegistryFileSchema>;
