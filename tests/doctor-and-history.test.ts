import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCli } from "../src/cli/commands.ts";
import {
  formatDoctorReport,
  isConfiguredSecret,
  maskSecretStatus,
  runDoctorDiagnostics,
} from "../src/doctor.ts";
import { formatRunListTable, formatRunVersionHistory, listRunSummaries } from "../src/history.ts";
import { RunStore } from "../src/run-store.ts";

async function runCli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await executeCli(argv, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

test("maskSecretStatus masks real secrets and flags placeholders", () => {
  const secret = "sk-super-secret-value-99999";
  const masked = maskSecretStatus(secret);
  assert.equal(masked.includes("super-secret"), false);
  assert.ok(masked.includes("Đã cấu hình"));
  assert.equal(isConfiguredSecret(secret), true);
  assert.equal(isConfiguredSecret("your_deepseek_api_key_here"), false);
  assert.equal(isConfiguredSecret(""), false);
});

test("runDoctorDiagnostics reports liveReadyCore and liveReadyGeminiImages when all keys are set", () => {
  const report = runDoctorDiagnostics({
    envFilePath: path.join(os.tmpdir(), "nonexistent.env"),
    env: {
      MODEL_API_KEY: "sk-real-deepseek-key",
      SEARCH_API_KEY: "tvly-real-search-key",
      GEMINI_API_KEY: "AIza-real-gemini-key",
    },
  });
  assert.equal(report.liveReadyCore, true);
  assert.equal(report.liveReadyGeminiImages, true);
  const formatted = formatDoctorReport(report);
  assert.equal(formatted.includes("sk-real-deepseek-key"), false);
  assert.ok(formatted.includes("SẴN SÀNG"));
});

test("runDoctorDiagnostics marks fixtures OK even when live keys are absent", () => {
  const report = runDoctorDiagnostics({
    envFilePath: path.join(os.tmpdir(), "nonexistent.env"),
    env: {},
  });
  assert.equal(report.liveReadyCore, false);
  const fixtureChecks = report.checks.filter((c) => c.name.startsWith("fixture:"));
  assert.equal(fixtureChecks.length, 3);
  assert.ok(fixtureChecks.every((c) => c.ok));
});

test("runDoctorDiagnostics validates IMAGE_PROVIDER=9router, TTS, and FFmpeg/FFprobe binaries", () => {
  const report = runDoctorDiagnostics({
    envFilePath: path.join(os.tmpdir(), "nonexistent.env"),
    env: {
      IMAGE_PROVIDER: "9router",
      NINEROUTER_URL: "http://127.0.0.1:20128",
      NINEROUTER_API_KEY: "9r-valid-key-123",
      NINEROUTER_IMAGE_MODEL: "gemini-3.1-flash-image",
      NINEROUTER_TTS_MODEL: "edge-tts/vi-VN-HoaiMyNeural",
    },
    checkBinary: (bin) => ({ ok: true, detail: `${bin} version 7.0` }),
  });
  assert.equal(report.imageProvider, "9router");
  assert.equal(report.liveReadyImages, true);
  assert.equal(report.liveReadyGeminiImages, false);
  assert.equal(report.liveReadyTts, true);
  assert.equal(report.liveReadyVideo, true);

  const missingBin = runDoctorDiagnostics({
    envFilePath: path.join(os.tmpdir(), "nonexistent.env"),
    env: {
      IMAGE_PROVIDER: "9router",
      NINEROUTER_API_KEY: "9r-valid-key-123",
    },
    checkBinary: (bin) => ({ ok: false, detail: `missing ${bin}` }),
  });
  assert.equal(missingBin.liveReadyVideo, false);
  const formatted = formatDoctorReport(missingBin);
  assert.equal(formatted.includes("9r-valid-key-123"), false);
  assert.ok(formatted.includes("Live Visuals (9router): SẴN SÀNG"));
});

test("CLI doctor --json returns valid diagnostic report", async () => {
  const res = await runCli(["doctor", "--json"]);
  assert.equal(res.code, 0);
  const parsed = JSON.parse(res.stdout);
  assert.ok(Array.isArray(parsed.checks));
  assert.ok(parsed.nodeVersion);
});

test("formatRunListTable handles empty run directory gracefully", () => {
  const store = new RunStore(fs.mkdtempSync(path.join(os.tmpdir(), "empty-runs-")));
  assert.deepEqual(listRunSummaries(store), []);
  assert.ok(formatRunListTable([]).includes("Chưa có phiên"));
});

test("CLI list and history display created run, versions, and audit events", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "hist-runs-"));
  const startRes = await runCli([
    "start",
    "--brief",
    "fixtures/brief.json",
    "--mode",
    "mock",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  const runId = JSON.parse(startRes.stdout).runId as string;
  await runCli(["approve", runId, "outline", "--version", "1", "--runs-dir", runsDir]);

  const listRes = await runCli(["list", "--runs-dir", runsDir]);
  assert.equal(listRes.code, 0);
  assert.ok(listRes.stdout.includes(runId));
  assert.ok(listRes.stdout.includes("AWAITING_FINAL_APPROVAL"));

  const histRes = await runCli(["history", runId, "--runs-dir", runsDir]);
  assert.equal(histRes.code, 0);
  assert.ok(histRes.stdout.includes("outline v1"));
  assert.ok(histRes.stdout.includes("draft v1"));
  assert.ok(histRes.stdout.includes("report v1"));
  assert.ok(histRes.stdout.includes("verification_completed"));

  const store = new RunStore(runsDir);
  assert.ok(formatRunVersionHistory(store.load(runId)).includes("Ngân sách:"));
});
