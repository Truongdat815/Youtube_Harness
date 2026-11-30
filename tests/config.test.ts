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
