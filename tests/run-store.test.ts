import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunStore } from "../src/run-store.ts";

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-store-"));
  return new RunStore(dir);
}

const SAMPLE_BRIEF = {
  topic: "Vì sao bầu trời có màu xanh?",
  audience: "Học sinh",
  targetMinutes: 5,
  creatorAngle: "Giải thích bằng ví dụ trực quan",
  creatorExperiences: [],
  referenceFiles: [],
  previousScripts: [],
  constraints: [],
  researchQuestions: [],
  keywords: [],
};
