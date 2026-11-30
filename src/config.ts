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
