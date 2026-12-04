import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isConfiguredSecret, loadConfig, type HarnessConfig, type ImageProvider } from "./config.ts";
export { isConfiguredSecret };
import { CreatorBriefSchema } from "./contracts.ts";
import { loadSourcesInputFile } from "./ingestion.ts";
import { readJsonFile } from "./utils/fs.ts";
import { VerifierBenchmarkDatasetSchema } from "./verifier-eval.ts";

export interface DoctorCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  nodeVersion: string;
  envFileExists: boolean;
  imageProvider: ImageProvider;
  liveReadyCore: boolean;
  liveReadyGeminiImages: boolean;
  liveReadyImages: boolean;
  liveReadyTts: boolean;
  liveReadyVideo: boolean;
  checks: DoctorCheckItem[];
}

function checkPythonMotionRuntime(bin: string): { ok: boolean; detail: string } {
  try {
    const res = spawnSync(
      bin,
      ["-c", "import sys, PIL, numpy; print('Python %s, Pillow %s, NumPy %s' % (sys.version.split()[0], PIL.__version__, numpy.__version__))"],
      { encoding: "utf8", timeout: 8000, windowsHide: true },
    );
    if (res.error) {
      return { ok: false, detail: `Chưa tìm thấy "${bin}" (cài Python 3 hoặc cấu hình PYTHON_BIN)` };
    }
    if (res.status !== 0) {
      return { ok: false, detail: `Thiếu thư viện Python (chạy: ${bin} -m pip install pillow numpy)` };
    }
    return { ok: true, detail: (res.stdout || "OK").trim() };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function defaultCheckBinary(bin: string): { ok: boolean; detail: string } {
  try {
    const res = spawnSync(bin, ["-version"], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    });
    if (res.error) {
      const code = (res.error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return {
          ok: false,
          detail: `Chưa tìm thấy "${bin}" trên PATH (cài đặt hoặc cấu hình biến FFMPEG_BIN/FFPROBE_BIN)`,
        };
      }
      return { ok: false, detail: `Lỗi kiểm tra "${bin}": ${res.error.message}` };
    }
    if (res.status !== 0) {
      return { ok: false, detail: `"${bin} -version" thoát mã ${res.status}` };
    }
    const firstLine = (res.stdout || res.stderr || "").split(/\r?\n/)[0]?.trim() || "OK";
    return { ok: true, detail: firstLine };
  } catch (err) {
    return {
      ok: false,
      detail: `Không kiểm tra được "${bin}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function maskSecretStatus(value: string): string {
  if (!value || value.trim().length === 0) return "CHƯA CẤU HÌNH";
  if (!isConfiguredSecret(value)) return "CÒN PLACEHOLDER (chưa điền key thật)";
  return `Đã cấu hình (${value.length} ký tự)`;
}

export function checkFixtureIntegrity(baseDir = process.cwd()): DoctorCheckItem[] {
  const items: DoctorCheckItem[] = [];
  const check = (name: string, fn: () => string) => {
    try {
      items.push({ name, ok: true, detail: fn() });
    } catch (err) {
      items.push({
        name,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  check("fixture:brief.json", () => {
    const b = CreatorBriefSchema.parse(readJsonFile(path.resolve(baseDir, "fixtures/brief.json")));
    return `Hợp lệ (${b.topic})`;
  });

  check("fixture:sources-demo.json", () => {
    const s = loadSourcesInputFile("fixtures/sources-demo.json", baseDir);
    return `Hợp lệ (${s.sources.length} nguồn, ${s.passages.length} đoạn)`;
  });

  check("fixture:verifier-benchmark", () => {
    const d = VerifierBenchmarkDatasetSchema.parse(
      readJsonFile(path.resolve(baseDir, "fixtures/verifier-benchmark/dataset.json")),
    );
    return `Hợp lệ (${d.expectedClaims.length} claims, ${d.expectedLinks.length} cặp nhãn)`;
  });

  return items;
}

export function runDoctorDiagnostics(options: {
  env?: NodeJS.ProcessEnv;
  envFilePath?: string;
  baseDir?: string;
  preferFileEnv?: boolean;
  checkBinary?: (bin: string) => { ok: boolean; detail: string };
} = {}): DoctorReport {
  const baseDir = options.baseDir ?? process.cwd();
  const envFilePath = options.envFilePath ?? path.resolve(baseDir, ".env");
  const envFileExists = fs.existsSync(envFilePath);
  const majorNode = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);

  let config: HarnessConfig;
  try {
    config = loadConfig({
      mode: "live",
      env: options.env,
      envFilePath,
      preferFileEnv: options.preferFileEnv,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      nodeVersion: process.versions.node,
      envFileExists,
      imageProvider: "gemini",
      liveReadyCore: false,
      liveReadyGeminiImages: false,
      liveReadyImages: false,
      liveReadyTts: false,
      liveReadyVideo: false,
      checks: [
        {
          name: "runtime:node",
          ok: majorNode >= 24,
          detail: `Node.js v${process.versions.node} (yêu cầu >= 24)`,
        },
        {
          name: "env:file",
          ok: envFileExists,
          detail: envFileExists ? `Tìm thấy ${envFilePath}` : `Chưa có file .env (copy từ .env.example)`,
        },
        {
          name: "config:error",
          ok: false,
          detail: msg,
        },
        ...checkFixtureIntegrity(baseDir),
      ],
    };
  }

  const modelReady = isConfiguredSecret(config.modelApiKey) && config.modelName.trim().length > 0;
  const searchReady = isConfiguredSecret(config.searchApiKey);
  const geminiReady = isConfiguredSecret(config.geminiApiKey);
  const geminiRasterCapable =
    geminiReady &&
    (config.geminiImageModel.toLowerCase().startsWith("imagen") ||
      config.geminiImageModel.toLowerCase().includes("image"));
  const nineRouterReady =
    isConfiguredSecret(config.nineRouterApiKey) &&
    config.nineRouterUrl.trim().length > 0;
  const nineRouterImageReady =
    nineRouterReady && config.nineRouterImageModel.trim().length > 0;
  const nineRouterTtsReady =
    nineRouterReady && config.nineRouterTtsModel.trim().length > 0;
  const activeImagesReady = config.imageProvider === "comfyui" ||
    (config.imageProvider === "9router" ? nineRouterImageReady : geminiReady);
  const activeRasterImagesReady = config.imageProvider === "comfyui" ||
    (config.imageProvider === "9router" ? nineRouterImageReady : geminiRasterCapable);
  const windowsTtsReady = process.platform === "win32";

  const checkBin = options.checkBinary ?? defaultCheckBinary;
  const ffmpegStatus = checkBin(config.ffmpegBin);
  const ffprobeStatus = checkBin(config.ffprobeBin);

  const checks: DoctorCheckItem[] = [
    {
      name: "runtime:node",
      ok: majorNode >= 24,
      detail: `Node.js v${process.versions.node} (yêu cầu >= 24)`,
    },
    {
      name: "env:file",
      ok: envFileExists,
      detail: envFileExists ? `Tìm thấy ${envFilePath}` : `Chưa có file .env (copy từ .env.example)`,
    },
    {
      name: "live:deepseek",
      ok: modelReady,
      detail: `MODEL_API_KEY=${maskSecretStatus(config.modelApiKey)}, MODEL_NAME=${config.modelName}, BASE=${config.modelBaseUrl}`,
    },
    {
      name: "live:tavily",
      ok: searchReady,
      detail: `SEARCH_API_KEY=${maskSecretStatus(config.searchApiKey)}, BASE=${config.searchBaseUrl}`,
    },
    {
      name: "live:image-provider",
      ok: activeImagesReady,
      detail: config.imageProvider === "comfyui"
        ? `IMAGE_PROVIDER=comfyui, URL=${config.comfyUiUrl}, model=${config.comfyUiCheckpoint}`
        : `IMAGE_PROVIDER=${config.imageProvider}, trạng thái=${activeImagesReady ? "Sẵn sàng" : "Thiếu credential hoặc model"}`,
    },
    {
      name: "live:gemini-image",
      ok: geminiReady,
      detail: `GEMINI_API_KEY=${maskSecretStatus(config.geminiApiKey)}, MODEL=${config.geminiImageModel}`,
    },
    {
      name: "live:9router-image",
      ok: nineRouterImageReady,
      detail: `NINEROUTER_API_KEY=${maskSecretStatus(config.nineRouterApiKey)}, URL=${config.nineRouterUrl}, MODEL=${config.nineRouterImageModel}`,
    },
    {
      name: "live:9router-tts",
      ok: nineRouterTtsReady,
      detail: `NINEROUTER_API_KEY=${maskSecretStatus(config.nineRouterApiKey)}, URL=${config.nineRouterUrl}, MODEL=${config.nineRouterTtsModel}`,
    },
    {
      name: "runtime:ffmpeg",
      ok: ffmpegStatus.ok,
      detail: `${config.ffmpegBin}: ${ffmpegStatus.detail}`,
    },
    {
      name: "runtime:ffprobe",
      ok: ffprobeStatus.ok,
      detail: `${config.ffprobeBin}: ${ffprobeStatus.detail}`,
    },
    ...checkFixtureIntegrity(baseDir),
  ];
  if (config.videoSceneProvider === "comfyui") {
    checks.push({ name: "live:comfyui-motion-config", ok: true, detail: `${config.comfyUiUrl}, model=${config.comfyUiMotionModel}` });
  }
  const pythonMotionStatus = config.videoSceneProvider === "python" ? checkPythonMotionRuntime(config.pythonBin) : undefined;
  if (pythonMotionStatus) {
    checks.push({ name: "runtime:python-motion", ok: pythonMotionStatus.ok, detail: `VIDEO_SCENE_PROVIDER=python, ${config.pythonBin}: ${pythonMotionStatus.detail}` });
  }
  if (config.ttsProvider === "windows") {
    checks.push({ name: "live:windows-tts-config", ok: windowsTtsReady, detail: `WINDOWS_TTS_VOICE=${config.windowsTtsVoice}` });
  }

  const liveReadyImages = majorNode >= 24 && activeImagesReady;
  const liveReadyTts = majorNode >= 24 && (config.ttsProvider === "windows" ? windowsTtsReady : nineRouterTtsReady);
  const pythonMotionReady = Boolean(pythonMotionStatus?.ok);
  const liveReadyVideo = (activeRasterImagesReady || pythonMotionReady) && liveReadyTts && ffmpegStatus.ok && ffprobeStatus.ok;

  return {
    nodeVersion: process.versions.node,
    envFileExists,
    imageProvider: config.imageProvider,
    liveReadyCore: majorNode >= 24 && modelReady && searchReady,
    liveReadyGeminiImages: majorNode >= 24 && geminiReady,
    liveReadyImages,
    liveReadyTts,
    liveReadyVideo,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    "=== YouTube Script Harness Doctor ===",
    `Live Core (DeepSeek + Tavily): ${report.liveReadyCore ? "SẴN SÀNG" : "CHƯA SẴN SÀNG"}`,
    `Live Visuals (${report.imageProvider}): ${report.liveReadyImages ? "SẴN SÀNG" : "CHƯA SẴN SÀNG"}`,
    `Live Video (TTS + FFmpeg): ${report.liveReadyVideo ? "SẴN SÀNG" : "CHƯA SẴN SÀNG"}`,
    "",
  ];
  for (const item of report.checks) {
    lines.push(`${item.ok ? "[OK]" : "[!] "} ${item.name} — ${item.detail}`);
  }
  return lines.join("\n");
}
