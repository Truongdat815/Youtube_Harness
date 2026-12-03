import type {
  ClubPost,
  ClubScanItemError,
  ClubScanResult,
  ScanWindow,
} from "./contracts.ts";

export const COC_SAI_GON_API_URL = "https://cocsaigon.club/api/data";
export const COC_SAI_GON_PROJECT_BASE_URL = "https://cocsaigon.club/project";

interface RawMilestone {
  date?: unknown;
  label?: unknown;
}

interface RawLink {
  url?: unknown;
  label?: unknown;
}

interface RawProject {
  id?: unknown;
  title?: unknown;
  subtitle?: unknown;
  year?: unknown;
  category?: unknown;
  description?: unknown;
  ongoing?: unknown;
  milestones?: unknown;
  links?: unknown;
}

interface RawApiPayload {
  projects?: unknown;
}

const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function parseValidIsoDate(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, 10);
  if (!ISO_DATE_ONLY_REGEX.test(trimmed)) return undefined;
  const [y, m, d] = trimmed.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return undefined;
  }
  return trimmed;
}

function isHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function extractMilestoneDates(rawMilestones: unknown): {
  dates: Array<{ date: string; label: string }>;
  eventDate?: string;
  endDate?: string;
  registrationDeadline?: string;
} {
  if (!Array.isArray(rawMilestones)) {
    return { dates: [] };
  }

  const dates: Array<{ date: string; label: string }> = [];
  for (const item of rawMilestones as RawMilestone[]) {
    if (!item || typeof item !== "object") continue;
    const date = parseValidIsoDate(item.date);
    if (!date) continue;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    dates.push({ date, label });
  }

  if (dates.length === 0) return { dates };

  const sorted = [...dates].sort((a, b) => a.date.localeCompare(b.date));
  const eventEntry =
    dates.find((m) => /ngày diễn ra|bắt đầu/i.test(m.label)) ?? sorted[0];
  const endEntry =
    dates.find((m) => /kết thúc/i.test(m.label)) ?? sorted[sorted.length - 1];
  const deadlineEntry = dates.find((m) => /hạn|đăng ký/i.test(m.label));

  return {
    dates,
    eventDate: eventEntry.date,
    endDate: endEntry.date,
    registrationDeadline: deadlineEntry?.date,
  };
}

function matchesScanWindow(
  milestoneInfo: ReturnType<typeof extractMilestoneDates>,
  window: ScanWindow,
): boolean {
  if (milestoneInfo.dates.length === 0) {
    // Missing dates remain visible for manual review with unconfirmed label
    return true;
  }
  // Never rely on `ongoing` when detail milestone dates are available:
  // include if any milestone falls inside [from, to] OR [eventDate, endDate] overlaps [from, to]
  if (milestoneInfo.dates.some((m) => m.date >= window.from && m.date <= window.to)) {
    return true;
  }
  if (milestoneInfo.eventDate && milestoneInfo.endDate) {
    return milestoneInfo.eventDate <= window.to && milestoneInfo.endDate >= window.from;
  }
  return false;
}

function buildProjectText(subtitle: string, description: string, title: string): string {
  const cleanDesc = description.trim();
  const cleanSub = subtitle.trim();
  if (cleanDesc && cleanSub) {
    if (cleanDesc.toLowerCase().includes(cleanSub.toLowerCase())) {
      return cleanDesc;
    }
    return `${cleanSub}\n\n${cleanDesc}`;
  }
  return cleanDesc || cleanSub || title;
}

export async function collectCocSaiGonProjects(
  window: ScanWindow,
  options: {
    fetchImpl?: typeof fetch;
    apiUrl?: string;
    timeoutMs?: number;
    now?: Date;
    latest?: number;
  } = {},
): Promise<ClubScanResult> {
  const latestLimit = options.latest;
  if (
    latestLimit !== undefined &&
    (!Number.isInteger(latestLimit) || latestLimit < 1 || latestLimit > 20)
  ) {
    throw new Error("Số bài mới nhất (latest) phải là số nguyên từ 1 đến 20.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiUrl = options.apiUrl ?? COC_SAI_GON_API_URL;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const scannedAt = (options.now ?? new Date()).toISOString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let payload: RawApiPayload;
  try {
    const resp = await fetchImpl(apiUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent": "YouTube-Script-Harness/1.0",
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        sourceKind: "club_website",
        window,
        scannedAt,
        status: "failed",
        posts: [],
        errors: [{ url: apiUrl, message: `HTTP ${resp.status} khi đọc dữ liệu Cóc Sài Gòn.` }],
      };
    }
    payload = (await resp.json()) as RawApiPayload;
  } catch (err) {
    const msg =
      controller.signal.aborted || (err instanceof Error && err.name === "AbortError")
        ? `Quá thời gian chờ (${timeoutMs}ms) khi đọc ${apiUrl}`
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      clubId: "coc-sai-gon",
      clubName: "Cóc Sài Gòn",
      sourceKind: "club_website",
      window,
      scannedAt,
      status: "failed",
      posts: [],
      errors: [{ url: apiUrl, message: msg }],
    };
  } finally {
    clearTimeout(timer);
  }

  if (!payload || !Array.isArray(payload.projects)) {
    return {
      clubId: "coc-sai-gon",
      clubName: "Cóc Sài Gòn",
      sourceKind: "club_website",
      window,
      scannedAt,
      status: "failed",
      posts: [],
      errors: [{ url: apiUrl, message: "Phản hồi JSON từ Cóc Sài Gòn thiếu mảng projects." }],
    };
  }

  const posts: ClubPost[] = [];
  const errors: ClubScanItemError[] = [];

  for (let i = 0; i < payload.projects.length; i += 1) {
    const raw = payload.projects[i] as RawProject;
    if (!raw || typeof raw !== "object") {
      errors.push({ itemId: `index:${i}`, message: "Mục dự án không phải đối tượng hợp lệ." });
      continue;
    }
    const yearStr = typeof raw.year === "string" ? raw.year.trim() : "";
    if (yearStr.toLowerCase() === "chuyên mục") {
      continue;
    }

    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    if (!id || !title) {
      errors.push({
        itemId: id || `index:${i}`,
        message: `Mục dự án thiếu id hoặc title (id=${id || "empty"}).`,
      });
      continue;
    }

    const detailUrl = `${COC_SAI_GON_PROJECT_BASE_URL}/${encodeURIComponent(id)}`;
    const milestoneInfo = extractMilestoneDates(raw.milestones);
    if (latestLimit === undefined && !matchesScanWindow(milestoneInfo, window)) {
      continue;
    }

    const subtitle = typeof raw.subtitle === "string" ? raw.subtitle : "";
    const description = typeof raw.description === "string" ? raw.description : "";
    const rawLinks = Array.isArray(raw.links) ? (raw.links as RawLink[]) : [];
    const firstValidLink = rawLinks.find((l) => l && isHttpUrl(l.url))?.url as string | undefined;

    const hasDate = milestoneInfo.dates.length > 0;
    const text = buildProjectText(subtitle, description, "");
    const listingStatus = raw.ongoing === true ? "Đang diễn ra" : "Đã kết thúc";
    const missingContent = text.trim().length < 10;

    posts.push({
      clubId: "coc-sai-gon",
      clubName: "Cóc Sài Gòn",
      providerPostId: id,
      url: detailUrl,
      title,
      text,
      sourceKind: "club_website",
      retrievedAt: scannedAt,
      eventDate: milestoneInfo.eventDate,
      eventEndDate: milestoneInfo.endDate,
      registrationDeadline: milestoneInfo.registrationDeadline,
      organizer: "CLB Truyền thông Cóc Sài Gòn",
      listingStatus,
      dateStatus: hasDate ? "event_date" : "unconfirmed",
      category: typeof raw.category === "string" && raw.category.trim() ? raw.category.trim() : undefined,
      relatedUrl: firstValidLink?.trim(),
      originConfirmed: true,
      needsReview: !hasDate || missingContent,
      reviewReason: missingContent
        ? "Chỉ có tiêu đề hoặc nội dung quá ngắn, cần bổ sung trước khi đưa vào phiên"
        : !hasDate
          ? "Chưa xác nhận ngày đăng / ngày sự kiện"
          : undefined,
    });
  }

  let finalPosts = posts;
  let effectiveWindow = window;

  if (latestLimit !== undefined) {
    finalPosts = [...posts]
      .sort((a, b) => {
        if (a.eventDate && !b.eventDate) return -1;
        if (!a.eventDate && b.eventDate) return 1;
        if (a.eventDate && b.eventDate) {
          const dateCmp = b.eventDate.localeCompare(a.eventDate);
          if (dateCmp !== 0) return dateCmp;
          const deadlineCmp = (b.registrationDeadline ?? "").localeCompare(
            a.registrationDeadline ?? "",
          );
          if (deadlineCmp !== 0) return deadlineCmp;
        }
        return (a.providerPostId ?? a.url).localeCompare(b.providerPostId ?? b.url);
      })
      .slice(0, latestLimit);

    const datedValues = finalPosts
      .map((p) => p.eventDate)
      .filter((d): d is string => typeof d === "string" && ISO_DATE_ONLY_REGEX.test(d))
      .sort((a, b) => a.localeCompare(b));
    if (datedValues.length > 0) {
      effectiveWindow = {
        from: datedValues[0],
        to: datedValues[datedValues.length - 1],
        timezone: "Asia/Ho_Chi_Minh",
      };
    }
  }

  const status =
    errors.length === 0 ? "complete" : finalPosts.length > 0 ? "partial" : "failed";

  return {
    clubId: "coc-sai-gon",
    clubName: "Cóc Sài Gòn",
    sourceKind: "club_website",
    window: effectiveWindow,
    scannedAt,
    status,
    posts: finalPosts,
    errors,
  };
}
