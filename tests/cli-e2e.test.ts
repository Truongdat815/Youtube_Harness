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
  const missingEnv = path.join(runsDir, "nonexistent.env");
  const res = await runCli([
    "start",
    "--brief",
    "fixtures/brief.json",
    "--mode",
    "live",
    "--runs-dir",
    runsDir,
    "--env-file",
    missingEnv,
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

test("CLI full mock E2E demo: start -> approve outline -> show -> revise draft -> approve final -> export", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-e2e-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-e2e-out-"));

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
  assert.equal(startRes.code, 0);
  const runId = JSON.parse(startRes.stdout).runId as string;

  const showOutline = await runCli(["show", runId, "--runs-dir", runsDir]);
  assert.equal(showOutline.code, 0);
  assert.ok(showOutline.stdout.includes("DÀN Ý v1"));

  const approveOutRes = await runCli([
    "approve",
    runId,
    "outline",
    "--version",
    "1",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  assert.equal(approveOutRes.code, 0);
  const afterWriter = JSON.parse(approveOutRes.stdout);
  assert.equal(afterWriter.status, "AWAITING_FINAL_APPROVAL");
  assert.ok(afterWriter.report.warnings.length >= 2);

  // Attempting approve final with incomplete decisions fixture MUST fail
  const badApprove = await runCli([
    "approve",
    runId,
    "final",
    "--draft-version",
    "1",
    "--report-version",
    "1",
    "--decisions",
    "fixtures/decisions-partial.json",
    "--runs-dir",
    runsDir,
  ]);
  assert.equal(badApprove.code, 1);

  // Revise draft to remove unsupported title stat and overlapping paragraph
  const reviseRes = await runCli([
    "revise",
    runId,
    "draft",
    "--note",
    "Bỏ số liệu thiếu nguồn ở tiêu đề và viết lại đoạn trùng kịch bản cũ",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  assert.equal(reviseRes.code, 0);
  const revised = JSON.parse(reviseRes.stdout);
  assert.equal(revised.draft.version, 2);
  assert.equal(revised.report.reportVersion, 2);
  assert.equal(revised.report.warnings.length, 0);

  // Approve final with empty decisions (no open warnings left!)
  const approveFinalRes = await runCli([
    "approve",
    runId,
    "final",
    "--draft-version",
    "2",
    "--report-version",
    "2",
    "--decisions",
    "fixtures/decisions-empty.json",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  assert.equal(approveFinalRes.code, 0);

  const exportRes = await runCli([
    "export",
    runId,
    "--out",
    outDir,
    "--with-images",
    "--runs-dir",
    runsDir,
  ]);
  assert.equal(exportRes.code, 0);
  assert.equal(fs.existsSync(path.join(outDir, "script.md")), true);
  assert.equal(fs.existsSync(path.join(outDir, "evidence.md")), true);
  assert.equal(fs.existsSync(path.join(outDir, "youtube-metadata.md")), true);
  assert.equal(fs.existsSync(path.join(outDir, "run-report.json")), true);
  assert.equal(fs.existsSync(path.join(outDir, "images", "S01.svg")), true);
});

test("CLI recheck updates sources, invalidates old approval, and blocks stale export", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-recheck-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-recheck-out-"));

  const s = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--json"]);
  const runId = JSON.parse(s.stdout).runId as string;
  await runCli(["approve", runId, "outline", "--version", "1", "--runs-dir", runsDir]);
  await runCli([
    "approve",
    runId,
    "final",
    "--draft-version",
    "1",
    "--report-version",
    "1",
    "--decisions",
    "fixtures/decisions-demo.json",
    "--runs-dir",
    runsDir,
  ]);

  const recheckRes = await runCli([
    "recheck",
    runId,
    "--sources",
    "fixtures/sources-conflict.json",
    "--runs-dir",
    runsDir,
    "--json",
  ]);
  assert.equal(recheckRes.code, 0);
  const rechecked = JSON.parse(recheckRes.stdout);
  assert.equal(rechecked.draft.version, 1);
  assert.equal(rechecked.report.reportVersion, 2);

  // Stale export rejected
  const blockedExport = await runCli(["export", runId, "--out", outDir, "--runs-dir", runsDir]);
  assert.equal(blockedExport.code, 1);
});

test("CLI generate-images and eval-verifier run cleanly in mock mode", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-img-runs-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-img-out-"));
  const evalOut = fs.mkdtempSync(path.join(os.tmpdir(), "cli-eval-out-"));

  const s = await runCli(["start", "--brief", "fixtures/brief.json", "--mode", "mock", "--runs-dir", runsDir, "--json"]);
  const runId = JSON.parse(s.stdout).runId as string;
  await runCli(["approve", runId, "outline", "--version", "1", "--runs-dir", runsDir]);

  const imgRes = await runCli(["generate-images", runId, "--out", outDir, "--mode", "mock", "--runs-dir", runsDir]);
  assert.equal(imgRes.code, 0);
  assert.equal(fs.existsSync(path.join(outDir, "images", "S02.svg")), true);

  const evalRes = await runCli(["eval-verifier", "--mode", "mock", "--out", evalOut]);
  assert.equal(evalRes.code, 0);
  assert.equal(fs.existsSync(path.join(evalOut, "verifier-eval-mock.json")), true);
  assert.equal(fs.existsSync(path.join(evalOut, "verifier-eval-mock.md")), true);
});
