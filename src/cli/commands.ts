import readline from "node:readline/promises";
import path from "node:path";
import { assertLiveEnvReady, loadConfig } from "../config.ts";
import {
  CreatorBriefSchema,
  DecisionsFileSchema,
  type ReviewDecision,
  type RunMode,
} from "../contracts.ts";
import { createImageAdapter } from "../adapters/gemini-image.ts";
import { createModelAdapter } from "../adapters/model.ts";
import { createSearchAdapter } from "../adapters/search.ts";
import { DeepSeekBriefChatSession } from "../chat-brief.ts";
import { loadSourcesInputFile } from "../ingestion.ts";
import { RunStore } from "../run-store.ts";
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from "../utils/fs.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  runVerifierBenchmark,
} from "../verifier-eval.ts";
import { ScriptHarnessWorkflow } from "../workflow.ts";
import {
  getBooleanFlag,
  getNumberFlag,
  getStringFlag,
  parseCliArgs,
} from "./args.ts";
import { formatRunShowDetails, formatRunStatusSummary } from "./formatter.ts";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (t) => process.stdout.write(`${t}\n`),
  stderr: (t) => process.stderr.write(`${t}\n`),
};

function resolveMode(raw?: string): RunMode {
  if (!raw || raw === "mock") return "mock";
  if (raw === "live") return "live";
  throw new Error(`Chế độ --mode không hợp lệ: "${raw}". Chỉ chấp nhận "mock" hoặc "live".`);
}

function buildWorkflow(
  mode: RunMode,
  runsDir?: string,
  options: { requireSearch?: boolean; requireGemini?: boolean } = {},
) {
  const config = loadConfig({ mode, runsDir });
  assertLiveEnvReady(config, options);
  const store = new RunStore(config.runsDir);
  const model = createModelAdapter(config);
  const search = createSearchAdapter(config);
  const imageAdapter = createImageAdapter(config);
  return {
    config,
    store,
    model,
    workflow: new ScriptHarnessWorkflow({
      store,
      model,
      search,
      imageAdapter,
      baseDir: process.cwd(),
    }),
  };
}

export function getHelpText(): string {
  return [
    "YouTube Script Harness CLI (DeepSeek Harness + Tavily Search + Gemini Image)",
    "",
    "Các lệnh hỗ trợ:",
    "  start --brief <file.json> [--mode mock|live] [--runs-dir runs]",
    "  show <run-id> [--runs-dir runs]",
    '  answer <run-id> --angle "<góc nhìn creator>" [--runs-dir runs]',
    "  approve <run-id> outline --version <n> [--by creator]",
    '  revise <run-id> outline|draft --note "<ghi chú sửa>"',
    "  resume <run-id>",
    "  recheck <run-id> --sources <sources.json>",
    "  approve <run-id> final --draft-version <d> --report-version <r> [--decisions <decisions.json>]",
    "  export <run-id> --out <output-dir> [--with-images]",
    "  generate-images <run-id> --out <output-dir> [--mode mock|live]",
    "  chat [--mode mock|live] [--out brief.json] [--auto-start]",
    "  eval-verifier [--dataset fixtures/verifier-benchmark/dataset.json] [--mode mock|live] [--out output/verifier-eval]",
  ].join("\n");
}
