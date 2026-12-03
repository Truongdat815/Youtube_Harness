import { DEFAULT_API_SETTINGS } from "../constants.ts";
import { redactSecret } from "../utils/text.ts";
import { normalizeHttpUrl } from "../utils/url.ts";
import type {
  ClubPost,
  ClubScanItemError,
  ClubScanResult,
  GitHubTrendingPeriod,
  NewsSourceConfig,
  ScanWindow,
} from "./contracts.ts";
import { GITHUB_API_BASE_URL } from "./github-releases.ts";

export const GITHUB_TRENDING_BASE_URL = "https://github.com";
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface ParsedTrendingRepo {
  repoSlug: string;
  url: string;
  description: string;
  statsText?: string;
}

function toVnCalendarDate(iso: string): string {
  const ts = Date.parse(iso);
  const vn = new Date((Number.isFinite(ts) ? ts : Date.now()) + VIETNAM_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const d = String(vn.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function cleanReadmeText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/<img[^>]*>/gi, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function periodLabelVi(period: GitHubTrendingPeriod): string {
  if (period === "daily") return "hôm nay";
  if (period === "monthly") return "tháng này";
  return "tuần này";
}

/**
 * Parses `<article class="Box-row">` blocks from github.com/trending HTML cleanly.
 */
export function parseGitHubTrendingHtml(html: string): ParsedTrendingRepo[] {
  const blocks = html.match(/<article\b[^>]*class="[^"]*\bBox-row\b[^"]*"[^>]*>[\s\S]*?<\/article>/gi) ?? [];
  const results: ParsedTrendingRepo[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const h2Match = /<h2\b[^>]*>[\s\S]*?<a\b[^>]*href="\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:[/?#"][^"]*)?"/i.exec(
      block,
    );
    if (!h2Match) continue;
    const repoSlug = h2Match[1].trim();
    const [slugOwner, slugRepo] = repoSlug.split("/");
    if (
      !slugOwner ||
      !slugRepo ||
      slugOwner === "." ||
      slugOwner === ".." ||
      slugRepo === "." ||
      slugRepo === ".."
    ) {
      continue;
    }
    const key = repoSlug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const descMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const description = descMatch ? stripHtmlTags(descMatch[1]) : "";

    const periodStarsMatch = /(\d[\d,]*\s+stars?\s+(?:this\s+week|today|this\s+month))/i.exec(
      stripHtmlTags(block),
    );
    const totalStarsMatch = /href="\/[^"]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    const totalStars = totalStarsMatch ? stripHtmlTags(totalStarsMatch[1]) : "";

    const statsParts: string[] = [];
    if (periodStarsMatch?.[1]) statsParts.push(periodStarsMatch[1].trim());
    if (totalStars) statsParts.push(`${totalStars} total stars`);

    results.push({
      repoSlug,
      url: `https://github.com/${repoSlug}`,
      description,
      statsText: statsParts.length > 0 ? statsParts.join(" · ") : undefined,
    });
  }

  return results;
}

interface RawGitHubReadme {
  content?: unknown;
  encoding?: unknown;
  html_url?: unknown;
}

async function fetchRepoReadme(
  repoSlug: string,
  options: {
    fetchImpl: typeof fetch;
    apiBase: string;
    timeoutMs: number;
    githubToken?: string;
  },
): Promise<{ ok: true; text: string; htmlUrl?: string } | { ok: false; error: string }> {
  const [owner, repo] = repoSlug.split("/");
  const endpoint = `${options.apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "YouTube-Script-Harness/1.0",
    };
    if (options.githubToken?.trim()) {
      headers.Authorization = `Bearer ${options.githubToken.trim()}`;
    }

    const resp = await options.fetchImpl(endpoint, { headers, signal: controller.signal });
    if (!resp.ok) {
      return { ok: false, error: `GitHub README HTTP ${resp.status} cho ${repoSlug}` };
    }

    const ct = (resp.headers.get("content-type") ?? "").toLowerCase();
    let rawText = "";
    let htmlUrl: string | undefined;
    if (ct.includes("application/json")) {
      const data = (await resp.json()) as RawGitHubReadme;
      htmlUrl = normalizeHttpUrl(typeof data.html_url === "string" ? data.html_url : undefined);
      if (typeof data.content === "string") {
        rawText =
          data.encoding === "base64"
            ? Buffer.from(data.content.replace(/\n/g, ""), "base64").toString("utf8")
            : data.content;
      }
    } else {
      rawText = await resp.text();
    }

    const cleaned = cleanReadmeText(rawText);
    if (cleaned.length < 40) {
      return { ok: false, error: `README của ${repoSlug} rỗng hoặc quá ngắn` };
    }
    return { ok: true, text: cleaned.slice(0, 3200), htmlUrl };
  } catch (err) {
    const rawMsg =
      controller.signal.aborted || (err instanceof Error && err.name === "AbortError")
        ? `GitHub README vượt quá thời gian chờ (${options.timeoutMs}ms) cho ${repoSlug}`
        : err instanceof Error
          ? err.message
          : String(err);
    const msg = options.githubToken ? redactSecret(rawMsg, options.githubToken) : rawMsg;
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export async function collectGitHubTrending(
  source: NewsSourceConfig,
  window: ScanWindow,
  options: {
    fetchImpl?: typeof fetch;
    trendingBaseUrl?: string;
    apiBaseUrl?: string;
    timeoutMs?: number;
    now?: Date;
    latest?: number;
    githubToken?: string;
  } = {},
): Promise<ClubScanResult> {
  if (
    options.latest !== undefined &&
    (!Number.isInteger(options.latest) || options.latest < 1 || options.latest > 20)
  ) {
    throw new Error("Số bài mới nhất (latest) phải là số nguyên từ 1 đến 20.");
  }

  const now = options.now ?? new Date();
  const observedAt = now.toISOString();
  const observedDateVn = toVnCalendarDate(observedAt);
  const fetchImpl = options.fetchImpl ?? fetch;
  const trendingBase = (options.trendingBaseUrl ?? GITHUB_TRENDING_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const apiBase = (options.apiBaseUrl ?? GITHUB_API_BASE_URL).trim().replace(/\/+$/, "");
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && (options.timeoutMs ?? 0) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_API_SETTINGS.searchTimeoutMs;

  const period: GitHubTrendingPeriod = source.trendingPeriod ?? "weekly";
  const rawLang = source.trendingLanguage?.trim().toLowerCase() ?? "";
  if (rawLang && (rawLang === "." || rawLang === ".." || !/^[a-z0-9+#._-]{1,40}$/.test(rawLang))) {
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "github_trending",
      window,
      scannedAt: observedAt,
      status: "failed",
      posts: [],
      errors: [{ message: `Ngôn ngữ GitHub Trending không hợp lệ: "${source.trendingLanguage}"` }],
    };
  }
  const langSegment = rawLang ? `/${encodeURIComponent(rawLang)}` : "";
  const trendingUrl = `${trendingBase}/trending${langSegment}?since=${period}`;

  // Observed-time semantics: live Trending only belongs to the window containing observation day
  if (
    options.latest === undefined &&
    (observedDateVn < window.from || observedDateVn > window.to)
  ) {
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "github_trending",
      window,
      scannedAt: observedAt,
      status: "complete",
      posts: [],
      errors: [],
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let html = "";
  try {
    const resp = await fetchImpl(trendingUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "YouTube-Script-Harness/1.0",
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        clubId: source.id,
        clubName: source.name,
        sourceKind: "github_trending",
        window,
        scannedAt: observedAt,
        status: "failed",
        posts: [],
        errors: [
          {
            url: trendingUrl,
            message: `GitHub Trending HTTP ${resp.status} tại ${trendingUrl}.`,
          },
        ],
      };
    }
    html = await resp.text();
  } catch (err) {
    const msg =
      controller.signal.aborted || (err instanceof Error && err.name === "AbortError")
        ? `GitHub Trending vượt quá thời gian chờ (${timeoutMs}ms).`
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "github_trending",
      window,
      scannedAt: observedAt,
      status: "failed",
      posts: [],
      errors: [{ url: trendingUrl, message: msg }],
    };
  } finally {
    clearTimeout(timer);
  }

  const parsedRepos = parseGitHubTrendingHtml(html);
  const cap = Math.min(10, Math.max(1, options.latest ?? source.maxResults ?? 5));
  const targetRepos = parsedRepos.slice(0, cap);

  if (targetRepos.length === 0) {
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "github_trending",
      window,
      scannedAt: observedAt,
      status: "failed",
      posts: [],
      errors: [
        {
          url: trendingUrl,
          message: "Không trích xuất được danh sách repo nào từ trang GitHub Trending.",
        },
      ],
    };
  }

  const posts: ClubPost[] = [];
  const errors: ClubScanItemError[] = [];

  for (const repo of targetRepos) {
    const [owner] = repo.repoSlug.split("/");
    const readmeRes = await fetchRepoReadme(repo.repoSlug, {
      fetchImpl,
      apiBase,
      timeoutMs,
      githubToken: options.githubToken,
    });

    if (!readmeRes.ok) {
      errors.push({
        itemId: repo.repoSlug,
        url: repo.url,
        message: readmeRes.error,
      });
      posts.push({
        clubId: source.id,
        clubName: source.name,
        providerPostId: repo.repoSlug.toLowerCase(),
        url: repo.url,
        title: `${repo.repoSlug} [Nổi bật trong kỳ]`,
        text: "",
        sourceKind: "github_trending",
        retrievedAt: observedAt,
        observedAt,
        organizer: owner,
        author: owner,
        dateStatus: "observed",
        originConfirmed: true,
        needsReview: true,
        reviewReason: `Chờ bổ sung nội dung — ${readmeRes.error}`,
        contentStatus: "unavailable",
        itemType: "repository",
        trendingPeriod: period,
        trendingListUrl: trendingUrl,
        trendingStats: repo.statsText,
        previewSnippet: repo.description || `Repo nổi bật ${repo.repoSlug}`,
      });
      continue;
    }

    const headerContext = [
      `Nổi bật trong kỳ (GitHub Trending ${periodLabelVi(period)}, quan sát ngày ${observedDateVn}${repo.statsText ? `, ${repo.statsText}` : ""}).`,
      repo.description ? `Mô tả: ${repo.description}.` : "",
      `Danh sách gốc: ${trendingUrl}.`,
    ]
      .filter(Boolean)
      .join(" ");
    const fullText = `${headerContext}\n\nREADME (${repo.repoSlug}): ${readmeRes.text}`.slice(
      0,
      4000,
    );

    posts.push({
      clubId: source.id,
      clubName: source.name,
      providerPostId: repo.repoSlug.toLowerCase(),
      url: repo.url,
      relatedUrl: readmeRes.htmlUrl,
      title: `${repo.repoSlug} [Nổi bật trong kỳ]`,
      text: fullText,
      sourceKind: "github_trending",
      retrievedAt: observedAt,
      observedAt,
      organizer: owner,
      author: owner,
      dateStatus: "observed",
      originConfirmed: true,
      needsReview: false,
      contentStatus: "article_text",
      itemType: "repository",
      trendingPeriod: period,
      trendingListUrl: trendingUrl,
      trendingStats: repo.statsText,
      previewSnippet: repo.description || headerContext.slice(0, 220),
    });
  }

  const effectiveWindow =
    options.latest !== undefined
      ? {
          from: observedDateVn,
          to: observedDateVn,
          timezone: "Asia/Ho_Chi_Minh",
        }
      : window;

  const hasUsable = posts.some((p) => p.contentStatus === "article_text");
  const status = errors.length === 0 ? "complete" : hasUsable ? "partial" : "failed";

  return {
    clubId: source.id,
    clubName: source.name,
    sourceKind: "github_trending",
    window: effectiveWindow,
    scannedAt: observedAt,
    status,
    posts,
    errors,
  };
}
