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
