import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildBaselineComparison,
  renderBaselineComparisonMarkdown,
  summarizeReviewReport,
} from "../src/benchmark-compare.ts";
import { executeCli } from "../src/cli/commands.ts";
