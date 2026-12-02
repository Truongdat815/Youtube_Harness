import { isConfiguredSecret } from "../config.ts";
import { DEFAULT_API_SETTINGS } from "../constants.ts";
import { redactSecret } from "../utils/text.ts";
import { extractDomain, normalizeHttpUrl } from "../utils/url.ts";
import type {
  ClubConfig,
  ClubPost,
  ClubScanItemError,
  ClubScanResult,
  ScanWindow,
} from "./contracts.ts";
import { deduplicateClubPosts } from "./sources.ts";

export interface TavilyClubSearchConfig {
  searchApiKey: string;
  searchBaseUrl?: string;
  searchTimeoutMs?: number;
}

interface RawTavilyClubHit {
  title?: unknown;
  url?: unknown;
  content?: unknown;
  raw_content?: unknown;
  author?: unknown;
  published_date?: unknown;
  score?: unknown;
}

interface RawTavilyClubResponse {
  results?: unknown;
}

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function toVnCalendarDate(isoOrDate: string): string | undefined {
  if (ISO_DATE_ONLY_REGEX.test(isoOrDate)) return isoOrDate;
  const ts = Date.parse(isoOrDate);
  if (!Number.isFinite(ts)) return undefined;
  const vn = new Date(ts + VIETNAM_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const d = String(vn.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parsePublishedDate(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (ISO_DATE_ONLY_REGEX.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() + 1 === m &&
      dt.getUTCDate() === d
    ) {
      return trimmed;
    }
    return undefined;
  }
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return undefined;
  return new Date(ts).toISOString();
}

export async function collectClubNewsViaTavily(
  club: ClubConfig,
  window: ScanWindow,
  options: TavilyClubSearchConfig & {
    fetchImpl?: typeof fetch;
    now?: Date;
    latest?: number;
  },
): Promise<ClubScanResult> {
  if (
    options.latest !== undefined &&
    (!Number.isInteger(options.latest) || options.latest < 1 || options.latest > 20)
  ) {
    throw new Error("Số bài mới nhất (latest) phải là số nguyên từ 1 đến 20.");
  }

  const now = options.now ?? new Date();
  const scannedAt = now.toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = (options.searchBaseUrl ?? DEFAULT_API_SETTINGS.searchBaseUrl).trim();
  const timeoutMs =
    Number.isFinite(options.searchTimeoutMs) && (options.searchTimeoutMs ?? 0) > 0
      ? Number(options.searchTimeoutMs)
      : DEFAULT_API_SETTINGS.searchTimeoutMs;

  if (!isConfiguredSecret(options.searchApiKey)) {
    return {
      clubId: club.clubId,
      clubName: club.clubName,
      sourceKind: "tavily_discovery",
      window,
      scannedAt,
      status: "failed",
      posts: [],
      errors: [
        {
          message:
            "Thiếu SEARCH_API_KEY (Tavily API key) trong file .env để quét web các CLB.",
        },
      ],
    };
  }

  const perClubLimit = options.latest ?? club.maxResults ?? 5;
  const maxResultsPerQuery = Math.min(10, Math.max(perClubLimit, 5));
  const collected: ClubPost[] = [];
  const errors: ClubScanItemError[] = [];

  for (const rawQuery of club.queries) {
    const cleanQuery = rawQuery.replace(/\s+/g, " ").trim().slice(0, 400).trim();
    if (!cleanQuery) continue;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const payloadBody: Record<string, unknown> = {
        api_key: options.searchApiKey,
        query: cleanQuery,
        search_depth: "advanced",
        max_results: maxResultsPerQuery,
        include_answer: false,
        include_raw_content: false,
      };
      if (club.includeDomains.length > 0) {
        payloadBody.include_domains = club.includeDomains;
      }
      if (club.excludeDomains.length > 0) {
        payloadBody.exclude_domains = club.excludeDomains;
      }

      const response = await fetchImpl(baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.searchApiKey}`,
        },
        body: JSON.stringify(payloadBody),
        signal: controller.signal,
      });

      if (!response.ok) {
        const bodyText = redactSecret(
          await response.text().catch(() => ""),
          options.searchApiKey,
        );
        errors.push({
          itemId: cleanQuery,
          url: baseUrl,
          message: `Tavily lỗi HTTP ${response.status} khi tìm "${cleanQuery}": ${bodyText.slice(0, 180)}`,
        });
        continue;
      }

      let data: RawTavilyClubResponse;
      try {
        data = (await response.json()) as RawTavilyClubResponse;
      } catch (parseErr) {
        errors.push({
          itemId: cleanQuery,
          url: baseUrl,
          message: `Tavily trả về JSON không hợp lệ cho "${cleanQuery}": ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        });
        continue;
      }

      const results = Array.isArray(data?.results) ? (data.results as RawTavilyClubHit[]) : [];
      for (const item of results) {
        if (!item || typeof item !== "object") continue;
        const cleanUrl = normalizeHttpUrl(typeof item.url === "string" ? item.url : undefined);
        if (!cleanUrl) continue;

        const baseContent = typeof item.content === "string" ? item.content.trim() : "";
        const rawSnippet = typeof item.raw_content === "string" ? item.raw_content.trim() : "";
        const text = (baseContent || rawSnippet).slice(0, 1500);
        const missingContent = text.length < 10;
        const publishedAt = parsePublishedDate(item.published_date);

        if (options.latest === undefined && publishedAt) {
          const vnDate = toVnCalendarDate(publishedAt);
          if (vnDate && (vnDate < window.from || vnDate > window.to)) {
            continue;
          }
        }

        const domain = extractDomain(cleanUrl);
        const title =
          (typeof item.title === "string" && item.title.trim()) ||
          domain ||
          club.clubName;
        const organizer =
          (typeof item.author === "string" && item.author.trim()) || club.clubName;

        const reviewReason = missingContent
          ? "Chỉ có tiêu đề hoặc đoạn trích quá ngắn (< 10 ký tự), cần bổ sung caption gốc trước khi đưa vào phiên"
          : !publishedAt
            ? "Tìm qua Tavily (chưa xác nhận ngày đăng) — cần đối chiếu link gốc trước khi duyệt"
            : "Tìm qua Tavily — cần đối chiếu link gốc trước khi duyệt";

        collected.push({
          clubId: club.clubId,
          clubName: club.clubName,
          url: cleanUrl,
          title,
          text,
          sourceKind: "tavily_discovery",
          publishedAt,
          retrievedAt: scannedAt,
          organizer,
          dateStatus: publishedAt ? "published" : "unconfirmed",
          originConfirmed: false,
          needsReview: true,
          reviewReason,
        });
      }
    } catch (err) {
      const msg =
        controller.signal.aborted || (err instanceof Error && err.name === "AbortError")
          ? `Tavily vượt quá thời gian chờ (${timeoutMs}ms) cho truy vấn "${cleanQuery}".`
          : redactSecret(
              err instanceof Error ? err.message : String(err),
              options.searchApiKey,
            );
      errors.push({
        itemId: cleanQuery,
        url: baseUrl,
        message: msg,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  const deduped = deduplicateClubPosts(collected);
  const indexed = deduped.map((post, idx) => ({
    post,
    idx,
    ts: post.publishedAt ? Date.parse(post.publishedAt) : NaN,
  }));
  indexed.sort((a, b) => {
    const aDated = Number.isFinite(a.ts);
    const bDated = Number.isFinite(b.ts);
    if (aDated && !bDated) return -1;
    if (!aDated && bDated) return 1;
    if (aDated && bDated && b.ts !== a.ts) {
      return b.ts - a.ts;
    }
    return a.idx - b.idx;
  });

  const finalPosts = indexed.slice(0, perClubLimit).map((entry) => entry.post);

  let effectiveWindow = window;
  if (options.latest !== undefined) {
    const vnDates = finalPosts
      .map((p) => (p.publishedAt ? toVnCalendarDate(p.publishedAt) : undefined))
      .filter((d): d is string => Boolean(d))
      .sort((a, b) => a.localeCompare(b));
    if (vnDates.length > 0) {
      effectiveWindow = {
        from: vnDates[0],
        to: vnDates[vnDates.length - 1],
        timezone: "Asia/Ho_Chi_Minh",
      };
    }
  }

  const status =
    errors.length === 0 ? "complete" : finalPosts.length > 0 ? "partial" : "failed";

  return {
    clubId: club.clubId,
    clubName: club.clubName,
    sourceKind: "tavily_discovery",
    window: effectiveWindow,
    scannedAt,
    status,
    posts: finalPosts,
    errors,
  };
}
