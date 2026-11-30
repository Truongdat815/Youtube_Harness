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
