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
