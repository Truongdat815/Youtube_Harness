import { z } from "zod";

export const ClubSourceKindSchema = z.enum([
  "manual_facebook",
  "club_website",
  "meta_graph",
  "tavily_discovery",
  "github_releases",
  "github_trending",
]);
export type ClubSourceKind = z.infer<typeof ClubSourceKindSchema>;

export const ClubPostDateStatusSchema = z.enum([
  "published",
  "event_date",
  "observed",
  "unconfirmed",
]);
export type ClubPostDateStatus = z.infer<typeof ClubPostDateStatusSchema>;

export const NewsSourceProviderSchema = z.enum([
  "tavily",
  "github_releases",
  "github_trending",
]);
export type NewsSourceProvider = z.infer<typeof NewsSourceProviderSchema>;

export const NewsContentStatusSchema = z.enum([
  "article_text",
  "snippet_only",
  "unavailable",
]);
export type NewsContentStatus = z.infer<typeof NewsContentStatusSchema>;

export const NewsItemTypeSchema = z.enum(["article", "release", "repository"]);
export type NewsItemType = z.infer<typeof NewsItemTypeSchema>;

export const GitHubTrendingPeriodSchema = z.enum(["daily", "weekly", "monthly"]);
export type GitHubTrendingPeriod = z.infer<typeof GitHubTrendingPeriodSchema>;

export const GitHubRepoSlugSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
    "repository phải có dạng owner/repo (ví dụ deepseek-ai/deepseek-harness).",
  )
  .refine((slug) => {
    const [owner, repo] = slug.split("/");
    return (
      owner !== "." &&
      owner !== ".." &&
      repo !== "." &&
      repo !== ".." &&
      !owner.startsWith(".") &&
      !repo.startsWith("..")
    );
  }, "repository không được chứa phân đoạn đường dẫn '.' hoặc '..'.");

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
  eventEndDate: z.string().trim().min(1).optional(),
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
  contentStatus: NewsContentStatusSchema.optional(),
  itemType: NewsItemTypeSchema.optional(),
  observedAt: z.string().trim().min(1).optional(),
  trendingPeriod: GitHubTrendingPeriodSchema.optional(),
  trendingListUrl: HttpUrlSchema.optional(),
  trendingStats: z.string().trim().min(1).optional(),
  releaseTag: z.string().trim().min(1).optional(),
  prerelease: z.boolean().optional(),
  author: z.string().trim().min(1).optional(),
  previewSnippet: z.string().trim().optional(),
});
export type ClubPost = z.infer<typeof ClubPostSchema>;

export function evaluateClubPostSelectable(post: ClubPost): {
  selectable: boolean;
  effectiveContentStatus: NewsContentStatus;
  reason?: string;
} {
  if (post.contentStatus === "snippet_only") {
    return {
      selectable: false,
      effectiveContentStatus: "snippet_only",
      reason: "Chờ bổ sung nội dung — mới chỉ có đoạn trích tìm kiếm (snippet_only)",
    };
  }
  if (post.contentStatus === "unavailable") {
    return {
      selectable: false,
      effectiveContentStatus: "unavailable",
      reason:
        post.reviewReason?.trim() ||
        "Chờ bổ sung nội dung — không đọc được nội dung đầy đủ từ trang gốc (unavailable)",
    };
  }
  if (post.sourceKind === "tavily_discovery" && post.contentStatus === undefined) {
    return {
      selectable: false,
      effectiveContentStatus: "snippet_only",
      reason:
        "Chờ bổ sung nội dung — kết quả Tavily cũ chưa trích xuất toàn văn (snippet_only)",
    };
  }
  if (post.text.trim().length < 10) {
    return {
      selectable: false,
      effectiveContentStatus: post.contentStatus ?? "unavailable",
      reason: "Chờ bổ sung nội dung — thiếu nội dung gốc (tối thiểu 10 ký tự)",
    };
  }
  return {
    selectable: true,
    effectiveContentStatus: post.contentStatus ?? "article_text",
  };
}

export const ClubPostSelectionSchema = ClubPostSchema.refine(
  (p) => evaluateClubPostSelectable(p).selectable,
  "Bài/mục tin được chọn cần có caption/nội dung gốc đầy đủ (tối thiểu 10 ký tự; không chấp nhận snippet_only, unavailable hoặc mục chỉ có link/tiêu đề).",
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
  provider: NewsSourceProviderSchema.default("tavily"),
  enabled: z.boolean().default(true),
  queries: z
    .array(z.string().trim().min(1, "Từ khóa tìm kiếm không được trống").max(200))
    .max(5, "Tối đa 5 từ khóa tìm kiếm cho mỗi nguồn.")
    .default([]),
  includeDomains: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  excludeDomains: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  includePathPrefixes: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  repository: GitHubRepoSlugSchema.optional(),
  trendingPeriod: GitHubTrendingPeriodSchema.optional(),
  trendingLanguage: z.string().trim().min(1).max(60).optional(),
  homepageUrl: HttpUrlSchema.optional(),
  maxResults: z.number().int().min(1).max(10).default(5),
  notes: z.string().trim().max(300).optional(),
});
export type ClubConfig = z.infer<typeof ClubConfigSchema>;

export const ClubRegistryFileSchema = z
  .object({
    version: z.literal(1).default(1),
    clubs: z.array(ClubConfigSchema).max(50, "Danh sách hỗ trợ tối đa 50 nguồn."),
  })
  .refine(
    (val) => {
      const ids = val.clubs.map((c) => c.clubId);
      return new Set(ids).size === ids.length;
    },
    "Danh sách clubs.json chứa clubId trùng lặp.",
  );
export type ClubRegistryFile = z.infer<typeof ClubRegistryFileSchema>;

export const NewsSourceConfigSchema = z
  .object({
    id: ClubIdSchema,
    name: z.string().trim().min(1, "Thiếu tên nguồn tin (name)").max(120),
    provider: NewsSourceProviderSchema.default("tavily"),
    enabled: z.boolean().default(true),
    queries: z
      .array(z.string().trim().min(1, "Từ khóa tìm kiếm không được trống").max(200))
      .max(5, "Tối đa 5 từ khóa tìm kiếm cho mỗi nguồn.")
      .default([]),
    includeDomains: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
    excludeDomains: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
    includePathPrefixes: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
    repository: GitHubRepoSlugSchema.optional(),
    trendingPeriod: GitHubTrendingPeriodSchema.optional(),
    trendingLanguage: z.string().trim().min(1).max(60).optional(),
    homepageUrl: HttpUrlSchema.optional(),
    maxResults: z.number().int().min(1).max(10).default(5),
    notes: z.string().trim().max(300).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.provider === "tavily" && val.queries.length < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["queries"],
        message: "Nguồn tavily cần ít nhất 1 từ khóa tìm kiếm trong queries.",
      });
    }
    if (val.provider === "github_releases" && !val.repository) {
      ctx.addIssue({
        code: "custom",
        path: ["repository"],
        message: "Nguồn github_releases bắt buộc có repository dạng owner/repo.",
      });
    }
  });
export type NewsSourceConfig = z.infer<typeof NewsSourceConfigSchema>;

export const NewsSourcesRegistrySchema = z
  .object({
    version: z.literal(1).default(1),
    sources: z.array(NewsSourceConfigSchema).max(50, "Danh sách hỗ trợ tối đa 50 nguồn tin."),
  })
  .refine(
    (val) => {
      const ids = val.sources.map((s) => s.id);
      return new Set(ids).size === ids.length;
    },
    "Danh sách news-sources.json chứa id nguồn trùng lặp.",
  );
export type NewsSourcesRegistry = z.infer<typeof NewsSourcesRegistrySchema>;
