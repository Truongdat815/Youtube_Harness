import fs from "node:fs";
import path from "node:path";
import { DEFAULT_API_SETTINGS } from "./constants.ts";

export interface HarnessConfig {
  mode: "mock" | "live";
  runsDir: string;
  modelApiKey: string;
  modelName: string;
  modelBaseUrl: string;
  modelTimeoutMs: number;
  searchApiKey: string;
  searchBaseUrl: string;
  searchTimeoutMs: number;
  geminiApiKey: string;
  geminiImageModel: string;
  geminiBaseUrl: string;
  geminiTimeoutMs: number;
}

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^export\s+/i.test(line)) {
      line = line.replace(/^export\s+/i, "").trim();
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!key) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      const closingIdx = value.indexOf(quote, 1);
      if (closingIdx !== -1) {
        value = value.slice(1, closingIdx);
      } else {
        value = value.slice(1);
      }
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    result[key] = value;
  }
  return result;
}

export function loadDotEnvFile(envFilePath = path.resolve(process.cwd(), ".env")): Record<string, string> {
  if (!fs.existsSync(envFilePath)) {
    return {};
  }
  const raw = fs.readFileSync(envFilePath, "utf8");
  return parseDotEnv(raw);
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const val of values) {
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return "";
}

export function loadConfig(options: {
  mode?: "mock" | "live";
  env?: NodeJS.ProcessEnv;
  envFilePath?: string;
  runsDir?: string;
  preferFileEnv?: boolean;
} = {}): HarnessConfig {
  const fileEnv = loadDotEnvFile(options.envFilePath);
  const processEnv = options.env ?? process.env;
  const env: Record<string, string | undefined> = options.preferFileEnv
    ? { ...processEnv }
    : { ...fileEnv };
  const overlay = options.preferFileEnv ? fileEnv : processEnv;
  for (const [k, v] of Object.entries(overlay)) {
    if (typeof v === "string" && (v.trim().length > 0 || env[k] === undefined)) {
      env[k] = v;
    }
  }
  const mode = options.mode ?? "mock";

  return {
    mode,
    runsDir: firstNonEmpty(options.runsDir, env.RUNS_DIR, DEFAULT_API_SETTINGS.runsDir),
    modelApiKey: firstNonEmpty(env.MODEL_API_KEY, env.DEEPSEEK_API_KEY),
    modelName: firstNonEmpty(env.MODEL_NAME, DEFAULT_API_SETTINGS.modelName),
    modelBaseUrl: firstNonEmpty(env.MODEL_BASE_URL, DEFAULT_API_SETTINGS.modelBaseUrl).replace(/\/+$/, ""),
    modelTimeoutMs: parsePositiveInt(env.MODEL_TIMEOUT_MS, DEFAULT_API_SETTINGS.modelTimeoutMs),
    searchApiKey: firstNonEmpty(env.SEARCH_API_KEY, env.TAVILY_API_KEY),
    searchBaseUrl: firstNonEmpty(env.SEARCH_BASE_URL, DEFAULT_API_SETTINGS.searchBaseUrl),
    searchTimeoutMs: parsePositiveInt(env.SEARCH_TIMEOUT_MS, DEFAULT_API_SETTINGS.searchTimeoutMs),
    geminiApiKey: firstNonEmpty(env.GEMINI_API_KEY),
    geminiImageModel: firstNonEmpty(env.GEMINI_IMAGE_MODEL, DEFAULT_API_SETTINGS.geminiImageModel),
    geminiBaseUrl: firstNonEmpty(env.GEMINI_BASE_URL, DEFAULT_API_SETTINGS.geminiBaseUrl).replace(/\/+$/, ""),
    geminiTimeoutMs: parsePositiveInt(env.GEMINI_TIMEOUT_MS, DEFAULT_API_SETTINGS.geminiTimeoutMs),
  };
}

export function isConfiguredSecret(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  const lower = trimmed.toLowerCase();
  if (/^your[_-]/.test(lower)) return false;
  if (/[_-]here$/.test(lower)) return false;
  if (/^<.*>$/.test(trimmed)) return false;
  if (lower.includes("placeholder") || lower.includes("changeme") || /replace[_-]?me/.test(lower)) {
    return false;
  }
  return true;
}

export function getMissingLiveEnvVars(
  config: HarnessConfig,
  options: { requireModel?: boolean; requireSearch?: boolean; requireGemini?: boolean } = {},
): string[] {
  const missing: string[] = [];
  if (options.requireModel !== false) {
    if (!isConfiguredSecret(config.modelApiKey)) missing.push("MODEL_API_KEY");
    if (!config.modelName) missing.push("MODEL_NAME");
  }
  if (options.requireSearch !== false && !isConfiguredSecret(config.searchApiKey)) {
    missing.push("SEARCH_API_KEY");
  }
  if (options.requireGemini && !isConfiguredSecret(config.geminiApiKey)) {
    missing.push("GEMINI_API_KEY");
  }
  return missing;
}

export function assertLiveEnvReady(
  config: HarnessConfig,
  options: { requireModel?: boolean; requireSearch?: boolean; requireGemini?: boolean } = {},
): void {
  if (config.mode !== "live") return;
  const missing = getMissingLiveEnvVars(config, options);
  if (missing.length > 0) {
    throw new Error(
      `Thiếu biến môi trường cho chế độ live: ${missing.join(", ")}. Hãy khai báo trong file .env (tham khảo .env.example).`,
    );
  }
}
