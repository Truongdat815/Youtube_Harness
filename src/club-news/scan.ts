import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../config.ts";
import { assertPathWithinBaseDir, readJsonFile, writeJsonAtomic } from "../utils/fs.ts";
import { sha256Short } from "../utils/text.ts";
import {
  ClubNewsSelectionInputSchema,
  ClubPostsSelectionArraySchema,
  ClubScanBundleSchema,
  ScanWindowSchema,
  evaluateClubPostSelectable,
  type ClubNewsArchiveStatus,
  type ClubNewsSelectionInput,
  type ClubPost,
  type ClubPostDateStatus,
  type ClubScanBundle,
  type ClubScanItemError,
  type ClubScanResult,
  type ClubScanStatus,
  type ClubSourceKind,
  type GitHubTrendingPeriod,
  type NewsContentStatus,
  type NewsItemType,
  type NewsSourceConfig,
  type ScanWindow,
} from "./contracts.ts";
import { collectGitHubReleases } from "./github-releases.ts";
import { collectGitHubTrending } from "./github-trending.ts";
import { loadNewsSourcesRegistry, selectNewsSourcesForScan } from "./registry.ts";
import { deduplicateClubPosts, getClubPostDedupKey } from "./sources.ts";
import { collectClubNewsViaTavily, type TavilyClubSearchConfig } from "./tavily-club.ts";

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function toVietnamClockDate(date: Date): Date {
  return new Date(date.getTime() + VIETNAM_OFFSET_MS);
}

/**
 * Formats a Date as YYYY-MM-DD in Asia/Ho_Chi_Minh (UTC+7), independent of host OS timezone.
 */
export function formatVietnamDate(date: Date): string {
  const vn = toVietnamClockDate(date);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const d = String(vn.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseCalendarDateUtc(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`Ngày không tồn tại trong lịch: ${dateStr}`);
  }
  return dt;
}

function formatUtcDate(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const MAX_SCAN_WINDOW_DAYS = 366;

/**
 * Validates YYYY-MM-DD strings and returns a ScanWindow in Asia/Ho_Chi_Minh.
 */
export function validateScanWindow(from: string, to: string): ScanWindow {
  const parsed = ScanWindowSchema.parse({ from, to, timezone: "Asia/Ho_Chi_Minh" });
  const start = parseCalendarDateUtc(parsed.from);
  const end = parseCalendarDateUtc(parsed.to);
  const spanDays = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  if (spanDays > MAX_SCAN_WINDOW_DAYS) {
    throw new Error(
      `Khoảng ngày quét quá dài (${spanDays} ngày). Tối đa cho phép ${MAX_SCAN_WINDOW_DAYS} ngày.`,
    );
  }
  return parsed;
}

/**
 * Computes Monday..Sunday week window in Asia/Ho_Chi_Minh (UTC+7) for `now`.
 */
export function getVietnamWeekWindow(now = new Date()): ScanWindow {
  const vn = toVietnamClockDate(now);
  const todayUtc = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()));
  const dayOfWeek = todayUtc.getUTCDay(); // 0=Sun..6=Sat
  const offsetFromMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const monday = new Date(todayUtc.getTime() - offsetFromMonday * DAY_MS);
  const sunday = new Date(monday.getTime() + 6 * DAY_MS);
  return {
    from: formatUtcDate(monday),
    to: formatUtcDate(sunday),
    timezone: "Asia/Ho_Chi_Minh",
  };
}

/**
 * Returns the 7-day window immediately preceding `window`.
 */
export function getPreviousWeekWindow(window: ScanWindow): ScanWindow {
  const fromDt = parseCalendarDateUtc(window.from);
  const prevFrom = new Date(fromDt.getTime() - 7 * DAY_MS);
  const prevTo = new Date(fromDt.getTime() - DAY_MS);
  return {
    from: formatUtcDate(prevFrom),
    to: formatUtcDate(prevTo),
    timezone: window.timezone,
  };
}

/**
 * Computes ISO-8601 week folder key (YYYY-Www) for a YYYY-MM-DD date string.
 */
export function getIsoWeekKey(dateStr: string): string {
  const dt = parseCalendarDateUtc(dateStr);
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Lists all ISO week keys overlapping [window.from, window.to].
 */
export function getOverlappingIsoWeekKeys(window: ScanWindow): string[] {
  const start = parseCalendarDateUtc(window.from);
  const end = parseCalendarDateUtc(window.to);
  const keys: string[] = [];
  const seen = new Set<string>();
  for (let t = start.getTime(); t <= end.getTime(); t += DAY_MS) {
    const key = getIsoWeekKey(formatUtcDate(new Date(t)));
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  const endKey = getIsoWeekKey(window.to);
  if (!seen.has(endKey)) keys.push(endKey);
  return keys;
}

export type ClubScanAdapterFn = (window: ScanWindow) => Promise<ClubScanResult>;

export interface ClubScanExecutionOptions {
  clubsFilePath?: string;
  clubIds?: string[];
  projectRoot?: string;
  envFilePath?: string;
  searchConfig?: TavilyClubSearchConfig;
  githubApiBaseUrl?: string;
  githubTrendingBaseUrl?: string;
  githubToken?: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}

function readOptionalTavilySearchConfig(options: ClubScanExecutionOptions): TavilyClubSearchConfig {
  if (options.searchConfig) {
    return {
      searchApiKey: options.searchConfig.searchApiKey,
      searchBaseUrl: options.searchConfig.searchBaseUrl,
      extractBaseUrl: options.searchConfig.extractBaseUrl,
      searchTimeoutMs: options.searchConfig.searchTimeoutMs,
    };
  }
  const loaded = loadConfig({
    mode: "live",
    envFilePath:
      options.envFilePath ??
      (options.projectRoot ? path.join(options.projectRoot, ".env") : undefined),
    preferFileEnv: true,
  });
  return {
    searchApiKey: loaded.searchApiKey,
    searchBaseUrl: loaded.searchBaseUrl,
    searchTimeoutMs: loaded.searchTimeoutMs,
  };
}

function sourceKindForProvider(provider: NewsSourceConfig["provider"]): ClubSourceKind {
  if (provider === "github_releases") return "github_releases";
  if (provider === "github_trending") return "github_trending";
  return "tavily_discovery";
}

function runSourceScan(
  source: NewsSourceConfig,
  window: ScanWindow,
  options: ClubScanExecutionOptions,
  now: Date,
  latest?: number,
): Promise<ClubScanResult> {
  if (source.provider === "github_releases") {
    return collectGitHubReleases(source, window, {
      fetchImpl: options.fetchImpl,
      apiBaseUrl: options.githubApiBaseUrl,
      githubToken: options.githubToken,
      now,
      latest,
    });
  }
  if (source.provider === "github_trending") {
    return collectGitHubTrending(source, window, {
      fetchImpl: options.fetchImpl,
      trendingBaseUrl: options.githubTrendingBaseUrl,
      apiBaseUrl: options.githubApiBaseUrl,
      githubToken: options.githubToken,
      now,
      latest,
    });
  }
  const searchConfig = readOptionalTavilySearchConfig(options);
  return collectClubNewsViaTavily(source, window, {
    ...searchConfig,
    fetchImpl: options.fetchImpl,
    now,
    latest,
  });
}

export async function scanClubs(
  window: ScanWindow,
  options: ClubScanExecutionOptions & {
    adapters?: Array<{
      clubId: string;
      clubName: string;
      sourceKind: ClubSourceKind;
      run: ClubScanAdapterFn;
    }>;
  } = {},
): Promise<ClubScanBundle> {
  const now = options.now ?? new Date();
  const scannedAt = now.toISOString();

  const adapters =
    options.adapters ??
    (() => {
      const { registry } = loadNewsSourcesRegistry(options.projectRoot ?? process.cwd(), {
        customPath: options.clubsFilePath,
      });
      const selectedSources = selectNewsSourcesForScan(registry, options.clubIds);
      return selectedSources.map((source) => ({
        clubId: source.id,
        clubName: source.name,
        sourceKind: sourceKindForProvider(source.provider),
        run: (w: ScanWindow) => runSourceScan(source, w, options, now),
      }));
    })();

  const results: ClubScanResult[] = [];
  for (const adapter of adapters) {
    try {
      const res = await adapter.run(window);
      results.push(res);
    } catch (err) {
      results.push({
        clubId: adapter.clubId,
        clubName: adapter.clubName,
        sourceKind: adapter.sourceKind,
        window,
        scannedAt,
        status: "failed",
        posts: [],
        errors: [{ message: err instanceof Error ? err.message : String(err) }],
      });
    }
  }

  return {
    scannedAt,
    window,
    results,
  };
}

export async function scanLatestClubs(
  limit = 5,
  options: ClubScanExecutionOptions = {},
): Promise<ClubScanBundle> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("Số bài mới nhất (latest) phải là số nguyên từ 1 đến 20.");
  }
  const now = options.now ?? new Date();
  const scannedAt = now.toISOString();
  const fallbackWindow = getVietnamWeekWindow(now);
  const { registry } = loadNewsSourcesRegistry(options.projectRoot ?? process.cwd(), {
    customPath: options.clubsFilePath,
  });
  const selectedSources = selectNewsSourcesForScan(registry, options.clubIds);

  const results: ClubScanResult[] = [];
  for (const source of selectedSources) {
    try {
      const res = await runSourceScan(source, fallbackWindow, options, now, limit);
      results.push(res);
    } catch (err) {
      results.push({
        clubId: source.id,
        clubName: source.name,
        sourceKind: sourceKindForProvider(source.provider),
        window: fallbackWindow,
        scannedAt,
        status: "failed",
        posts: [],
        errors: [{ message: err instanceof Error ? err.message : String(err) }],
      });
    }
  }

  const allDates = results
    .flatMap((r) => r.posts)
    .map((p) => getPostFilterDate(p))
    .filter((d): d is string => Boolean(d))
    .sort((a, b) => a.localeCompare(b));

  const combinedWindow =
    allDates.length > 0
      ? {
          from: allDates[0],
          to: allDates[allDates.length - 1],
          timezone: "Asia/Ho_Chi_Minh",
        }
      : fallbackWindow;

  return {
    scannedAt,
    window: combinedWindow,
    results,
  };
}

/**
 * Persists a scan bundle atomically under <outDir>/<YYYY-Www>/<timestamp>-<rand>.json.
 * For multi-week / `--latest` bundles, also indexes into the newest / post-overlapped week folders
 * (capped at 6 distinct weeks) so current-week queries always find freshly scanned items.
 */
export function saveClubScanBundle(outDir: string, bundle: ClubScanBundle): string {
  const primaryWeekKey = getIsoWeekKey(bundle.window.from);
  const stamp = bundle.scannedAt.replace(/[^0-9]/g, "").slice(0, 14) || "00000000000000";
  const rand = crypto.randomBytes(3).toString("hex");
  const fileName = `scan-${stamp}-${rand}.json`;
  const primaryPath = assertPathWithinBaseDir(path.join(primaryWeekKey, fileName), outDir);
  writeJsonAtomic(primaryPath, bundle);

  const extraWeekKeys = new Set<string>();
  const endWeekKey = getIsoWeekKey(bundle.window.to);
  if (endWeekKey !== primaryWeekKey) extraWeekKeys.add(endWeekKey);
  const scannedDateVn = formatVietnamDate(new Date(bundle.scannedAt));
  if (/^\d{4}-\d{2}-\d{2}$/.test(scannedDateVn)) {
    const scanWeekKey = getIsoWeekKey(scannedDateVn);
    if (scanWeekKey !== primaryWeekKey) extraWeekKeys.add(scanWeekKey);
  }
  for (const res of bundle.results) {
    for (const p of res.posts) {
      const d = getPostFilterDate(p);
      if (d) {
        const k = getIsoWeekKey(d);
        if (k !== primaryWeekKey) extraWeekKeys.add(k);
      }
      if (extraWeekKeys.size >= 5) break;
    }
    if (extraWeekKeys.size >= 5) break;
  }

  for (const extraKey of extraWeekKeys) {
    const extraPath = assertPathWithinBaseDir(path.join(extraKey, fileName), outDir);
    writeJsonAtomic(extraPath, bundle);
  }
  return primaryPath;
}

export interface ClubStatusSummary {
  clubId: string;
  clubName: string;
  sourceKind: ClubSourceKind;
  status: ClubScanStatus;
  scannedAt: string;
  errors: ClubScanItemError[];
  postCount: number;
}

export interface WeeklyClubNewsFeed {
  window: ScanWindow;
  previousWindow: ScanWindow;
  allSucceeded: boolean;
  clubs: ClubStatusSummary[];
  posts: ClubPost[];
}

function getPostFilterDate(post: ClubPost): string | undefined {
  if (post.dateStatus === "observed" && post.observedAt) {
    const vnDate = formatVietnamDate(new Date(post.observedAt));
    if (/^\d{4}-\d{2}-\d{2}$/.test(vnDate)) return vnDate;
  }
  if (post.publishedAt) {
    const vnDate = formatVietnamDate(new Date(post.publishedAt));
    if (/^\d{4}-\d{2}-\d{2}$/.test(vnDate)) return vnDate;
  }
  if (post.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(post.eventDate)) {
    return post.eventDate;
  }
  return undefined;
}

function comparePostsNewestFirst(a: ClubPost, b: ClubPost): number {
  const aDate = getPostFilterDate(a);
  const bDate = getPostFilterDate(b);
  if (aDate && !bDate) return -1;
  if (!aDate && bDate) return 1;
  if (aDate && bDate) {
    const dateCmp = bDate.localeCompare(aDate);
    if (dateCmp !== 0) return dateCmp;
  }
  return (a.providerPostId ?? a.url).localeCompare(b.providerPostId ?? b.url);
}

function normalizeFlexibleCalendarDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const dmy = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  return undefined;
}

function isoWeekRangeUtc(weekKey: string): { from: string; to: string } | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7;
  const week1Monday = jan4.getTime() - (jan4Dow - 1) * DAY_MS;
  const startMs = week1Monday + (week - 1) * 7 * DAY_MS;
  const endMs = startMs + 6 * DAY_MS;
  return {
    from: formatUtcDate(new Date(startMs)),
    to: formatUtcDate(new Date(endMs)),
  };
}

/**
 * Loads and merges scan files from the overlapping ISO-week folders inside `clubNewsDir`.
 * Keeps previously saved posts when a newer scan fails, and reflects latest caption revisions.
 */
export function loadWeeklyClubNews(clubNewsDir: string, window: ScanWindow): WeeklyClubNewsFeed {
  const bundles: ClubScanBundle[] = [];

  // List only existing YYYY-Www directories on disk to avoid O(windowDays) filesystem probes
  const candidateWeekDirs: string[] = [];
  if (fs.existsSync(clubNewsDir)) {
    for (const entry of fs.readdirSync(clubNewsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const range = isoWeekRangeUtc(entry.name);
      if (!range) continue;
      if (range.to >= window.from && range.from <= window.to) {
        candidateWeekDirs.push(entry.name);
      }
    }
  }
  candidateWeekDirs.sort();

  const seenBundleKeys = new Set<string>();
  for (const key of candidateWeekDirs) {
    const weekDir = path.join(clubNewsDir, key);
    const files = fs
      .readdirSync(weekDir)
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .sort();
    for (const file of files) {
      if (seenBundleKeys.has(file)) continue;
      try {
        const raw = readJsonFile(path.join(weekDir, file));
        bundles.push(ClubScanBundleSchema.parse(raw));
        seenBundleKeys.add(file);
      } catch {
        // Ignore corrupt/non-bundle JSON files so archive remains readable
      }
    }
  }

  bundles.sort((a, b) => a.scannedAt.localeCompare(b.scannedAt));

  const latestClubState = new Map<string, ClubStatusSummary>();
  const collectedPosts: ClubPost[] = [];

  for (const bundle of bundles) {
    for (const res of bundle.results) {
      latestClubState.set(res.clubId, {
        clubId: res.clubId,
        clubName: res.clubName,
        sourceKind: res.sourceKind,
        status: res.status,
        scannedAt: res.scannedAt,
        errors: res.errors,
        postCount: 0,
      });
      for (const p of res.posts) {
        collectedPosts.push(p);
      }
    }
  }

  const deduped = deduplicateClubPosts(collectedPosts)
    .filter((p) => {
      if (p.dateStatus === "unconfirmed") return true;
      const d = getPostFilterDate(p);
      if (!d) return true;
      if (d >= window.from && d <= window.to) return true;
      // Preserve multi-day events overlapping the window or deadline-matched items
      const endDate = normalizeFlexibleCalendarDate(p.eventEndDate);
      if (endDate && d <= window.to && endDate >= window.from) return true;
      const deadline = normalizeFlexibleCalendarDate(p.registrationDeadline);
      if (deadline && deadline >= window.from && deadline <= window.to) return true;
      return false;
    })
    .sort(comparePostsNewestFirst);

  const countByClub = new Map<string, number>();
  for (const p of deduped) {
    countByClub.set(p.clubId, (countByClub.get(p.clubId) ?? 0) + 1);
  }
  for (const club of latestClubState.values()) {
    club.postCount = countByClub.get(club.clubId) ?? 0;
  }

  const clubs = [...latestClubState.values()];
  const allSucceeded =
    clubs.length > 0 && clubs.every((c) => c.status === "complete");

  return {
    window,
    previousWindow: getPreviousWeekWindow(window),
    allSucceeded,
    clubs,
    posts: deduped,
  };
}

export interface ClubNewsSelectionPreview {
  postId: string;
  clubId: string;
  clubName: string;
  title: string;
  url: string;
  sourceKind: ClubSourceKind;
  publishedAt?: string;
  eventDate?: string;
  observedAt?: string;
  registrationDeadline?: string;
  organizer?: string;
  author?: string;
  dateStatus: ClubPostDateStatus;
  listingStatus?: string;
  contentStatus: NewsContentStatus;
  itemType?: NewsItemType;
  trendingPeriod?: GitHubTrendingPeriod;
  trendingListUrl?: string;
  trendingStats?: string;
  releaseTag?: string;
  prerelease?: boolean;
  needsReview: boolean;
  reviewReason?: string;
  selectable: boolean;
  unselectableReason?: string;
  textPreview: string;
}

export interface ClubNewsSelectionListing {
  window: ScanWindow;
  previousWindow: ScanWindow;
  archiveStatus: ClubNewsArchiveStatus;
  allSucceeded: boolean;
  clubs: ClubStatusSummary[];
  posts: ClubNewsSelectionPreview[];
}

export interface ClubNewsRefreshListing extends ClubNewsSelectionListing {
  savedPath: string;
  refreshed: true;
  fallbackUsed?: "latest";
  requestedWindow?: ScanWindow;
}

/**
 * Generates a deterministic selection ID from dedup key and content fields that affect the script.
 * Any caption/date/organizer edit yields a new postId, forcing re-selection.
 */
export function computeClubPostSelectionId(post: ClubPost): string {
  const canonical = {
    dedupKey: getClubPostDedupKey(post),
    title: post.title.trim(),
    text: post.text.trim(),
    url: post.url.trim(),
    organizer: post.organizer ?? "",
    publishedAt: post.publishedAt ?? "",
    eventDate: post.eventDate ?? "",
    observedAt: post.observedAt ?? "",
    contentStatus: post.contentStatus ?? "",
    registrationDeadline: post.registrationDeadline ?? "",
  };
  return `CN-${sha256Short(JSON.stringify(canonical), 12)}`;
}

/**
 * Lists weekly club/tech news with deterministic postIds, contentStatus eligibility, and archive status.
 */
export function listClubNewsForSelection(
  clubNewsDir: string,
  window: ScanWindow,
): ClubNewsSelectionListing {
  const validWindow = validateScanWindow(window.from, window.to);
  const feed = loadWeeklyClubNews(clubNewsDir, validWindow);

  const archiveStatus: ClubNewsArchiveStatus =
    feed.clubs.length === 0
      ? "missing_archive"
      : !feed.allSucceeded
        ? "partial_or_failed"
        : feed.posts.length === 0
          ? "empty"
          : "ready";

  const posts: ClubNewsSelectionPreview[] = feed.posts.map((post) => {
    const trimmedText = post.text.trim();
    const eligibility = evaluateClubPostSelectable(post);
    const needsReview = Boolean(post.needsReview || !eligibility.selectable);
    const reviewReason = post.reviewReason ?? eligibility.reason;

    return {
      postId: computeClubPostSelectionId(post),
      clubId: post.clubId,
      clubName: post.clubName ?? post.clubId,
      title: post.title,
      url: post.url,
      sourceKind: post.sourceKind,
      publishedAt: post.publishedAt,
      eventDate: post.eventDate,
      observedAt: post.observedAt,
      registrationDeadline: post.registrationDeadline,
      organizer: post.organizer,
      author: post.author,
      dateStatus:
        post.dateStatus ??
        (post.observedAt
          ? "observed"
          : post.publishedAt
            ? "published"
            : post.eventDate
              ? "event_date"
              : "unconfirmed"),
      listingStatus: post.listingStatus,
      contentStatus: eligibility.effectiveContentStatus,
      itemType: post.itemType,
      trendingPeriod: post.trendingPeriod,
      trendingListUrl: post.trendingListUrl,
      trendingStats: post.trendingStats,
      releaseTag: post.releaseTag,
      prerelease: post.prerelease,
      needsReview,
      reviewReason,
      selectable: eligibility.selectable,
      unselectableReason: eligibility.selectable ? undefined : eligibility.reason,
      textPreview: (post.previewSnippet || trimmedText).slice(0, 220),
    };
  });

  return {
    window: feed.window,
    previousWindow: feed.previousWindow,
    archiveStatus,
    allSucceeded: feed.allSucceeded,
    clubs: feed.clubs,
    posts,
  };
}

/**
 * Resolves 1..5 postIds against the weekly archive, verifying each ID exists, is unchanged, and has eligible content.
 */
export function resolveClubNewsSelection(
  clubNewsDir: string,
  selection: ClubNewsSelectionInput,
): ClubPost[] {
  const parsed = ClubNewsSelectionInputSchema.parse(selection);
  const validWindow = validateScanWindow(parsed.window.from, parsed.window.to);
  const feed = loadWeeklyClubNews(clubNewsDir, validWindow);

  if (feed.clubs.length === 0) {
    throw new Error(
      `Kho tin tuần ${validWindow.from}..${validWindow.to} chưa có lượt quét hợp lệ. Hãy chạy scan-news trước.`,
    );
  }

  const byPostId = new Map<string, ClubPost>();
  for (const post of feed.posts) {
    byPostId.set(computeClubPostSelectionId(post), post);
  }

  const selected: ClubPost[] = [];
  for (const postId of parsed.postIds) {
    const found = byPostId.get(postId);
    if (!found) {
      throw new Error(
        `Không tìm thấy mã bài "${postId}" trong kho tuần ${validWindow.from}..${validWindow.to} (mã sai hoặc nội dung bài đã thay đổi kể từ lúc xem — hãy gọi lại news-list để chọn lại).`,
      );
    }
    const eligibility = evaluateClubPostSelectable(found);
    if (!eligibility.selectable) {
      throw new Error(
        `Mục "${postId}" (${found.title}) chưa đủ nội dung hoặc chưa đủ điều kiện đưa vào phiên viết: ${eligibility.reason ?? "Chờ bổ sung nội dung"}.`,
      );
    }
    selected.push(found);
  }

  return ClubPostsSelectionArraySchema.parse(selected);
}

function filterListingByClubIds(
  listing: ClubNewsSelectionListing,
  clubIds?: string[],
): ClubNewsSelectionListing {
  if (!clubIds || clubIds.length === 0) {
    return listing;
  }
  const wanted = new Set(clubIds.map((id) => id.trim().toLowerCase()).filter(Boolean));
  const clubs = listing.clubs.filter((c) => wanted.has(c.clubId.toLowerCase()));
  const posts = listing.posts.filter((p) => wanted.has(p.clubId.toLowerCase()));
  const allSucceeded = clubs.length > 0 && clubs.every((c) => c.status === "complete");
  const archiveStatus: ClubNewsArchiveStatus =
    clubs.length === 0
      ? "missing_archive"
      : !allSucceeded
        ? "partial_or_failed"
        : posts.length === 0
          ? "empty"
          : "ready";
  return {
    ...listing,
    clubs,
    posts,
    allSucceeded,
    archiveStatus,
  };
}

/**
 * Live-scans club news across configured clubs via Tavily (either a specific window or top N latest posts),
 * saves the bundle atomically under `clubNewsDir`, and returns selectable previews ready for `clubNewsSelection`.
 */
export async function refreshAndListClubNews(
  clubNewsDir: string,
  options: ClubScanExecutionOptions & {
    window?: ScanWindow;
    latest?: number;
    fallbackToLatestIfEmpty?: number;
  } = {},
): Promise<ClubNewsRefreshListing> {
  const now = options.now ?? new Date();

  if (options.latest !== undefined) {
    const bundle = await scanLatestClubs(options.latest, options);
    const savedPath = saveClubScanBundle(clubNewsDir, bundle);
    const rawListing = listClubNewsForSelection(clubNewsDir, bundle.window);
    const filtered = filterListingByClubIds(rawListing, options.clubIds);
    const maxPosts = Math.min(30, options.latest * Math.max(1, bundle.results.length));
    return {
      ...filtered,
      posts: filtered.posts.slice(0, maxPosts),
      savedPath,
      refreshed: true,
    };
  }

  const targetWindow = options.window
    ? validateScanWindow(options.window.from, options.window.to)
    : getVietnamWeekWindow(now);
  const bundle = await scanClubs(targetWindow, options);
  const savedPath = saveClubScanBundle(clubNewsDir, bundle);
  const listing = filterListingByClubIds(
    listClubNewsForSelection(clubNewsDir, targetWindow),
    options.clubIds,
  );

  if (options.fallbackToLatestIfEmpty !== undefined && listing.archiveStatus === "empty") {
    const latestBundle = await scanLatestClubs(options.fallbackToLatestIfEmpty, options);
    const latestSavedPath = saveClubScanBundle(clubNewsDir, latestBundle);
    const latestListing = filterListingByClubIds(
      listClubNewsForSelection(clubNewsDir, latestBundle.window),
      options.clubIds,
    );
    const maxPosts = Math.min(
      30,
      options.fallbackToLatestIfEmpty * Math.max(1, latestBundle.results.length),
    );
    return {
      ...latestListing,
      posts: latestListing.posts.slice(0, maxPosts),
      savedPath: latestSavedPath,
      refreshed: true,
      fallbackUsed: "latest",
      requestedWindow: targetWindow,
    };
  }

  return {
    ...listing,
    savedPath,
    refreshed: true,
  };
}
