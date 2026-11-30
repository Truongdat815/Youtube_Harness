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

test("loadConfig merges .env file with process env taking precedence", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-test-"));
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(envFile, "MODEL_API_KEY=from-file\nSEARCH_API_KEY=search-file\nGEMINI_API_KEY=gem-file\n");
  const cfg = loadConfig({
    mode: "live",
    envFilePath: envFile,
    env: { MODEL_API_KEY: "from-env" },
  });
  assert.equal(cfg.modelApiKey, "from-env");
  assert.equal(cfg.searchApiKey, "search-file");
  assert.equal(cfg.geminiApiKey, "gem-file");
});

test("loadConfig accepts DEEPSEEK_API_KEY and TAVILY_API_KEY fallback names", () => {
  const cfg = loadConfig({
    mode: "live",
    envFilePath: path.join(os.tmpdir(), "missing.env"),
    env: { DEEPSEEK_API_KEY: "ds-key", TAVILY_API_KEY: "tv-key" },
  });
  assert.equal(cfg.modelApiKey, "ds-key");
  assert.equal(cfg.searchApiKey, "tv-key");
});

test("loadConfig strips trailing slashes from base URLs", () => {
  const cfg = loadConfig({
    envFilePath: path.join(os.tmpdir(), "missing.env"),
    env: {
      MODEL_BASE_URL: "https://api.deepseek.com/v1///",
      GEMINI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/",
    },
  });
  assert.equal(cfg.modelBaseUrl, "https://api.deepseek.com/v1");
  assert.equal(cfg.geminiBaseUrl, "https://generativelanguage.googleapis.com/v1beta");
});

test("loadConfig falls back to default timeouts when env values are invalid", () => {
  const cfg = loadConfig({
    envFilePath: path.join(os.tmpdir(), "missing.env"),
    env: { MODEL_TIMEOUT_MS: "not-a-number", SEARCH_TIMEOUT_MS: "-10" },
  });
  assert.equal(cfg.modelTimeoutMs, 180_000);
  assert.equal(cfg.searchTimeoutMs, 15_000);
});

test("getMissingLiveEnvVars reports missing MODEL_API_KEY and SEARCH_API_KEY", () => {
  const cfg = loadConfig({ mode: "live", env: {}, envFilePath: path.join(os.tmpdir(), "missing.env") });
  const missing = getMissingLiveEnvVars(cfg);
  assert.deepEqual(missing, ["MODEL_API_KEY", "SEARCH_API_KEY"]);
});

test("getMissingLiveEnvVars checks GEMINI_API_KEY when required", () => {
  const cfg = loadConfig({
    mode: "live",
    env: { MODEL_API_KEY: "ds", SEARCH_API_KEY: "tv" },
    envFilePath: path.join(os.tmpdir(), "missing.env"),
  });
  assert.deepEqual(getMissingLiveEnvVars(cfg, { requireGemini: true }), ["GEMINI_API_KEY"]);
});

test("assertLiveEnvReady allows empty keys in mock mode", () => {
  const cfg = loadConfig({ mode: "mock", env: {}, envFilePath: path.join(os.tmpdir(), "missing.env") });
  assert.doesNotThrow(() => assertLiveEnvReady(cfg, { requireGemini: true }));
});

test("assertLiveEnvReady throws clear Vietnamese message listing missing env vars", () => {
  const cfg = loadConfig({ mode: "live", env: {}, envFilePath: path.join(os.tmpdir(), "missing.env") });
  assert.throws(
    () => assertLiveEnvReady(cfg, { requireSearch: true, requireGemini: true }),
    /MODEL_API_KEY.*SEARCH_API_KEY.*GEMINI_API_KEY/,
  );
});
