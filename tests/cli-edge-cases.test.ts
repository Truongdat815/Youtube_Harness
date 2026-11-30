import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCli } from "../src/cli/commands.ts";

async function runCli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await executeCli(argv, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

test("CLI start rejects missing --brief parameter", async () => {
  const res = await runCli(["start", "--mode", "mock"]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("--brief"));
});

test("CLI start rejects invalid --mode value", async () => {
  const res = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "invalid"]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("--mode không hợp lệ"));
});

test("CLI show and resume reject missing run-id", async () => {
  assert.equal((await runCli(["show"])).code, 1);
  assert.equal((await runCli(["resume"])).code, 1);
  assert.equal((await runCli(["history"])).code, 1);
});

test("CLI answer rejects missing --angle flag", async () => {
  const res = await runCli(["answer", "run-123"]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("--angle"));
});

test("CLI approve rejects missing --version or --draft-version/--report-version", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-app-err-"));
  const s = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--json"]);
  const runId = JSON.parse(s.stdout).runId as string;

  const r1 = await runCli(["approve", runId, "outline", "--runs-dir", runsDir]);
  assert.equal(r1.code, 1);
  assert.ok(r1.stderr.includes("--version"));

  const r2 = await runCli(["approve", runId, "final", "--runs-dir", runsDir]);
  assert.equal(r2.code, 1);
  assert.ok(r2.stderr.includes("--draft-version"));
});

test("CLI revise rejects missing --note or invalid target", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-rev-err-"));
  const s = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--json"]);
  const runId = JSON.parse(s.stdout).runId as string;

  assert.equal((await runCli(["revise", runId, "draft", "--runs-dir", runsDir])).code, 1);
  assert.equal((await runCli(["revise", runId, "unknown", "--note", "fix", "--runs-dir", runsDir])).code, 1);
});

test("CLI recheck rejects missing --sources flag", async () => {
  const res = await runCli(["recheck", "run-123"]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("--sources"));
});

test("CLI export fails cleanly when run is not yet final approved", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-exp-err-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-exp-out-"));
  const s = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--json"]);
  const runId = JSON.parse(s.stdout).runId as string;
  const res = await runCli(["export", runId, "--out", outDir, "--runs-dir", runsDir]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("chưa có lần duyệt cuối"));
});

test("CLI generate-images --mode live fails cleanly when GEMINI_API_KEY is missing", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-gem-err-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-gem-out-"));
  const missingEnv = path.join(runsDir, "nonexistent.env");
  const s = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--json"]);
  const runId = JSON.parse(s.stdout).runId as string;
  await runCli(["approve", runId, "outline", "--version", "1", "--runs-dir", runsDir]);
  const res = await runCli([
    "generate-images",
    runId,
    "--out",
    outDir,
    "--mode",
    "live",
    "--runs-dir",
    runsDir,
    "--env-file",
    missingEnv,
  ]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("GEMINI_API_KEY"));
});
