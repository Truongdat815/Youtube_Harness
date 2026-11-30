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
