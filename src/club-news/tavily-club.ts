import { isConfiguredSecret } from "../config.ts";
import { DEFAULT_API_SETTINGS } from "../constants.ts";
import { redactSecret } from "../utils/text.ts";
import { extractDomain, normalizeHttpUrl } from "../utils/url.ts";
import type {
  ClubConfig,
  ClubPost,
  ClubScanItemError,
  ClubScanResult,
  NewsSourceConfig,
  ScanWindow,
} from "./contracts.ts";
import { clubConfigToNewsSource, matchesSourceUrlScope } from "./registry.ts";
import { deduplicateClubPosts } from "./sources.ts";
import { extractTavilyArticles } from "./tavily-extract.ts";

export interface TavilyClubSearchConfig {
  searchApiKey: string;
  searchBaseUrl?: string;
  extractBaseUrl?: string;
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

interface SearchCandidate {
  url: string;
  title: string;
  snippet: string;
  author?: string;
  publishedAt?: string;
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

function normalizeSourceInput(source: NewsSourceConfig | ClubConfig): NewsSourceConfig {
  if ("id" in source) return source;
  return clubConfigToNewsSource(source);
}

async function runSingleTavilySearchQuery(options: {
  fetchImpl: typeof fetch;
  baseUrl: string;
  apiKey: string;
  query: string;
  maxResults: number;
  includeDomains: string[];
  excludeDomains: string[];
  window?: ScanWindow;
  timeoutMs: number;
}): Promise<RawTavilyClubResponse> {
  const sendRequest = async (includeDates: boolean): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const payloadBody: Record<string, unknown> = {
        api_key: options.apiKey,
        query: options.query,
        search_depth: "advanced",
        max_results: options.maxResults,
        include_answer: false,
        include_raw_content: false,
      };
      if (options.includeDomains.length > 0) {
        payloadBody.include_domains = options.includeDomains;
      }
      if (options.excludeDomains.length > 0) {
        payloadBody.exclude_domains = options.excludeDomains;
      }
      if (includeDates && options.window) {
        // Pad UTC start_date by -1 day so posts published 00:00..06:59 +07:00 aren't dropped before VN date filtering
        const fromMs = Date.parse(`${options.window.from}T00:00:00Z`);
        const paddedStart = Number.isFinite(fromMs)
          ? new Date(fromMs - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
          : options.window.from;
        payloadBody.start_date = paddedStart;
        payloadBody.end_date = options.window.to;
      }

      return await options.fetchImpl(options.baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(payloadBody),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        throw new Error(
          `Tavily Search vượt quá thời gian chờ (${options.timeoutMs}ms) cho truy vấn "${options.query}".`,
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await sendRequest(Boolean(options.window));
  if (response.status === 400 && options.window) {
    const firstErrBody = await response.text().catch(() => "");
    if (/date|start_date|end_date/i.test(firstErrBody)) {
      response = await sendRequest(false);
    } else {
      throw new Error(
        `Tavily Search lỗi HTTP 400 khi tìm "${options.query}": ${redactSecret(firstErrBody, options.apiKey).slice(0, 180)}`,
      );
    }
  }

  if (!response.ok) {
    const errBody = redactSecret(await response.text().catch(() => ""), options.apiKey);
    throw new Error(
      `Tavily Search lỗi HTTP ${response.status} khi tìm "${options.query}": ${errBody.slice(0, 180)}`,
    );
  }

  try {
    return (await response.json()) as RawTavilyClubResponse;
  } catch (parseErr) {
    throw new Error(
      `Tavily Search trả về JSON không hợp lệ cho "${options.query}": ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }
}

export async function collectClubNewsViaTavily(
  sourceInput: NewsSourceConfig | ClubConfig,
  window: ScanWindow,
  options: TavilyClubSearchConfig & {
    fetchImpl?: typeof fetch;
    now?: Date;
    latest?: number;
  },
): Promise<ClubScanResult> {
  const source = normalizeSourceInput(sourceInput);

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
      clubId: source.id,
      clubName: source.name,
      sourceKind: "tavily_discovery",
      window,
      scannedAt,
      status: "failed",
      posts: [],
      errors: [
        {
          message:
            "Thiếu SEARCH_API_KEY (Tavily API key) trong file .env để quét nguồn website qua Tavily.",
        },
      ],
    };
  }

  const perSourceLimit = Math.min(5, Math.max(1, options.latest ?? source.maxResults ?? 5));
  const maxResultsPerQuery = Math.min(10, Math.max(perSourceLimit, 5));
  const candidatesByUrl = new Map<string, SearchCandidate>();
  const errors: ClubScanItemError[] = [];

  for (const rawQuery of source.queries.slice(0, 5)) {
    const cleanQuery = rawQuery.replace(/\s+/g, " ").trim().slice(0, 400).trim();
    if (!cleanQuery) continue;

    try {
      const data = await runSingleTavilySearchQuery({
        fetchImpl,
        baseUrl,
        apiKey: options.searchApiKey,
        query: cleanQuery,
        maxResults: maxResultsPerQuery,
        includeDomains: source.includeDomains,
        excludeDomains: source.excludeDomains,
        window: options.latest === undefined ? window : undefined,
        timeoutMs,
      });

      const results = Array.isArray(data?.results) ? (data.results as RawTavilyClubHit[]) : [];
      for (const item of results) {
        if (!item || typeof item !== "object") continue;
        const cleanUrl = normalizeHttpUrl(typeof item.url === "string" ? item.url : undefined);
        if (!cleanUrl) continue;

        if (
          !matchesSourceUrlScope(
            cleanUrl,
            source.includeDomains,
            source.includePathPrefixes,
            source.excludeDomains,
          )
        ) {
          continue;
        }

        const publishedAt = parsePublishedDate(item.published_date);
        if (options.latest === undefined && publishedAt) {
          const vnDate = toVnCalendarDate(publishedAt);
          if (vnDate && (vnDate < window.from || vnDate > window.to)) {
            continue;
          }
        }

        const baseContent = typeof item.content === "string" ? item.content.trim() : "";
        const rawSnippet = typeof item.raw_content === "string" ? item.raw_content.trim() : "";
        const snippet = (baseContent || rawSnippet).slice(0, 400);
        const domain = extractDomain(cleanUrl);
        const title =
          (typeof item.title === "string" && item.title.trim()) || domain || source.name;
        const author =
          typeof item.author === "string" && item.author.trim() ? item.author.trim() : undefined;

        const existing = candidatesByUrl.get(cleanUrl);
        if (!existing) {
          candidatesByUrl.set(cleanUrl, {
            url: cleanUrl,
            title,
            snippet,
            author,
            publishedAt,
          });
        } else {
          if (!existing.publishedAt && publishedAt) existing.publishedAt = publishedAt;
          if (!existing.author && author) existing.author = author;
          if (snippet.length > existing.snippet.length) existing.snippet = snippet;
        }
      }
    } catch (err) {
      errors.push({
        itemId: cleanQuery,
        url: baseUrl,
        message: redactSecret(
          err instanceof Error ? err.message : String(err),
          options.searchApiKey,
        ),
      });
    }
  }

  const orderedCandidates = [...candidatesByUrl.values()].sort((a, b) => {
    const aTs = a.publishedAt ? Date.parse(a.publishedAt) : NaN;
    const bTs = b.publishedAt ? Date.parse(b.publishedAt) : NaN;
    const aDated = Number.isFinite(aTs);
    const bDated = Number.isFinite(bTs);
    if (aDated && !bDated) return -1;
    if (!aDated && bDated) return 1;
    if (aDated && bDated && bTs !== aTs) return bTs - aTs;
    return 0;
  });

  const selectedCandidates = orderedCandidates.slice(0, perSourceLimit);
  if (selectedCandidates.length === 0) {
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "tavily_discovery",
      window,
      scannedAt,
      status: errors.length === 0 ? "complete" : "failed",
      posts: [],
      errors,
    };
  }

  // Extract full article text for deduplicated candidate URLs in one batch
  const extractResult = await extractTavilyArticles(
    selectedCandidates.map((c) => c.url),
    {
      apiKey: options.searchApiKey,
      extractUrl: options.extractBaseUrl,
      searchBaseUrl: baseUrl,
      timeoutMs,
      fetchImpl,
      maxUrls: perSourceLimit,
    },
  );
  errors.push(...extractResult.errors);

  const builtPosts: ClubPost[] = selectedCandidates.map((cand) => {
    const ext = extractResult.outcomes.get(cand.url);
    const hasFullArticle = ext?.contentStatus === "article_text" && ext.text.trim().length >= 10;
    const contentStatus = hasFullArticle ? "article_text" : "unavailable";
    const missingDate = !cand.publishedAt;

    const reviewReason = !hasFullArticle
      ? `Chờ bổ sung nội dung: ${ext?.error ?? "không đọc được thân bài gốc"}`
      : missingDate
        ? "Chưa xác nhận ngày đăng — cần đối chiếu link gốc trước khi duyệt"
        : undefined;

    return {
      clubId: source.id,
      clubName: source.name,
      url: cand.url,
      title: cand.title,
      text: hasFullArticle ? ext!.text : "",
      sourceKind: "tavily_discovery",
      publishedAt: cand.publishedAt,
      retrievedAt: scannedAt,
      organizer: cand.author || source.name,
      author: cand.author,
      dateStatus: cand.publishedAt ? "published" : "unconfirmed",
      originConfirmed: false,
      needsReview: !hasFullArticle || missingDate,
      reviewReason,
      contentStatus,
      itemType: "article",
      previewSnippet: cand.snippet || undefined,
    };
  });

  const dedupedPosts = deduplicateClubPosts(builtPosts);

  let effectiveWindow = window;
  if (options.latest !== undefined) {
    const vnDates = dedupedPosts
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

  const hasAnyUsableArticle = dedupedPosts.some((p) => p.contentStatus === "article_text");
  const status =
    errors.length === 0 ? "complete" : hasAnyUsableArticle ? "partial" : "failed";

  return {
    clubId: source.id,
    clubName: source.name,
    sourceKind: "tavily_discovery",
    window: effectiveWindow,
    scannedAt,
    status,
    posts: dedupedPosts,
    errors,
  };
}
