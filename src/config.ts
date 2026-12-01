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
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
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

export function loadConfig(options: {
  mode?: "mock" | "live";
  env?: NodeJS.ProcessEnv;
  envFilePath?: string;
  runsDir?: string;
} = {}): HarnessConfig {
  const fileEnv = loadDotEnvFile(options.envFilePath);
  const env = { ...fileEnv, ...(options.env ?? process.env) };
  const mode = options.mode ?? "mock";

  return {
    mode,
    runsDir: options.runsDir ?? env.RUNS_DIR ?? DEFAULT_API_SETTINGS.runsDir,
    modelApiKey: (env.MODEL_API_KEY ?? env.DEEPSEEK_API_KEY ?? "").trim(),
    modelName: (env.MODEL_NAME ?? DEFAULT_API_SETTINGS.modelName).trim(),
    modelBaseUrl: (env.MODEL_BASE_URL ?? DEFAULT_API_SETTINGS.modelBaseUrl).trim().replace(/\/+$/, ""),
    modelTimeoutMs: parsePositiveInt(env.MODEL_TIMEOUT_MS, DEFAULT_API_SETTINGS.modelTimeoutMs),
    searchApiKey: (env.SEARCH_API_KEY ?? env.TAVILY_API_KEY ?? "").trim(),
    searchBaseUrl: (env.SEARCH_BASE_URL ?? DEFAULT_API_SETTINGS.searchBaseUrl).trim(),
    searchTimeoutMs: parsePositiveInt(env.SEARCH_TIMEOUT_MS, DEFAULT_API_SETTINGS.searchTimeoutMs),
    geminiApiKey: (env.GEMINI_API_KEY ?? "").trim(),
    geminiImageModel: (env.GEMINI_IMAGE_MODEL ?? DEFAULT_API_SETTINGS.geminiImageModel).trim(),
    geminiBaseUrl: (env.GEMINI_BASE_URL ?? DEFAULT_API_SETTINGS.geminiBaseUrl).trim().replace(/\/+$/, ""),
    geminiTimeoutMs: parsePositiveInt(env.GEMINI_TIMEOUT_MS, DEFAULT_API_SETTINGS.geminiTimeoutMs),
  };
}

export function isConfiguredSecret(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  const lower = trimmed.toLowerCase();
  return (
    !lower.startsWith("your_") &&
    !lower.includes("_here") &&
    !lower.includes("placeholder") &&
    !lower.includes("changeme")
  );
}

export function getMissingLiveEnvVars(
  config: HarnessConfig,
  options: { requireSearch?: boolean; requireGemini?: boolean } = {},
): string[] {
  const missing: string[] = [];
  if (!isConfiguredSecret(config.modelApiKey)) missing.push("MODEL_API_KEY");
  if (!config.modelName) missing.push("MODEL_NAME");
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
  options: { requireSearch?: boolean; requireGemini?: boolean } = {},
): void {
  if (config.mode !== "live") return;
  const missing = getMissingLiveEnvVars(config, options);
  if (missing.length > 0) {
    throw new Error(
      `Thiếu biến môi trường cho chế độ live: ${missing.join(", ")}. Hãy khai báo trong file .env (tham khảo .env.example).`,
    );
  }
}
