import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCliArgs } from "../src/cli/args.ts";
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

test("parseCliArgs parses commands, positionals, value flags, and booleans", () => {
  const parsed = parseCliArgs([
    "approve",
    "run-123",
    "final",
    "--draft-version",
    "2",
    "--report-version=3",
    "--json",
  ]);
  assert.equal(parsed.command, "approve");
  assert.deepEqual(parsed.positionals, ["run-123", "final"]);
  assert.equal(parsed.flags["draft-version"], "2");
  assert.equal(parsed.flags["report-version"], "3");
  assert.equal(parsed.flags.json, true);
});

test("CLI --help displays all supported commands and exits 0", async () => {
  const res = await runCli(["--help"]);
  assert.equal(res.code, 0);
  assert.ok(res.stdout.includes("generate-images"));
  assert.ok(res.stdout.includes("eval-verifier"));
});

test("CLI returns exit code 1 on unknown command", async () => {
  const res = await runCli(["non-existent-cmd"]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("Lệnh không tồn tại"));
});

test("CLI start --mode live fails early naming missing MODEL_API_KEY and SEARCH_API_KEY", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-live-check-"));
  const res = await runCli([
    "start",
    "--brief",
    "fixtures/brief.json",
    "--mode",
    "live",
    "--runs-dir",
    runsDir,
  ]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes("MODEL_API_KEY"));
  assert.ok(res.stderr.includes("SEARCH_API_KEY"));
});

test("CLI start with missing angle pauses at AWAITING_BRIEF_ANGLE and resumes via answer", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-angle-"));
  const r1 = await runCli([
    "start",
    "--brief",
    "fixtures/brief-missing-angle.json",
    "--mode",
    "mock",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  assert.equal(r1.code, 0);
  const snap1 = JSON.parse(r1.stdout);
  assert.equal(snap1.status, "AWAITING_BRIEF_ANGLE");

  const r2 = await runCli([
    "answer",
    snap1.runId,
    "--angle",
    "Giải thích trực quan bằng trải nghiệm ngắm trời sau cơn mưa",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  assert.equal(r2.code, 0);
  const snap2 = JSON.parse(r2.stdout);
  assert.equal(snap2.status, "AWAITING_OUTLINE_APPROVAL");
});
