import {
  type CreatorBrief,
  type Passage,
  type SearchQueryLog,
  type SearchStatus,
  type Source,
} from "../contracts.ts";
import { WORKFLOW_LIMITS } from "../constants.ts";
import type { HarnessConfig } from "../config.ts";
import { deduplicateSourcesAndOrigins, ingestReferenceFiles } from "../ingestion.ts";
import { formatPassageId, formatSourceId } from "../utils/ids.ts";
import { normalizeForSimilarity, redactSecret, sha256Short } from "../utils/text.ts";
import { deriveOriginIdFromUrl, extractDomain, normalizeHttpUrl } from "../utils/url.ts";

export interface SearchHit {
  title: string;
  url?: string;
  authorOrOrg?: string;
  originId?: string | null;
  originConfirmed?: boolean;
  passageText: string;
}

export interface SearchAdapter {
  search(query: string, options?: { maxResults?: number; timeoutMs?: number }): Promise<SearchHit[]>;
}

export function buildPublicSearchQueries(
  brief: CreatorBrief,
  maxQueries: number = WORKFLOW_LIMITS.maxSearchQueries,
): string[] {
  // Strictly built from public brief fields (topic, researchQuestions, keywords).
  // Never leaks internal referenceFiles content into external search queries.
  const queries: string[] = [];
  const pushUnique = (q: string) => {
    const clean = q.replace(/\s+/g, " ").trim().slice(0, 380).trim();
    if (!clean) return;
    if (!queries.some((existing) => existing.toLowerCase() === clean.toLowerCase())) {
      queries.push(clean);
    }
  };

  pushUnique(brief.topic);
  for (const rq of brief.researchQuestions ?? []) {
    pushUnique(rq);
  }
  if (brief.keywords && brief.keywords.length > 0) {
    pushUnique(`${brief.topic} ${brief.keywords.slice(0, 3).join(" ")}`);
  }
  if (queries.length < 2) {
    pushUnique(`${brief.topic} giải thích khoa học nguồn uy tín`);
  }
  return queries.slice(0, maxQueries);
}

export interface MockSearchOptions {
  fixtureHits?: SearchHit[];
  failOnceQueries?: string[];
  alwaysFailQueries?: string[];
  failAllAlways?: boolean;
}

export const DEFAULT_MOCK_SEARCH_HITS: SearchHit[] = [
  {
    title: "NASA Science — Wave Behaviors & Rayleigh Scattering",
    url: "https://science.nasa.gov/ems/03_behaviors/",
    authorOrOrg: "NASA Science",
    originId: "origin:nasa-wave-behaviors",
    passageText:
      "Ánh sáng mặt trời chứa đủ mọi bước sóng màu. Các phân tử khí nitơ và oxy trong khí quyển tán xạ ánh sáng xanh bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.",
  },
  {
    title: "NOAA Global Monitoring Laboratory — Why Is the Sky Blue?",
    url: "https://gml.noaa.gov/about/redsky.html",
    authorOrOrg: "NOAA GML",
    originId: "origin:noaa-redsky",
    passageText:
      "Hiện tượng tán xạ Rayleigh khiến ánh sáng bước sóng ngắn (xanh lam) bị phân tử không khí tán xạ theo mọi hướng mạnh hơn ánh sáng bước sóng dài, làm bầu trời ban ngày có màu xanh.",
  },
  {
    title: "Science Repost Mirror — Wave Behaviors & Rayleigh Scattering",
    url: "https://mirror-science-news.example.org/repost/nasa-wave-behaviors?utm_source=feed",
    authorOrOrg: "Mirror Science News",
    originId: "origin:nasa-wave-behaviors",
    passageText:
      "Ánh sáng mặt trời chứa đủ mọi bước sóng màu. Các phân tử khí nitơ và oxy trong khí quyển tán xạ ánh sáng xanh bước sóng ngắn hiệu quả hơn nhiều so với ánh sáng đỏ bước sóng dài.",
  },
  {
    title: "NOAA GML — Sunset Color Explanation",
    url: "https://gml.noaa.gov/about/sunset.html",
    authorOrOrg: "NOAA GML",
    originId: "origin:noaa-sunset",
    passageText:
      "Vào lúc hoàng hôn, ánh sáng phải đi qua lớp khí quyển dày hơn nên phần lớn ánh sáng xanh bị tán xạ hết trên đường đi, để lại các bước sóng đỏ và cam chiếu tới mắt người.",
  },
  {
    title: "Encyclopedia of Vision — Human Cone Cell Sensitivity",
    url: "https://vision-science.example.edu/cone-cells",
    authorOrOrg: "Vision Science Lab",
    originId: "origin:vision-cone-cells",
    passageText:
      "Mắt người nhạy hơn với ánh sáng xanh lam so với ánh sáng tím, dù ánh sáng tím có bước sóng ngắn hơn, nên chúng ta nhìn thấy bầu trời màu xanh lam thay vì màu tím.",
  },
  {
    title: "Weather Blog — Sky Photography Tips",
    url: "https://sky-photo-blog.example.com/tips",
    authorOrOrg: "Sky Photo Blog",
    originId: null,
    passageText:
      "Chụp ảnh bầu trời xanh đẹp nhất vào buổi sáng khi độ ẩm thấp và góc nắng nghiêng vừa phải.",
  },
];

export class MockSearchAdapter implements SearchAdapter {
  private readonly hits: SearchHit[];
  private readonly failOnceSet: Set<string>;
  private readonly alwaysFailSet: Set<string>;
  private readonly failAllAlways: boolean;
  private readonly attemptsByQuery = new Map<string, number>();

  constructor(options: MockSearchOptions = {}) {
    this.hits = options.fixtureHits ?? DEFAULT_MOCK_SEARCH_HITS;
    this.failOnceSet = new Set((options.failOnceQueries ?? []).map((q) => q.toLowerCase()));
    this.alwaysFailSet = new Set((options.alwaysFailQueries ?? []).map((q) => q.toLowerCase()));
    this.failAllAlways = options.failAllAlways ?? false;
  }

  async search(query: string, options?: { maxResults?: number }): Promise<SearchHit[]> {
    const key = query.toLowerCase();
    const attempt = (this.attemptsByQuery.get(key) ?? 0) + 1;
    this.attemptsByQuery.set(key, attempt);

    if (this.failAllAlways || this.alwaysFailSet.has(key)) {
      throw new Error(`Search timeout cho truy vấn: ${query}`);
    }
    if (this.failOnceSet.has(key) && attempt === 1) {
      throw new Error(`Search timeout tạm thời (lần 1) cho truy vấn: ${query}`);
    }

    const limit = options?.maxResults ?? WORKFLOW_LIMITS.maxSearchSources;
    return this.hits.slice(0, limit);
  }
}

export interface TavilyResultItem {
  title?: string;
  url?: string;
  content?: string;
  raw_content?: string;
  author?: string;
}

export interface TavilyApiResponse {
  results?: TavilyResultItem[];
}

export class TavilySearchAdapter implements SearchAdapter {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: Pick<HarnessConfig, "searchApiKey" | "searchBaseUrl" | "searchTimeoutMs">,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.apiKey = config.searchApiKey;
    this.baseUrl = config.searchBaseUrl.trim();
    this.defaultTimeoutMs =
      Number.isFinite(config.searchTimeoutMs) && config.searchTimeoutMs > 0
        ? config.searchTimeoutMs
        : 15_000;
    this.fetchImpl = fetchImpl;
  }

  async search(
    query: string,
    options?: { maxResults?: number; timeoutMs?: number },
  ): Promise<SearchHit[]> {
    const cleanQuery = query.replace(/\s+/g, " ").trim().slice(0, 400).trim();
    if (!cleanQuery) return [];
    const rawTimeout = options?.timeoutMs ?? this.defaultTimeoutMs;
    const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : this.defaultTimeoutMs;
    const maxResults = Math.min(20, Math.max(1, Math.trunc(options?.maxResults ?? 5)));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.fetchImpl(this.baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          api_key: this.apiKey,
          query: cleanQuery,
          search_depth: "advanced",
          max_results: maxResults,
          include_answer: false,
          include_raw_content: false,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = redactSecret(await response.text().catch(() => ""), this.apiKey);
        throw new Error(`Tavily Search lỗi HTTP ${response.status}: ${errBody.slice(0, 200)}`);
      }

      let data: TavilyApiResponse;
      try {
        data = (await response.json()) as TavilyApiResponse;
      } catch (parseErr) {
        throw new Error(
          `Tavily Search trả về JSON không hợp lệ: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
        );
      }
      const items = Array.isArray(data?.results) ? data.results : [];
      return items
        .filter(
          (item): item is TavilyResultItem =>
            Boolean(item && typeof item === "object") &&
            Boolean((item.content && item.content.trim()) || (item.raw_content && item.raw_content.trim())),
        )
        .map((item) => {
          const cleanUrl = normalizeHttpUrl(item.url);
          const domain = extractDomain(cleanUrl);
          const baseContent = item.content?.trim() ?? "";
          const rawSnippet = item.raw_content?.trim() ?? "";
          // Prefer Tavily's relevance-extracted `content`; only fall back to `raw_content` when `content` is empty
          const passageText = (baseContent || rawSnippet).slice(0, 1500);
          const title = item.title?.trim() || domain || "Nguồn web chưa có tiêu đề";
          return {
            title,
            url: cleanUrl,
            authorOrOrg: item.author?.trim() || domain || undefined,
            originId: deriveOriginIdFromUrl(cleanUrl),
            originConfirmed: false,
            passageText,
          };
        });
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new Error(`Tavily Search vượt quá thời gian chờ (${timeoutMs}ms) cho truy vấn: ${cleanQuery}`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface SourceCollectionOutcome {
  sources: Source[];
  passages: Passage[];
  searchStatus: SearchStatus;
  searchLogs: SearchQueryLog[];
}

export async function collectSourcesForBrief(options: {
  brief: CreatorBrief;
  searchAdapter: SearchAdapter;
  baseDir?: string;
  maxQueries?: number;
  maxPublicSources?: number;
  maxRetries?: number;
  timeoutMs?: number;
}): Promise<SourceCollectionOutcome> {
  const maxQueries = options.maxQueries ?? WORKFLOW_LIMITS.maxSearchQueries;
  const maxPublicSources = options.maxPublicSources ?? WORKFLOW_LIMITS.maxSearchSources;
  const maxRetries = options.maxRetries ?? WORKFLOW_LIMITS.maxSearchRetries;

  const queries = buildPublicSearchQueries(options.brief, maxQueries);
  const publicSources: Source[] = [];
  const publicPassages: Passage[] = [];
  const searchLogs: SearchQueryLog[] = [];
  const seenNormalizedUrls = new Set<string>();
  let anyQueryFailed = false;

  for (const query of queries) {
    if (publicSources.length >= maxPublicSources) {
      break;
    }
    let attempts = 0;
    let succeeded = false;
    let lastError: string | undefined;
    const querySourceIds: string[] = [];

    while (attempts <= maxRetries && !succeeded) {
      attempts += 1;
      try {
        const remaining = maxPublicSources - publicSources.length;
        if (remaining <= 0) {
          succeeded = true;
          break;
        }
        const hits = await options.searchAdapter.search(query, {
          maxResults: Math.min(maxPublicSources, Math.max(remaining, 5)),
          timeoutMs: options.timeoutMs,
        });
        for (const hit of hits) {
          if (publicSources.length >= maxPublicSources) break;
          const normUrl = normalizeHttpUrl(hit.url);
          if (normUrl && seenNormalizedUrls.has(normUrl)) {
            continue;
          }
          if (normUrl) seenNormalizedUrls.add(normUrl);

          const sourceId = formatSourceId(publicSources.length + 1, "SRC");
          const passageId = formatPassageId(publicPassages.length + 1, "P");
          const resolvedOriginId =
            hit.originId !== undefined ? hit.originId : deriveOriginIdFromUrl(normUrl);
          publicSources.push({
            sourceId,
            title: hit.title.trim() || extractDomain(normUrl) || "Nguồn web chưa có tiêu đề",
            url: normUrl,
            authorOrOrg: hit.authorOrOrg,
            originId: resolvedOriginId,
            originConfirmed: hit.originConfirmed ?? (resolvedOriginId !== null),
            visibility: "public",
            retrievedAt: new Date().toISOString(),
            normalizedUrl: normUrl,
          });
          publicPassages.push({
            passageId,
            sourceId,
            text: hit.passageText,
            contentHash: sha256Short(normalizeForSimilarity(hit.passageText), 16),
          });
          querySourceIds.push(sourceId);
        }
        succeeded = true;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        // Do not retry non-transient 4xx auth/validation errors
        if (/HTTP (400|401|403)\b/.test(lastError)) {
          break;
        }
      }
    }

    if (!succeeded) {
      anyQueryFailed = true;
    }

    searchLogs.push({
      query,
      attempts,
      succeeded,
      sourceIds: querySourceIds,
      errorMessage: succeeded ? undefined : lastError,
    });
  }

  const internal = ingestReferenceFiles(options.brief.referenceFiles ?? [], options.baseDir);
  const combined = deduplicateSourcesAndOrigins(
    [...publicSources, ...internal.sources],
    [...publicPassages, ...internal.passages],
  );

  return {
    sources: combined.sources,
    passages: combined.passages,
    searchStatus: anyQueryFailed ? "incomplete" : "complete",
    searchLogs,
  };
}

export function createSearchAdapter(
  config: HarnessConfig,
  mockOptions?: MockSearchOptions,
): SearchAdapter {
  if (config.mode === "live") {
    return new TavilySearchAdapter(config);
  }
  return new MockSearchAdapter(mockOptions);
}
