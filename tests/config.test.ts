import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertLiveEnvReady,
  getMissingLiveEnvVars,
  loadConfig,
  parseDotEnv,
} from "../src/config.ts";

test("parseDotEnv skips comments and blank lines", () => {
  const parsed = parseDotEnv("# comment\n\nMODEL_API_KEY=abc123\n  # indented\nMODEL_NAME=deepseek-chat\n");
  assert.equal(parsed.MODEL_API_KEY, "abc123");
  assert.equal(parsed.MODEL_NAME, "deepseek-chat");
  assert.equal(Object.keys(parsed).length, 2);
});
