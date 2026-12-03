import { DEFAULT_API_SETTINGS } from "../constants.ts";
import { redactSecret } from "../utils/text.ts";
import { normalizeHttpUrl } from "../utils/url.ts";
import type { ClubScanItemError, NewsContentStatus } from "./contracts.ts";

export interface ExtractedArticleOutcome {
  url: string;
  contentStatus: Extract<NewsContentStatus, "article_text" | "unavailable">;
  text: string;
  error?: string;
}

export interface TavilyExtractBatchResult {
  outcomes: Map<string, ExtractedArticleOutcome>;
  errors: ClubScanItemError[];
}

interface RawTavilyExtractSuccess {
  url?: unknown;
  raw_content?: unknown;
  content?: unknown;
}

interface RawTavilyExtractFailure {
  url?: unknown;
  error?: unknown;
}

interface RawTavilyExtractResponse {
  results?: unknown;
  failed_results?: unknown;
}

const LOGIN_OR_GATE_REGEX =
  /(?:sign in|log in|đăng nhập|create an account|forgot password|javascript is required|enable cookies|access denied|403 forbidden|subscribe to read|continue with google|verify you are human)/i;

export function resolveTavilyExtractUrl(
  searchBaseUrl?: string,
  explicitExtractUrl?: string,
): string {
  if (typeof explicitExtractUrl === "string" && explicitExtractUrl.trim().length > 0) {
    return explicitExtractUrl.trim();
  }
  const base = (searchBaseUrl ?? DEFAULT_API_SETTINGS.searchBaseUrl).trim();
  if (/\/search\/?$/i.test(base)) {
    return base.replace(/\/search\/?$/i, "/extract");
  }
  return "https://api.tavily.com/extract";
}

/**
 * Checks whether extracted page body is empty, login-gated, or nav-only chrome.
 * Returns a Vietnamese error message when unavailable, or `null` when usable.
 */
export function detectUnavailableArticleBody(rawText: string): string | null {
  const normalizedLines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const compact = normalizedLines.join("\n").trim();

  if (compact.length < 40) {
    return "Trang gốc trả về nội dung rỗng hoặc quá ngắn";
  }

  const words = compact.split(/\s+/).filter(Boolean);
  if (LOGIN_OR_GATE_REGEX.test(compact) && words.length < 100) {
    return "Trang gốc yêu cầu đăng nhập hoặc bị chặn truy cập";
  }

  if (normalizedLines.length >= 4 && words.length < 60) {
    const shortLines = normalizedLines.filter((l) => l.split(/\s+/).length <= 3).length;
    if (shortLines / normalizedLines.length > 0.7) {
      return "Trang gốc chỉ chứa menu điều hướng, thiếu nội dung bài viết";
    }
  }

  return null;
}

function cleanExtractedBody(rawText: string): string {
  return rawText
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);
}

/**
 * Calls Tavily Extract in one batch for up to `maxUrls` deduplicated candidate URLs.
 * Keeps `failed_results` and login-wall/empty pages isolated so healthy articles stay usable.
 */
export async function extractTavilyArticles(
  urls: string[],
  options: {
    apiKey: string;
    extractUrl?: string;
    searchBaseUrl?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    maxUrls?: number;
  },
): Promise<TavilyExtractBatchResult> {
  const cap = Math.min(20, Math.max(1, Math.trunc(options.maxUrls ?? 5)));
  const requestedByNorm = new Map<string, string>();
  const requestedByCanonical = new Map<string, string>();
  const toCanonicalKey = (u: string): string => u.replace(/^http:\/\//i, "https://");
  const uniqueUrls: string[] = [];

  for (const raw of urls) {
    const norm = normalizeHttpUrl(raw);
    if (!norm || requestedByNorm.has(norm)) continue;
    requestedByNorm.set(norm, norm);
    const canon = toCanonicalKey(norm);
    if (!requestedByCanonical.has(canon)) {
      requestedByCanonical.set(canon, norm);
    }
    uniqueUrls.push(norm);
    if (uniqueUrls.length >= cap) break;
  }

  const resolveRequestedUrl = (rawUrl: unknown): string | undefined => {
    const norm = normalizeHttpUrl(typeof rawUrl === "string" ? rawUrl : undefined);
    if (!norm) return undefined;
    return requestedByNorm.get(norm) ?? requestedByCanonical.get(toCanonicalKey(norm));
  };

  const outcomes = new Map<string, ExtractedArticleOutcome>();
  const errors: ClubScanItemError[] = [];

  if (uniqueUrls.length === 0) {
    return { outcomes, errors };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = resolveTavilyExtractUrl(options.searchBaseUrl, options.extractUrl);
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && (options.timeoutMs ?? 0) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_API_SETTINGS.searchTimeoutMs;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const markAllUnavailable = (reason: string) => {
    for (const norm of uniqueUrls) {
      if (!outcomes.has(norm)) {
        outcomes.set(norm, {
          url: norm,
          contentStatus: "unavailable",
          text: "",
          error: reason,
        });
      }
    }
  };

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        api_key: options.apiKey,
        urls: uniqueUrls,
        extract_depth: "basic",
        format: "text",
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errBody = redactSecret(await response.text().catch(() => ""), options.apiKey);
      const msg = `Tavily Extract lỗi HTTP ${response.status}: ${errBody.slice(0, 180)}`;
      errors.push({ url: endpoint, message: msg });
      markAllUnavailable(msg);
      return { outcomes, errors };
    }

    let data: RawTavilyExtractResponse;
    try {
      data = (await response.json()) as RawTavilyExtractResponse;
    } catch (parseErr) {
      const msg = `Tavily Extract trả về JSON không hợp lệ: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
      errors.push({ url: endpoint, message: msg });
      markAllUnavailable(msg);
      return { outcomes, errors };
    }

    const failedList = Array.isArray(data?.failed_results)
      ? (data.failed_results as RawTavilyExtractFailure[])
      : [];
    for (const failed of failedList) {
      if (!failed || typeof failed !== "object") continue;
      const norm = resolveRequestedUrl(failed.url);
      if (!norm) continue;
      const reason = redactSecret(
        typeof failed.error === "string" && failed.error.trim()
          ? failed.error.trim()
          : "Không trích xuất được nội dung từ trang gốc",
        options.apiKey,
      );
      outcomes.set(norm, {
        url: norm,
        contentStatus: "unavailable",
        text: "",
        error: reason,
      });
      errors.push({ itemId: norm, url: norm, message: reason });
    }

    const resultList = Array.isArray(data?.results)
      ? (data.results as RawTavilyExtractSuccess[])
      : [];
    for (const item of resultList) {
      if (!item || typeof item !== "object") continue;
      const norm = resolveRequestedUrl(item.url);
      // Ignore any out-of-scope URL not present in our requested batch
      if (!norm) continue;

      const rawBody =
        (typeof item.raw_content === "string" ? item.raw_content : "") ||
        (typeof item.content === "string" ? item.content : "");
      const badReason = detectUnavailableArticleBody(rawBody);
      if (badReason) {
        outcomes.set(norm, {
          url: norm,
          contentStatus: "unavailable",
          text: "",
          error: badReason,
        });
        errors.push({ itemId: norm, url: norm, message: badReason });
      } else {
        outcomes.set(norm, {
          url: norm,
          contentStatus: "article_text",
          text: cleanExtractedBody(rawBody),
        });
      }
    }

    for (const norm of uniqueUrls) {
      if (!outcomes.has(norm)) {
        const msg = "Tavily Extract không trả về kết quả cho URL này";
        outcomes.set(norm, {
          url: norm,
          contentStatus: "unavailable",
          text: "",
          error: msg,
        });
        errors.push({ itemId: norm, url: norm, message: msg });
      }
    }

    return { outcomes, errors };
  } catch (err) {
    const msg =
      controller.signal.aborted || (err instanceof Error && err.name === "AbortError")
        ? `Tavily Extract vượt quá thời gian chờ (${timeoutMs}ms).`
        : redactSecret(err instanceof Error ? err.message : String(err), options.apiKey);
    errors.push({ url: endpoint, message: msg });
    markAllUnavailable(msg);
    return { outcomes, errors };
  } finally {
    clearTimeout(timer);
  }
}
