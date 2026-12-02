import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../utils/fs.ts";
import { collectCocSaiGonProjects } from "./coc-sai-gon.ts";
import {
  ClubScanBundleSchema,
  ScanWindowSchema,
  type ClubPost,
  type ClubScanBundle,
  type ClubScanItemError,
  type ClubScanResult,
  type ClubScanStatus,
  type ClubSourceKind,
  type ScanWindow,
} from "./contracts.ts";
import { deduplicateClubPosts } from "./sources.ts";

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

/**
 * Validates YYYY-MM-DD strings and returns a ScanWindow in Asia/Ho_Chi_Minh.
 */
export function validateScanWindow(from: string, to: string): ScanWindow {
  const parsed = ScanWindowSchema.parse({ from, to, timezone: "Asia/Ho_Chi_Minh" });
  parseCalendarDateUtc(parsed.from);
  parseCalendarDateUtc(parsed.to);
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

export async function scanClubs(
  window: ScanWindow,
  options: {
    adapters?: Array<{
      clubId: string;
      clubName: string;
      sourceKind: ClubSourceKind;
      run: ClubScanAdapterFn;
    }>;
    fetchImpl?: typeof fetch;
    now?: Date;
  } = {},
): Promise<ClubScanBundle> {
  const now = options.now ?? new Date();
  const scannedAt = now.toISOString();
  const adapters = options.adapters ?? [
    {
      clubId: "coc-sai-gon",
      clubName: "Cóc Sài Gòn",
      sourceKind: "club_website" as const,
      run: (w: ScanWindow) =>
        collectCocSaiGonProjects(w, { fetchImpl: options.fetchImpl, now }),
    },
  ];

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

/**
 * Persists a scan bundle atomically under <outDir>/<YYYY-Www>/<timestamp>-<rand>.json.
 */
export function saveClubScanBundle(outDir: string, bundle: ClubScanBundle): string {
  const weekKey = getIsoWeekKey(bundle.window.from);
  const stamp = bundle.scannedAt.replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  const targetPath = path.join(outDir, weekKey, `scan-${stamp}-${rand}.json`);
  writeJsonAtomic(targetPath, bundle);
  return targetPath;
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
  if (post.publishedAt) {
    const vnDate = formatVietnamDate(new Date(post.publishedAt));
    if (/^\d{4}-\d{2}-\d{2}$/.test(vnDate)) return vnDate;
  }
  if (post.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(post.eventDate)) {
    return post.eventDate;
  }
  return undefined;
}

/**
 * Loads and merges scan files from the overlapping ISO-week folders inside `clubNewsDir`.
 * Keeps previously saved posts when a newer scan fails, and reflects latest caption revisions.
 */
export function loadWeeklyClubNews(clubNewsDir: string, window: ScanWindow): WeeklyClubNewsFeed {
  const weekKeys = getOverlappingIsoWeekKeys(window);
  const bundles: ClubScanBundle[] = [];

  for (const key of weekKeys) {
    const weekDir = path.join(clubNewsDir, key);
    if (!fs.existsSync(weekDir)) continue;
    const files = fs
      .readdirSync(weekDir)
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .sort();
    for (const file of files) {
      try {
        const raw = readJsonFile(path.join(weekDir, file));
        bundles.push(ClubScanBundleSchema.parse(raw));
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

  const deduped = deduplicateClubPosts(collectedPosts).filter((p) => {
    if (p.dateStatus === "unconfirmed") return true;
    const d = getPostFilterDate(p);
    if (!d) return true;
    return d >= window.from && d <= window.to;
  });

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
