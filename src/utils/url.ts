const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "ref",
  "source",
  "mibextid",
  "__tn__",
  "rdid",
  "share_url",
  "comment_id",
  "notif_id",
  "notif_t",
]);

const FACEBOOK_HOST_ALIASES = new Set([
  "m.facebook.com",
  "mbasic.facebook.com",
  "web.facebook.com",
  "touch.facebook.com",
]);

function canonicalizeHostname(hostname: string): string {
  const lower = hostname.toLowerCase().replace(/^www\./, "");
  return FACEBOOK_HOST_ALIASES.has(lower) ? "facebook.com" : lower;
}

function stripTrackingParams(searchParams: URLSearchParams): void {
  for (const key of [...searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower) || lower.startsWith("__cft__")) {
      searchParams.delete(key);
    }
  }
}

export function normalizeHttpUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl || !rawUrl.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    const proto = parsed.protocol.toLowerCase();
    if (proto !== "http:" && proto !== "https:") return undefined;
    parsed.protocol = proto;
    parsed.hostname = canonicalizeHostname(parsed.hostname);
    stripTrackingParams(parsed.searchParams);
    parsed.searchParams.sort();
    parsed.hash = "";
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    parsed.pathname = pathname;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = canonicalizeHostname(parsed.hostname);
    stripTrackingParams(parsed.searchParams);
    parsed.searchParams.sort();
    parsed.hash = "";
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    parsed.pathname = pathname;
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function extractDomain(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return canonicalizeHostname(parsed.hostname);
  } catch {
    return null;
  }
}

import { sha256Short } from "./text.ts";

export function deriveOriginIdFromUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const normalized = normalizeHttpUrl(rawUrl);
  if (!normalized) return null;
  const domain = extractDomain(normalized);
  if (!domain) return null;
  // Unify http:// and https:// so protocol variants collapse to the same originId
  const protocolAgnostic = normalized.replace(/^http:\/\//i, "https://");
  return `origin:${domain}:${sha256Short(protocolAgnostic, 8)}`;
}
