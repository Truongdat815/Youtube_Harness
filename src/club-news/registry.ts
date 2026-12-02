import fs from "node:fs";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../utils/fs.ts";
import {
  ClubConfigSchema,
  ClubRegistryFileSchema,
  type ClubConfig,
  type ClubRegistryFile,
} from "./contracts.ts";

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
    throw new Error(`Không thể tạo clubId hợp lệ từ "${raw}".`);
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

export function resolveClubsFilePath(projectRoot: string, customPath?: string): string {
  if (typeof customPath === "string" && customPath.trim().length > 0) {
    return path.isAbsolute(customPath.trim())
      ? customPath.trim()
      : path.resolve(projectRoot, customPath.trim());
  }
  return path.resolve(projectRoot, DEFAULT_CLUBS_FILE_NAME);
}

export function getDefaultClubRegistry(): ClubRegistryFile {
  return ClubRegistryFileSchema.parse({
    version: 1,
    clubs: [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        enabled: true,
        queries: [
          "CLB Truyền thông Cóc Sài Gòn FPTU sự kiện hoạt động mới nhất",
          "Cóc Sài Gòn cocsaigon.club",
        ],
        includeDomains: ["cocsaigon.club", "facebook.com"],
        excludeDomains: [],
        homepageUrl: "https://cocsaigon.club",
        maxResults: 5,
      },
    ],
  });
}

export function loadClubRegistry(clubsFilePath: string): ClubRegistryFile {
  if (!fs.existsSync(clubsFilePath)) {
    return getDefaultClubRegistry();
  }
  const raw = readJsonFile(clubsFilePath);
  return ClubRegistryFileSchema.parse(raw);
}

export function saveClubRegistry(clubsFilePath: string, registry: ClubRegistryFile): void {
  const validated = ClubRegistryFileSchema.parse(registry);
  writeJsonAtomic(clubsFilePath, validated);
}

export interface UpsertClubInput {
  clubId?: string;
  clubName?: string;
  enabled?: boolean;
  queries?: string[];
  includeDomains?: string[];
  excludeDomains?: string[];
  homepageUrl?: string;
  maxResults?: number;
  notes?: string;
}

export function upsertClubConfig(
  clubsFilePath: string,
  input: UpsertClubInput,
): { registry: ClubRegistryFile; club: ClubConfig; created: boolean } {
  const registry = loadClubRegistry(clubsFilePath);
  const rawId = input.clubId?.trim();
  const rawName = input.clubName?.trim();

  if (!rawId && !rawName) {
    throw new Error("Cần cung cấp tên CLB (clubName) hoặc mã CLB (clubId).");
  }

  const targetId = rawId ? rawId.toLowerCase() : slugifyClubId(rawName!);
  const existingIdx = registry.clubs.findIndex((c) => c.clubId === targetId);
  const existing = existingIdx >= 0 ? registry.clubs[existingIdx] : undefined;

  const resolvedName = rawName || existing?.clubName;
  if (!resolvedName) {
    throw new Error(`Không tìm thấy CLB "${targetId}" và thiếu tên CLB (clubName) để tạo mới.`);
  }

  const cleanedQueries =
    input.queries !== undefined
      ? input.queries.map((q) => q.trim()).filter(Boolean)
      : undefined;
  const resolvedQueries =
    cleanedQueries && cleanedQueries.length > 0
      ? cleanedQueries
      : existing?.queries ?? [`${resolvedName} sự kiện hoạt động mới nhất`];

  const resolvedInclude =
    input.includeDomains !== undefined
      ? normalizeDomainList(input.includeDomains)
      : existing?.includeDomains ?? [];
  const resolvedExclude =
    input.excludeDomains !== undefined
      ? normalizeDomainList(input.excludeDomains)
      : existing?.excludeDomains ?? [];

  const resolvedHomepage =
    input.homepageUrl !== undefined
      ? input.homepageUrl.trim() || undefined
      : existing?.homepageUrl;

  const resolvedNotes =
    input.notes !== undefined
      ? input.notes.trim() || undefined
      : existing?.notes;

  const nextClub = ClubConfigSchema.parse({
    clubId: targetId,
    clubName: resolvedName,
    enabled: input.enabled ?? existing?.enabled ?? true,
    queries: resolvedQueries,
    includeDomains: resolvedInclude,
    excludeDomains: resolvedExclude,
    homepageUrl: resolvedHomepage,
    maxResults: input.maxResults ?? existing?.maxResults ?? 5,
    notes: resolvedNotes,
  });

  const nextClubs = [...registry.clubs];
  if (existingIdx >= 0) {
    nextClubs[existingIdx] = nextClub;
  } else {
    nextClubs.push(nextClub);
  }

  const updated = ClubRegistryFileSchema.parse({
    version: 1,
    clubs: nextClubs,
  });
  saveClubRegistry(clubsFilePath, updated);

  return {
    registry: updated,
    club: nextClub,
    created: existingIdx < 0,
  };
}

export function removeClubConfig(
  clubsFilePath: string,
  clubId: string,
): { registry: ClubRegistryFile; removed: ClubConfig } {
  const registry = loadClubRegistry(clubsFilePath);
  const target = clubId.trim().toLowerCase();
  const idx = registry.clubs.findIndex((c) => c.clubId === target);
  if (idx < 0) {
    throw new Error(`Không tìm thấy CLB có mã "${clubId}" trong danh sách.`);
  }
  const removed = registry.clubs[idx];
  const updated = ClubRegistryFileSchema.parse({
    version: 1,
    clubs: registry.clubs.filter((_, i) => i !== idx),
  });
  saveClubRegistry(clubsFilePath, updated);
  return { registry: updated, removed };
}

export function toggleClubConfig(
  clubsFilePath: string,
  clubId: string,
  enabled?: boolean,
): { registry: ClubRegistryFile; club: ClubConfig } {
  const registry = loadClubRegistry(clubsFilePath);
  const target = clubId.trim().toLowerCase();
  const idx = registry.clubs.findIndex((c) => c.clubId === target);
  if (idx < 0) {
    throw new Error(`Không tìm thấy CLB có mã "${clubId}" trong danh sách.`);
  }
  const current = registry.clubs[idx];
  const nextClub = ClubConfigSchema.parse({
    ...current,
    enabled: enabled ?? !current.enabled,
  });
  const nextClubs = [...registry.clubs];
  nextClubs[idx] = nextClub;
  const updated = ClubRegistryFileSchema.parse({
    version: 1,
    clubs: nextClubs,
  });
  saveClubRegistry(clubsFilePath, updated);
  return { registry: updated, club: nextClub };
}

export function selectClubsForScan(
  registry: ClubRegistryFile,
  clubIds?: string[],
): ClubConfig[] {
  if (clubIds && clubIds.length > 0) {
    const requested = clubIds.map((id) => id.trim().toLowerCase()).filter(Boolean);
    const byId = new Map(registry.clubs.map((c) => [c.clubId, c]));
    const missing = requested.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new Error(
        `Không tìm thấy CLB trong danh sách cấu hình: ${missing.join(", ")}.`,
      );
    }
    const selected: ClubConfig[] = [];
    const seen = new Set<string>();
    for (const id of requested) {
      if (!seen.has(id)) {
        seen.add(id);
        selected.push(byId.get(id)!);
      }
    }
    return selected;
  }

  const enabled = registry.clubs.filter((c) => c.enabled);
  if (enabled.length === 0) {
    throw new Error(
      "Chưa có CLB nào được bật để quét. Hãy bật hoặc thêm CLB trong clubs.json (hoặc qua tool ysh_clubs).",
    );
  }
  return enabled;
}
