import test from "node:test";
import assert from "node:assert/strict";
import { readJsonFile } from "../src/utils/fs.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  scoreVerifierOutput,
} from "../src/verifier-eval.ts";

const DATASET = VerifierBenchmarkDatasetSchema.parse(
  readJsonFile("fixtures/verifier-benchmark/dataset.json"),
);
