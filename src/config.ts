import fs from "node:fs";
import path from "node:path";
import { DEFAULT_API_SETTINGS } from "./constants.ts";

export type ImageProvider = "gemini" | "9router" | "comfyui";
export type VideoSceneProvider = "still" | "comfyui" | "python";
export type TtsProvider = "9router" | "windows";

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
  imageProvider: ImageProvider;
  geminiApiKey: string;
  geminiImageModel: string;
  geminiBaseUrl: string;
  geminiTimeoutMs: number;
  comfyUiUrl: string;
  comfyUiCheckpoint: string;
  comfyUiMotionModel: string;
  comfyUiTimeoutMs: number;
  videoSceneProvider: VideoSceneProvider;
  pythonBin: string;
  pythonMotionTimeoutMs: number;
  ttsProvider: TtsProvider;
  windowsTtsVoice: string;
  windowsTtsTimeoutMs: number;
  nineRouterUrl: string;
  nineRouterApiKey: string;
  nineRouterImageModel: string;
  nineRouterTtsModel: string;
  nineRouterTimeoutMs: number;
  ffmpegBin: string;
  ffprobeBin: string;
  videoAllowSvgRasterize: boolean;
}

function parseProvider<T extends string>(raw: string | undefined, field: string, fallback: T, choices: readonly T[]): T {
  const value = raw?.trim().toLowerCase();
  if (!value) return fallback;
  const match = choices.find((choice) => choice === value);
  if (match) return match;
  throw new Error(`${field} không hợp lệ. Chỉ chấp nhận ${choices.join(", ")}.`);
}

export function normalizeComfyUiUrl(value: string): string {
  const url = URL.parse(value);
  if (!url || url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("COMFYUI_URL phải là địa chỉ HTTP cục bộ, ví dụ http://127.0.0.1:8188.");
  }
  return url.origin;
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
      if (quote === '"') {
        // Parse escaped double-quoted value so Windows paths with spaces don't double backslashes on round-trip
        let parsed = "";
        let i = 1;
        while (i < value.length) {
          const ch = value[i];
          if (ch === "\\" && i + 1 < value.length && (value[i + 1] === "\\" || value[i + 1] === '"')) {
            parsed += value[i + 1];
            i += 2;
            continue;
          }
          if (ch === '"') break;
          parsed += ch;
          i += 1;
        }
        value = parsed;
      } else {
        const closingIdx = value.indexOf(quote, 1);
        value = closingIdx !== -1 ? value.slice(1, closingIdx) : value.slice(1);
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

function parseBoolFlag(value: string | undefined, fallback = false): boolean {
  if (!value) return fallback;
  const norm = value.trim().toLowerCase();
  if (norm === "1" || norm === "true" || norm === "yes" || norm === "on") return true;
  if (norm === "0" || norm === "false" || norm === "no" || norm === "off") return false;
  return fallback;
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
  const imageProvider = parseProvider<ImageProvider>(env.IMAGE_PROVIDER, "IMAGE_PROVIDER", DEFAULT_API_SETTINGS.imageProvider, ["gemini", "9router", "comfyui"]);
  const videoSceneProvider = parseProvider<VideoSceneProvider>(env.VIDEO_SCENE_PROVIDER, "VIDEO_SCENE_PROVIDER", "still", ["still", "comfyui", "python"]);
  const comfyUiUrl = firstNonEmpty(env.COMFYUI_URL, "http://127.0.0.1:8188");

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
    imageProvider,
    videoSceneProvider,
    pythonBin: firstNonEmpty(env.PYTHON_BIN, process.platform === "win32" ? "python" : "python3"),
    pythonMotionTimeoutMs: parsePositiveInt(env.PYTHON_MOTION_TIMEOUT_MS, 600_000),
    comfyUiUrl: imageProvider === "comfyui" || videoSceneProvider === "comfyui" ? normalizeComfyUiUrl(comfyUiUrl) : comfyUiUrl,
    comfyUiCheckpoint: firstNonEmpty(env.COMFYUI_CHECKPOINT, "DreamShaper_8_pruned.safetensors"),
    comfyUiMotionModel: firstNonEmpty(env.COMFYUI_MOTION_MODEL, "animatediff_lightning_4step_comfyui.safetensors"),
    comfyUiTimeoutMs: parsePositiveInt(env.COMFYUI_TIMEOUT_MS, 300_000),
    ttsProvider: parseProvider<TtsProvider>(env.TTS_PROVIDER, "TTS_PROVIDER", "9router", ["9router", "windows"]),
    windowsTtsVoice: firstNonEmpty(env.WINDOWS_TTS_VOICE, "vi-VN"),
    windowsTtsTimeoutMs: parsePositiveInt(env.WINDOWS_TTS_TIMEOUT_MS, 60_000),
    geminiApiKey: firstNonEmpty(env.GEMINI_API_KEY),
    geminiImageModel: firstNonEmpty(env.GEMINI_IMAGE_MODEL, DEFAULT_API_SETTINGS.geminiImageModel),
    geminiBaseUrl: firstNonEmpty(env.GEMINI_BASE_URL, DEFAULT_API_SETTINGS.geminiBaseUrl).replace(/\/+$/, ""),
    geminiTimeoutMs: parsePositiveInt(env.GEMINI_TIMEOUT_MS, DEFAULT_API_SETTINGS.geminiTimeoutMs),
    nineRouterUrl: firstNonEmpty(env.NINEROUTER_URL, DEFAULT_API_SETTINGS.nineRouterUrl).replace(/\/+$/, ""),
    nineRouterApiKey: firstNonEmpty(env.NINEROUTER_API_KEY),
    nineRouterImageModel: firstNonEmpty(
      env.NINEROUTER_IMAGE_MODEL,
      DEFAULT_API_SETTINGS.nineRouterImageModel,
    ),
    nineRouterTtsModel: firstNonEmpty(
      env.NINEROUTER_TTS_MODEL,
      DEFAULT_API_SETTINGS.nineRouterTtsModel,
    ),
    nineRouterTimeoutMs: parsePositiveInt(
      env.NINEROUTER_TIMEOUT_MS,
      DEFAULT_API_SETTINGS.nineRouterTimeoutMs,
    ),
    ffmpegBin: firstNonEmpty(env.FFMPEG_BIN, DEFAULT_API_SETTINGS.ffmpegBin),
    ffprobeBin: firstNonEmpty(env.FFPROBE_BIN, DEFAULT_API_SETTINGS.ffprobeBin),
    videoAllowSvgRasterize: parseBoolFlag(env.VIDEO_ALLOW_SVG_RASTERIZE, false),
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

export interface LiveEnvRequirementOptions {
  requireModel?: boolean;
  requireSearch?: boolean;
  requireGemini?: boolean;
  requireImage?: boolean;
  requireTts?: boolean;
}

export function getMissingLiveEnvVars(
  config: HarnessConfig,
  options: LiveEnvRequirementOptions = {},
): string[] {
  const missing: string[] = [];
  if (options.requireModel !== false) {
    if (!isConfiguredSecret(config.modelApiKey)) missing.push("MODEL_API_KEY");
    if (!config.modelName) missing.push("MODEL_NAME");
  }
  if (options.requireSearch !== false && !isConfiguredSecret(config.searchApiKey)) {
    missing.push("SEARCH_API_KEY");
  }
  const needImage = Boolean(options.requireImage || options.requireGemini);
  if (needImage) {
    if (config.imageProvider === "9router") {
      if (!isConfiguredSecret(config.nineRouterApiKey)) missing.push("NINEROUTER_API_KEY");
      if (!config.nineRouterUrl) missing.push("NINEROUTER_URL");
      if (!config.nineRouterImageModel) missing.push("NINEROUTER_IMAGE_MODEL");
    } else if (config.imageProvider === "gemini") {
      if (!isConfiguredSecret(config.geminiApiKey)) missing.push("GEMINI_API_KEY");
    }
  }
  if (options.requireTts && config.ttsProvider !== "windows") {
    if (!isConfiguredSecret(config.nineRouterApiKey)) missing.push("NINEROUTER_API_KEY");
    if (!config.nineRouterUrl) missing.push("NINEROUTER_URL");
    if (!config.nineRouterTtsModel) missing.push("NINEROUTER_TTS_MODEL");
  }
  return Array.from(new Set(missing));
}

export function assertLiveEnvReady(
  config: HarnessConfig,
  options: LiveEnvRequirementOptions = {},
): void {
  if (config.mode !== "live") return;
  const missing = getMissingLiveEnvVars(config, options);
  if (missing.length > 0) {
    throw new Error(
      `Thiếu biến môi trường cho chế độ live: ${missing.join(", ")}. Hãy khai báo trong file .env (tham khảo .env.example).`,
    );
  }
}
