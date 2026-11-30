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
