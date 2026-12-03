import { DEFAULT_API_SETTINGS } from "../constants.ts";
import { redactSecret } from "../utils/text.ts";
import { normalizeHttpUrl } from "../utils/url.ts";
import type {
  ClubPost,
  ClubScanItemError,
  ClubScanResult,
  NewsSourceConfig,
  ScanWindow,
} from "./contracts.ts";

export const GITHUB_API_BASE_URL = "https://api.github.com";
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

interface RawGitHubRelease {
  id?: unknown;
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  body?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  author?: { login?: unknown } | null;
}

function toVnCalendarDate(iso: string): string | undefined {
  if (ISO_DATE_ONLY_REGEX.test(iso)) return iso;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return undefined;
  const vn = new Date(ts + VIETNAM_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const d = String(vn.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function cleanReleaseBody(rawBody: unknown): string {
  if (typeof rawBody !== "string") return "";
  return rawBody
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);
}

export async function collectGitHubReleases(
  source: NewsSourceConfig,
  window: ScanWindow,
  options: {
    fetchImpl?: typeof fetch;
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
  const scannedAt = now.toISOString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = (options.apiBaseUrl ?? GITHUB_API_BASE_URL).trim().replace(/\/+$/, "");
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && (options.timeoutMs ?? 0) > 0
      ? Number(options.timeoutMs)
      : DEFAULT_API_SETTINGS.searchTimeoutMs;

  if (!source.repository) {
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "github_releases",
      window,
      scannedAt,
      status: "failed",
      posts: [],
      errors: [{ message: `Nguồn "${source.id}" thiếu repository dạng owner/repo.` }],
    };
  }

  const [owner, repo] = source.repository.split("/");
  const endpoint = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=20`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let rawReleases: RawGitHubRelease[];
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "YouTube-Script-Harness/1.0",
    };
    if (options.githubToken?.trim()) {
      headers.Authorization = `Bearer ${options.githubToken.trim()}`;
    }

    const resp = await fetchImpl(endpoint, { headers, signal: controller.signal });
    if (!resp.ok) {
      const rawErrBody = await resp.text().catch(() => "");
      const errBody = options.githubToken ? redactSecret(rawErrBody, options.githubToken) : rawErrBody;
      return {
        clubId: source.id,
        clubName: source.name,
        sourceKind: "github_releases",
        window,
        scannedAt,
        status: "failed",
        posts: [],
        errors: [
          {
            url: endpoint,
            message: `GitHub Releases HTTP ${resp.status} cho ${source.repository}: ${errBody.slice(0, 180)}`,
          },
        ],
      };
    }
    const parsed = (await resp.json()) as unknown;
    if (!Array.isArray(parsed)) {
      return {
        clubId: source.id,
        clubName: source.name,
        sourceKind: "github_releases",
        window,
        scannedAt,
        status: "failed",
        posts: [],
        errors: [{ url: endpoint, message: "Phản hồi GitHub Releases không phải mảng JSON." }],
      };
    }
    rawReleases = parsed as RawGitHubRelease[];
  } catch (err) {
    const rawMsg =
      controller.signal.aborted || (err instanceof Error && err.name === "AbortError")
        ? `GitHub Releases vượt quá thời gian chờ (${timeoutMs}ms) cho ${source.repository}.`
        : err instanceof Error
          ? err.message
          : String(err);
    const msg = options.githubToken ? redactSecret(rawMsg, options.githubToken) : rawMsg;
    return {
      clubId: source.id,
      clubName: source.name,
      sourceKind: "github_releases",
      window,
      scannedAt,
      status: "failed",
      posts: [],
      errors: [{ url: endpoint, message: msg }],
    };
  } finally {
    clearTimeout(timer);
  }

  const posts: ClubPost[] = [];
  const errors: ClubScanItemError[] = [];

  for (const rel of rawReleases) {
    if (!rel || typeof rel !== "object") continue;
    if (rel.draft === true) continue;

    const releaseUrl = normalizeHttpUrl(typeof rel.html_url === "string" ? rel.html_url : undefined);
    const tag = typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
    if (!releaseUrl || !tag) {
      errors.push({
        itemId: tag || String(rel.id ?? "unknown"),
        message: `Bản phát hành thiếu html_url hoặc tag_name trong ${source.repository}.`,
      });
      continue;
    }

    const publishedAt =
      typeof rel.published_at === "string" && Number.isFinite(Date.parse(rel.published_at))
        ? new Date(Date.parse(rel.published_at)).toISOString()
        : undefined;

    if (options.latest === undefined && publishedAt) {
      const vnDate = toVnCalendarDate(publishedAt);
      if (vnDate && (vnDate < window.from || vnDate > window.to)) {
        continue;
      }
    }

    const prerelease = rel.prerelease === true;
    const rawName = typeof rel.name === "string" ? rel.name.trim() : "";
    const titleSuffix = rawName && rawName !== tag ? ` — ${rawName}` : "";
    const preTag = prerelease ? " [Bản thử / Prerelease]" : "";
    const title = `${source.name} ${tag}${titleSuffix}${preTag}`;

    const bodyText = cleanReleaseBody(rel.body);
    const hasNotes = bodyText.length >= 10;
    const prefixNote = prerelease
      ? `Bản thử nghiệm (prerelease ${tag}) của ${source.repository}. `
      : `Bản phát hành ổn định ${tag} của ${source.repository}. `;
    const fullText = hasNotes ? `${prefixNote}${bodyText}`.slice(0, 4000) : "";

    const author =
      rel.author && typeof rel.author.login === "string" && rel.author.login.trim()
        ? rel.author.login.trim()
        : owner;

    const reviewReasons: string[] = [];
    if (!hasNotes) reviewReasons.push("Chờ bổ sung nội dung — release chưa có release notes chi tiết");
    if (!publishedAt) reviewReasons.push("Chưa xác nhận ngày đăng");
    if (prerelease) reviewReasons.push("Bản thử (prerelease) — cần nêu rõ đây là bản thử nghiệm");

    posts.push({
      clubId: source.id,
      clubName: source.name,
      providerPostId: rel.id !== undefined ? String(rel.id) : tag,
      url: releaseUrl,
      title,
      text: fullText,
      sourceKind: "github_releases",
      publishedAt,
      retrievedAt: scannedAt,
      organizer: owner,
      author,
      dateStatus: publishedAt ? "published" : "unconfirmed",
      originConfirmed: true,
      needsReview: !hasNotes || !publishedAt || prerelease,
      reviewReason: reviewReasons.length > 0 ? reviewReasons.join("; ") : undefined,
      contentStatus: hasNotes ? "article_text" : "unavailable",
      itemType: "release",
      releaseTag: tag,
      prerelease,
      previewSnippet: bodyText.slice(0, 220) || `${tag} (${source.repository})`,
    });
  }

  posts.sort((a, b) => {
    const aTs = a.publishedAt ? Date.parse(a.publishedAt) : NaN;
    const bTs = b.publishedAt ? Date.parse(b.publishedAt) : NaN;
    const aDated = Number.isFinite(aTs);
    const bDated = Number.isFinite(bTs);
    if (aDated && !bDated) return -1;
    if (!aDated && bDated) return 1;
    if (aDated && bDated && bTs !== aTs) return bTs - aTs;
    return a.url.localeCompare(b.url);
  });

  const cap = Math.min(20, Math.max(1, options.latest ?? source.maxResults ?? 5));
  const finalPosts = posts.slice(0, cap);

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
    clubId: source.id,
    clubName: source.name,
    sourceKind: "github_releases",
    window: effectiveWindow,
    scannedAt,
    status,
    posts: finalPosts,
    errors,
  };
}
