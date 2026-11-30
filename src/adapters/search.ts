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
import { normalizeForSimilarity, sha256Short } from "../utils/text.ts";
import { deriveOriginIdFromUrl, extractDomain, normalizeUrl } from "../utils/url.ts";

export interface SearchHit {
  title: string;
  url?: string;
  authorOrOrg?: string;
  originId?: string | null;
  passageText: string;
}

export interface SearchAdapter {
  search(query: string, options?: { maxResults?: number; timeoutMs?: number }): Promise<SearchHit[]>;
}

export function buildPublicSearchQueries(
  brief: CreatorBrief,
  maxQueries = WORKFLOW_LIMITS.maxSearchQueries,
): string[] {
  // Strictly built from public brief fields (topic, researchQuestions, keywords).
  // Never leaks internal referenceFiles content into external search queries.
  const queries: string[] = [];
  const pushUnique = (q: string) => {
    const clean = q.trim();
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
    pushUnique(`${brief.topic} cơ chế khoa học NASA NOAA`);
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
    url: "https://gml.noaa.gov/about/redsky.html#sunset",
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
