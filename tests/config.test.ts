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

test("parseDotEnv strips surrounding quotes", () => {
  const parsed = parseDotEnv('MODEL_API_KEY="sk-quoted"\nSEARCH_API_KEY=\'tvly-single\'');
  assert.equal(parsed.MODEL_API_KEY, "sk-quoted");
  assert.equal(parsed.SEARCH_API_KEY, "tvly-single");
});

test("loadConfig returns DeepSeek, Tavily, and Gemini defaults", () => {
  const cfg = loadConfig({ mode: "mock", env: {}, envFilePath: path.join(os.tmpdir(), "nonexistent.env") });
  assert.equal(cfg.mode, "mock");
  assert.equal(cfg.modelName, "deepseek-chat");
  assert.equal(cfg.modelBaseUrl, "https://api.deepseek.com/v1");
  assert.equal(cfg.searchBaseUrl, "https://api.tavily.com/search");
  assert.equal(cfg.geminiImageModel, "gemini-2.5-flash-image");
});
