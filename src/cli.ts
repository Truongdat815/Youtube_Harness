#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { executeCli } from "./cli/commands.ts";

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  executeCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
