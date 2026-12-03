import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../utils/fs.ts";
import {
  ClubConfigSchema,
  ClubRegistryFileSchema,
  NewsSourceConfigSchema,
  NewsSourcesRegistrySchema,
  type ClubConfig,
  type ClubRegistryFile,
  type GitHubTrendingPeriod,
  type NewsSourceConfig,
  type NewsSourceProvider,
  type NewsSourcesRegistry,
} from "./contracts.ts";

export const DEFAULT_NEWS_SOURCES_FILE_NAME = "news-sources.json";
export const DEFAULT_CLUBS_FILE_NAME = "clubs.json";

export function slugifyClubId(raw: string): string {
  const slug = raw
    .trim()
    .replace(/[đĐ]/g, "d")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  if (!slug) {
    throw new Error(`Không thể tạo id nguồn hợp lệ từ "${raw}".`);
  }
  return slug;
}

export function normalizeDomainEntry(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Tên miền (domain) không được để trống.");
  }
  let host = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`URL/domain không hợp lệ: "${raw}".`);
    }
    host = parsed.hostname;
  } else {
    host = trimmed.replace(/\/.*$/, "");
  }
  host = host.replace(/^www\./i, "").replace(/\/+$/, "").toLowerCase();
  if (!host || /\s/.test(host) || !host.includes(".")) {
    throw new Error(`Tên miền (domain) không hợp lệ: "${raw}".`);
  }
  return host;
}

function normalizeDomainList(domains?: string[]): string[] {
  if (!domains) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of domains) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const norm = normalizeDomainEntry(trimmed);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export function normalizePathPrefixEntry(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    throw new Error(`Phạm vi URL (includePathPrefixes) không hợp lệ: "${raw}".`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`URL phạm vi không hợp lệ: "${raw}".`);
    }
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    const p = parsed.pathname.toLowerCase().replace(/\/+$/, "") || "/";
    return p === "/" ? host : `${host}${p}`;
  }
  if (trimmed.startsWith("/")) {
    const p = trimmed.toLowerCase().replace(/\/+$/, "") || "/";
    return p;
  }
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0) {
    const p = `/${trimmed.toLowerCase().replace(/\/+$/, "")}`;
    return p;
  }
  const host = trimmed.slice(0, slashIdx).replace(/^www\./i, "").toLowerCase();
  const rest = trimmed.slice(slashIdx).toLowerCase().replace(/\/+$/, "") || "/";
  if (!host.includes(".")) {
    return `/${trimmed.toLowerCase().replace(/\/+$/, "")}`;
  }
  return rest === "/" ? host : `${host}${rest}`;
}

function normalizePathPrefixList(prefixes?: string[]): string[] {
  if (!prefixes) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of prefixes) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const norm = normalizePathPrefixEntry(trimmed);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function domainMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function pathMatches(pathname: string, prefixPath: string): boolean {
  const cleanPrefix = prefixPath.length > 1 ? prefixPath.replace(/\/+$/, "") : prefixPath;
  if (cleanPrefix === "/") return true;
  return pathname === cleanPrefix || pathname.startsWith(`${cleanPrefix}/`);
}

function normalizeScopeDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const u = /^https?:\/\//i.test(trimmed) ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0]
      .replace(/:\d+$/, "");
  }
}

/**
 * Verifies a URL matches `includeDomains`, `includePathPrefixes`, and is not blocked by `excludeDomains`
 * (all comparisons lowercase, `www.` stripped, trailing slashes normalized).
 */
export function matchesSourceUrlScope(
  rawUrl: string,
  includeDomains: string[] = [],
  includePathPrefixes: string[] = [],
  excludeDomains: string[] = [],
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const hostname = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (excludeDomains.length > 0) {
    const blocked = excludeDomains.some((d) => {
      const clean = normalizeScopeDomain(d);
      return clean ? domainMatches(hostname, clean) : false;
    });
    if (blocked) return false;
  }

  if (includeDomains.length > 0) {
    const allowedDomain = includeDomains.some((d) => {
      const clean = normalizeScopeDomain(d);
      return clean ? domainMatches(hostname, clean) : false;
    });
    if (!allowedDomain) return false;
  }

  if (includePathPrefixes.length > 0) {
    const allowedPrefix = includePathPrefixes.some((rawPrefix) => {
      let entry = rawPrefix.trim().toLowerCase();
      if (!entry) return false;
      if (/^https?:\/\//i.test(entry)) {
        try {
          const parsedPrefix = new URL(entry);
          const hostPart = parsedPrefix.hostname.replace(/^www\./i, "").toLowerCase();
          const pathPart = parsedPrefix.pathname.toLowerCase() || "/";
          return domainMatches(hostname, hostPart) && pathMatches(pathname, pathPart);
        } catch {
          return false;
        }
      }
      if (entry.startsWith("/")) {
        return pathMatches(pathname, entry);
      }
      entry = entry.replace(/^www\./i, "");
      const slashIdx = entry.indexOf("/");
      if (slashIdx < 0) {
        return domainMatches(hostname, entry);
      }
      const hostPart = entry.slice(0, slashIdx);
      const pathPart = entry.slice(slashIdx) || "/";
      return domainMatches(hostname, hostPart) && pathMatches(pathname, pathPart);
    });
    if (!allowedPrefix) return false;
  }

  return true;
}

export function clubConfigToNewsSource(club: ClubConfig): NewsSourceConfig {
  return NewsSourceConfigSchema.parse({
    id: club.clubId,
    name: club.clubName,
    provider: club.provider ?? "tavily",
    enabled: club.enabled ?? true,
    queries: club.queries ?? [],
    includeDomains: club.includeDomains ?? [],
    excludeDomains: club.excludeDomains ?? [],
    includePathPrefixes: club.includePathPrefixes ?? [],
    repository: club.repository,
    trendingPeriod:
      (club.provider ?? "tavily") === "github_trending"
        ? club.trendingPeriod ?? "weekly"
        : club.trendingPeriod,
    trendingLanguage: club.trendingLanguage,
    homepageUrl: club.homepageUrl,
    maxResults: club.maxResults ?? 5,
    notes: club.notes,
  });
}

export function newsSourceToClubConfig(src: NewsSourceConfig): ClubConfig {
  return ClubConfigSchema.parse({
    clubId: src.id,
    clubName: src.name,
    provider: src.provider,
    enabled: src.enabled,
    queries: src.queries,
    includeDomains: src.includeDomains,
    excludeDomains: src.excludeDomains,
    includePathPrefixes: src.includePathPrefixes,
    repository: src.repository,
    trendingPeriod: src.trendingPeriod,
    trendingLanguage: src.trendingLanguage,
    homepageUrl: src.homepageUrl,
    maxResults: src.maxResults,
    notes: src.notes,
  });
}

export function getDemoNewsSources(): NewsSourceConfig[] {
  return [
    NewsSourceConfigSchema.parse({
      id: "deepseek-harness-releases",
      name: "DeepSeek Harness Releases",
      provider: "github_releases",
      enabled: true,
      queries: [],
      includeDomains: [],
      excludeDomains: [],
      includePathPrefixes: [],
      repository: "deepseek-ai/deepseek-harness",
      homepageUrl: "https://github.com/deepseek-ai/deepseek-harness/releases",
      maxResults: 5,
    }),
    NewsSourceConfigSchema.parse({
      id: "github-trending-weekly",
      name: "GitHub Trending tuần",
      provider: "github_trending",
      enabled: true,
      queries: [],
      includeDomains: [],
      excludeDomains: [],
      includePathPrefixes: [],
      trendingPeriod: "weekly",
      homepageUrl: "https://github.com/trending?since=weekly",
      maxResults: 5,
    }),
    NewsSourceConfigSchema.parse({
      id: "aws-devops-blog",
      name: "AWS DevOps Blog Tutorials",
      provider: "tavily",
      enabled: true,
      queries: ["AWS DevOps Blog tutorial", "AWS DevOps Blog hands-on guide"],
      includeDomains: ["aws.amazon.com"],
      excludeDomains: [],
      includePathPrefixes: ["/blogs/devops"],
      homepageUrl: "https://aws.amazon.com/blogs/devops/",
      maxResults: 5,
    }),
  ];
}

export interface ResolvedNewsSourcesPaths {
  readPath: string;
  writePath: string;
  isCustom: boolean;
  legacyFallback: boolean;
}

const PROTECTED_REGISTRY_TARGETS = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/i,
  /(?:^|\/)runs\/[^/]+\.json$/i,
  /(?:^|\/)runs\/_club-news(?:\/|$)/i,
];

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function assertSafeCustomRegistryPath(projectRoot: string, customPath: string): string {
  const trimmed = customPath.trim();
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(projectRoot, trimmed);
  if (!isPathInsideDir(resolved, projectRoot) && !isPathInsideDir(resolved, os.tmpdir())) {
    throw new Error(`Đường dẫn cấu hình nguồn tin vượt ra ngoài phạm vi cho phép: ${customPath}`);
  }
  const norm = resolved.replace(/\\/g, "/");
  if (PROTECTED_REGISTRY_TARGETS.some((re) => re.test(norm))) {
    throw new Error(`Không được dùng đường dẫn được bảo vệ làm file nguồn tin: ${customPath}`);
  }
  return resolved;
}

export function resolveNewsSourcesPaths(
  projectRoot: string,
  customPath?: string,
): ResolvedNewsSourcesPaths {
  if (typeof customPath === "string" && customPath.trim().length > 0) {
    const resolved = assertSafeCustomRegistryPath(projectRoot, customPath);
    return {
      readPath: resolved,
      writePath: resolved,
      isCustom: true,
      legacyFallback: path.basename(resolved).toLowerCase() === DEFAULT_CLUBS_FILE_NAME,
    };
  }

  const newsPath = path.resolve(projectRoot, DEFAULT_NEWS_SOURCES_FILE_NAME);
  if (fs.existsSync(newsPath)) {
    return {
      readPath: newsPath,
      writePath: newsPath,
      isCustom: false,
      legacyFallback: false,
    };
  }

  const clubsPath = path.resolve(projectRoot, DEFAULT_CLUBS_FILE_NAME);
  if (fs.existsSync(clubsPath)) {
    return {
      readPath: clubsPath,
      writePath: newsPath,
      isCustom: false,
      legacyFallback: true,
    };
  }

  return {
    readPath: newsPath,
    writePath: newsPath,
    isCustom: false,
    legacyFallback: false,
  };
}

export function resolveClubsFilePath(projectRoot: string, customPath?: string): string {
  if (typeof customPath === "string" && customPath.trim().length > 0) {
    return assertSafeCustomRegistryPath(projectRoot, customPath);
  }
  return resolveNewsSourcesPaths(projectRoot).readPath;
}

export function getDefaultClubRegistry(): ClubRegistryFile {
  return ClubRegistryFileSchema.parse({
    version: 1,
    clubs: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        provider: "tavily",
        enabled: true,
        queries: [
          "CLB Truyền thông Cóc Sài Gòn FPTU sự kiện hoạt động mới nhất",
          "Cóc Sài Gòn cocsaigon.club",
        ],
        includeDomains: ["cocsaigon.club", "facebook.com"],
        excludeDomains: [],
        includePathPrefixes: [],
        homepageUrl: "https://cocsaigon.club",
        maxResults: 5,
      },
    ],
  });
}

function mergeDemoSourcesIntoLegacy(existing: NewsSourceConfig[]): NewsSourceConfig[] {
  const merged = [...existing];
  const seen = new Set(existing.map((s) => s.id));
  for (const demo of getDemoNewsSources()) {
    if (!seen.has(demo.id)) {
      merged.push(demo);
      seen.add(demo.id);
    }
  }
  return merged;
}

export function loadNewsSourcesRegistry(
  pathOrRoot: string,
  options: {
    customPath?: string;
    includeDemoWhenMigrating?: boolean;
  } = {},
): {
  registry: NewsSourcesRegistry;
  paths: ResolvedNewsSourcesPaths;
} {
  let paths: ResolvedNewsSourcesPaths;
  if (
    options.customPath !== undefined ||
    (fs.existsSync(pathOrRoot) && fs.statSync(pathOrRoot).isDirectory())
  ) {
    paths = resolveNewsSourcesPaths(pathOrRoot, options.customPath);
  } else {
    paths = {
      readPath: pathOrRoot,
      writePath: pathOrRoot,
      isCustom: true,
      legacyFallback: path.basename(pathOrRoot).toLowerCase() === DEFAULT_CLUBS_FILE_NAME,
    };
  }

  if (!fs.existsSync(paths.readPath)) {
    if (path.basename(paths.readPath).toLowerCase() === DEFAULT_CLUBS_FILE_NAME) {
      const legacyDefault = getDefaultClubRegistry();
      return {
        registry: NewsSourcesRegistrySchema.parse({
          version: 1,
          sources: legacyDefault.clubs.map(clubConfigToNewsSource),
        }),
        paths,
      };
    }
    return {
      registry: NewsSourcesRegistrySchema.parse({
        version: 1,
        sources: getDemoNewsSources(),
      }),
      paths,
    };
  }

  const raw = readJsonFile(paths.readPath) as Record<string, unknown>;
  if (raw && typeof raw === "object" && Array.isArray(raw.sources)) {
    return {
      registry: NewsSourcesRegistrySchema.parse(raw),
      paths,
    };
  }

  const legacyParsed = ClubRegistryFileSchema.parse(raw);
  const converted = legacyParsed.clubs.map(clubConfigToNewsSource);
  const shouldAppendDemo =
    options.includeDemoWhenMigrating !== undefined
      ? options.includeDemoWhenMigrating
      : !paths.isCustom;
  const sources = shouldAppendDemo ? mergeDemoSourcesIntoLegacy(converted) : converted;

  return {
    registry: NewsSourcesRegistrySchema.parse({
      version: 1,
      sources,
    }),
    paths,
  };
}

export function saveNewsSourcesRegistry(
  writePath: string,
  registry: NewsSourcesRegistry,
): void {
  const validated = NewsSourcesRegistrySchema.parse(registry);
  writeJsonAtomic(writePath, validated);
}

export function loadClubRegistry(clubsFilePath: string): ClubRegistryFile {
  const { registry } = loadNewsSourcesRegistry(clubsFilePath, {
    includeDemoWhenMigrating: false,
  });
  return ClubRegistryFileSchema.parse({
    version: 1,
    clubs: registry.sources.map(newsSourceToClubConfig),
  });
}

export function saveClubRegistry(clubsFilePath: string, registry: ClubRegistryFile): void {
  const validated = ClubRegistryFileSchema.parse(registry);
  writeJsonAtomic(clubsFilePath, validated);
}

export interface UpsertNewsSourceInput {
  id?: string;
  clubId?: string;
  name?: string;
  clubName?: string;
  provider?: NewsSourceProvider;
  enabled?: boolean;
  queries?: string[];
  includeDomains?: string[];
  excludeDomains?: string[];
  includePathPrefixes?: string[];
  repository?: string;
  trendingPeriod?: GitHubTrendingPeriod;
  trendingLanguage?: string;
  homepageUrl?: string;
  maxResults?: number;
  notes?: string;
}

export type UpsertClubInput = UpsertNewsSourceInput;

function writeRegistryRespectingFormat(
  targetPath: string,
  registry: NewsSourcesRegistry,
  preserveLegacyFormat: boolean,
): void {
  if (preserveLegacyFormat) {
    saveClubRegistry(targetPath, {
      version: 1,
      clubs: registry.sources.map(newsSourceToClubConfig),
    });
  } else {
    saveNewsSourcesRegistry(targetPath, registry);
  }
}

export function upsertNewsSource(
  pathOrRoot: string,
  input: UpsertNewsSourceInput,
  options: { customPath?: string } = {},
): {
  registry: NewsSourcesRegistry;
  source: NewsSourceConfig;
  created: boolean;
  writtenPath: string;
} {
  const { registry, paths } = loadNewsSourcesRegistry(pathOrRoot, {
    customPath: options.customPath,
  });
  const rawId = (input.id ?? input.clubId)?.trim();
  const rawName = (input.name ?? input.clubName)?.trim();

  if (!rawId && !rawName) {
    throw new Error("Cần cung cấp tên nguồn tin (name) hoặc mã nguồn (id).");
  }

  const targetId = rawId ? rawId.toLowerCase() : slugifyClubId(rawName!);
  const existingIdx = registry.sources.findIndex((s) => s.id === targetId);
  const existing = existingIdx >= 0 ? registry.sources[existingIdx] : undefined;

  const resolvedName = rawName || existing?.name;
  if (!resolvedName) {
    throw new Error(`Không tìm thấy nguồn "${targetId}" và thiếu tên nguồn (name) để tạo mới.`);
  }

  const provider: NewsSourceProvider = input.provider ?? existing?.provider ?? "tavily";

  const cleanedQueries =
    input.queries !== undefined
      ? input.queries.map((q) => q.trim()).filter(Boolean)
      : undefined;
  const resolvedQueries =
    provider === "tavily"
      ? cleanedQueries && cleanedQueries.length > 0
        ? cleanedQueries
        : existing?.queries && existing.queries.length > 0
          ? existing.queries
          : [`${resolvedName} sự kiện hoạt động mới nhất`]
      : cleanedQueries ?? existing?.queries ?? [];

  const resolvedInclude =
    input.includeDomains !== undefined
      ? normalizeDomainList(input.includeDomains)
      : existing?.includeDomains ?? [];
  const resolvedExclude =
    input.excludeDomains !== undefined
      ? normalizeDomainList(input.excludeDomains)
      : existing?.excludeDomains ?? [];
  const resolvedPathPrefixes =
    input.includePathPrefixes !== undefined
      ? normalizePathPrefixList(input.includePathPrefixes)
      : existing?.includePathPrefixes ?? [];

  const resolvedRepo =
    input.repository !== undefined
      ? input.repository.trim() || undefined
      : provider === "github_releases"
        ? existing?.repository
        : undefined;

  const resolvedTrendingPeriod =
    provider === "github_trending"
      ? input.trendingPeriod ?? existing?.trendingPeriod ?? "weekly"
      : input.trendingPeriod ?? existing?.trendingPeriod;

  const resolvedTrendingLang =
    input.trendingLanguage !== undefined
      ? input.trendingLanguage.trim() || undefined
      : existing?.trendingLanguage;

  const resolvedHomepage =
    input.homepageUrl !== undefined
      ? input.homepageUrl.trim() || undefined
      : existing?.homepageUrl;

  const resolvedNotes =
    input.notes !== undefined ? input.notes.trim() || undefined : existing?.notes;

  const nextSource = NewsSourceConfigSchema.parse({
    id: targetId,
    name: resolvedName,
    provider,
    enabled: input.enabled ?? existing?.enabled ?? true,
    queries: resolvedQueries,
    includeDomains: resolvedInclude,
    excludeDomains: resolvedExclude,
    includePathPrefixes: resolvedPathPrefixes,
    repository: resolvedRepo,
    trendingPeriod: resolvedTrendingPeriod,
    trendingLanguage: resolvedTrendingLang,
    homepageUrl: resolvedHomepage,
    maxResults: input.maxResults ?? existing?.maxResults ?? 5,
    notes: resolvedNotes,
  });

  const nextSources = [...registry.sources];
  if (existingIdx >= 0) {
    nextSources[existingIdx] = nextSource;
  } else {
    nextSources.push(nextSource);
  }

  const updated = NewsSourcesRegistrySchema.parse({
    version: 1,
    sources: nextSources,
  });

  const preserveLegacyFormat =
    paths.isCustom && path.basename(paths.writePath).toLowerCase() === DEFAULT_CLUBS_FILE_NAME;
  writeRegistryRespectingFormat(paths.writePath, updated, preserveLegacyFormat);

  return {
    registry: updated,
    source: nextSource,
    created: existingIdx < 0,
    writtenPath: paths.writePath,
  };
}

export function upsertClubConfig(
  clubsFilePath: string,
  input: UpsertClubInput,
): { registry: ClubRegistryFile; club: ClubConfig; created: boolean } {
  const res = upsertNewsSource(clubsFilePath, input);
  return {
    registry: {
      version: 1,
      clubs: res.registry.sources.map(newsSourceToClubConfig),
    },
    club: newsSourceToClubConfig(res.source),
    created: res.created,
  };
}

export function removeNewsSource(
  pathOrRoot: string,
  sourceId: string,
  options: { customPath?: string } = {},
): {
  registry: NewsSourcesRegistry;
  removed: NewsSourceConfig;
  writtenPath: string;
} {
  const { registry, paths } = loadNewsSourcesRegistry(pathOrRoot, {
    customPath: options.customPath,
  });
  const target = sourceId.trim().toLowerCase();
  const idx = registry.sources.findIndex((s) => s.id === target);
  if (idx < 0) {
    throw new Error(`Không tìm thấy nguồn tin (hoặc CLB) có mã "${sourceId}" trong danh sách.`);
  }
  const removed = registry.sources[idx];
  const updated = NewsSourcesRegistrySchema.parse({
    version: 1,
    sources: registry.sources.filter((_, i) => i !== idx),
  });
  const preserveLegacyFormat =
    paths.isCustom && path.basename(paths.writePath).toLowerCase() === DEFAULT_CLUBS_FILE_NAME;
  writeRegistryRespectingFormat(paths.writePath, updated, preserveLegacyFormat);

  return { registry: updated, removed, writtenPath: paths.writePath };
}

export function removeClubConfig(
  clubsFilePath: string,
  clubId: string,
): { registry: ClubRegistryFile; removed: ClubConfig } {
  const res = removeNewsSource(clubsFilePath, clubId);
  return {
    registry: {
      version: 1,
      clubs: res.registry.sources.map(newsSourceToClubConfig),
    },
    removed: newsSourceToClubConfig(res.removed),
  };
}

export function toggleNewsSource(
  pathOrRoot: string,
  sourceId: string,
  enabled?: boolean,
  options: { customPath?: string } = {},
): {
  registry: NewsSourcesRegistry;
  source: NewsSourceConfig;
  writtenPath: string;
} {
  const { registry, paths } = loadNewsSourcesRegistry(pathOrRoot, {
    customPath: options.customPath,
  });
  const target = sourceId.trim().toLowerCase();
  const idx = registry.sources.findIndex((s) => s.id === target);
  if (idx < 0) {
    throw new Error(`Không tìm thấy nguồn tin (hoặc CLB) có mã "${sourceId}" trong danh sách.`);
  }
  const current = registry.sources[idx];
  const nextSource = NewsSourceConfigSchema.parse({
    ...current,
    enabled: enabled ?? !current.enabled,
  });
  const nextSources = [...registry.sources];
  nextSources[idx] = nextSource;
  const updated = NewsSourcesRegistrySchema.parse({
    version: 1,
    sources: nextSources,
  });
  const preserveLegacyFormat =
    paths.isCustom && path.basename(paths.writePath).toLowerCase() === DEFAULT_CLUBS_FILE_NAME;
  writeRegistryRespectingFormat(paths.writePath, updated, preserveLegacyFormat);

  return { registry: updated, source: nextSource, writtenPath: paths.writePath };
}

export function toggleClubConfig(
  clubsFilePath: string,
  clubId: string,
  enabled?: boolean,
): { registry: ClubRegistryFile; club: ClubConfig } {
  const res = toggleNewsSource(clubsFilePath, clubId, enabled);
  return {
    registry: {
      version: 1,
      clubs: res.registry.sources.map(newsSourceToClubConfig),
    },
    club: newsSourceToClubConfig(res.source),
  };
}

export function selectNewsSourcesForScan(
  registry: NewsSourcesRegistry,
  sourceIds?: string[],
): NewsSourceConfig[] {
  if (sourceIds && sourceIds.length > 0) {
    const requested = sourceIds.map((id) => id.trim().toLowerCase()).filter(Boolean);
    const byId = new Map(registry.sources.map((s) => [s.id, s]));
    const missing = requested.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new Error(
        `Không tìm thấy nguồn tin trong danh sách cấu hình: ${missing.join(", ")}.`,
      );
    }
    const selected: NewsSourceConfig[] = [];
    const seen = new Set<string>();
    for (const id of requested) {
      if (!seen.has(id)) {
        seen.add(id);
        selected.push(byId.get(id)!);
      }
    }
    return selected;
  }

  const enabled = registry.sources.filter((s) => s.enabled);
  if (enabled.length === 0) {
    throw new Error(
      "Chưa có nguồn tin nào được bật để quét. Hãy bật hoặc thêm nguồn trong news-sources.json (hoặc qua tool ysh_news_sources).",
    );
  }
  return enabled;
}

export function selectClubsForScan(
  registry: ClubRegistryFile,
  clubIds?: string[],
): ClubConfig[] {
  const converted: NewsSourcesRegistry = {
    version: 1,
    sources: registry.clubs.map(clubConfigToNewsSource),
  };
  return selectNewsSourcesForScan(converted, clubIds).map(newsSourceToClubConfig);
}
