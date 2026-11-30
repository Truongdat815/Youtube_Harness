import fs from "node:fs";
import path from "node:path";
import { loadConfig, type HarnessConfig } from "./config.ts";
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
  liveReadyCore: boolean;
  liveReadyGeminiImages: boolean;
  checks: DoctorCheckItem[];
}

export function maskSecretStatus(value: string): string {
  if (!value || value.trim().length === 0) return "CHƯA CẤU HÌNH";
  if (value.startsWith("your_") || value.includes("_here")) return "CÒN PLACEHOLDER (chưa điền key thật)";
  return `Đã cấu hình (${value.length} ký tự)`;
}

export function isConfiguredSecret(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && !trimmed.startsWith("your_") && !trimmed.includes("_here");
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
} = {}): DoctorReport {
  const baseDir = options.baseDir ?? process.cwd();
  const envFilePath = options.envFilePath ?? path.resolve(baseDir, ".env");
  const envFileExists = fs.existsSync(envFilePath);
  const config: HarnessConfig = loadConfig({
    mode: "live",
    env: options.env,
    envFilePath,
  });

  const majorNode = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  const modelReady = isConfiguredSecret(config.modelApiKey);
  const searchReady = isConfiguredSecret(config.searchApiKey);
  const geminiReady = isConfiguredSecret(config.geminiApiKey);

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
      name: "live:gemini-image",
      ok: geminiReady,
      detail: `GEMINI_API_KEY=${maskSecretStatus(config.geminiApiKey)}, MODEL=${config.geminiImageModel}`,
    },
    ...checkFixtureIntegrity(baseDir),
  ];

  return {
    nodeVersion: process.versions.node,
    envFileExists,
    liveReadyCore: majorNode >= 24 && modelReady && searchReady,
    liveReadyGeminiImages: majorNode >= 24 && geminiReady,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    "=== YouTube Script Harness Doctor ===",
    `Live Core (DeepSeek + Tavily): ${report.liveReadyCore ? "SẴN SÀNG" : "CHƯA SẴN SÀNG"}`,
    `Live Visuals (Gemini Image):   ${report.liveReadyGeminiImages ? "SẴN SÀNG" : "CHƯA SẴN SÀNG"}`,
    "",
  ];
  for (const item of report.checks) {
    lines.push(`${item.ok ? "[OK]" : "[!] "} ${item.name} — ${item.detail}`);
  }
  return lines.join("\n");
}
