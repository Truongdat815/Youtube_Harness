#!/usr/bin/env node
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { executeCli } from "./cli/commands.ts";

function isDirectCliInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    const currentFile = fs.realpathSync(fileURLToPath(import.meta.url));
    const entryFile = fs.realpathSync(process.argv[1]);
    return currentFile === entryFile;
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  executeCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
