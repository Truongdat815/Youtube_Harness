import fs from "node:fs";
import path from "node:path";
import {
  RunSnapshotSchema,
  type CreatorBrief,
  type ModelRole,
  type RunMode,
  type RunSnapshot,
  type RunStatus,
} from "./contracts.ts";
import { WORKFLOW_LIMITS } from "./constants.ts";
import { ensureDir, readJsonFile, writeJsonAtomic } from "./utils/fs.ts";
import { generateRunId } from "./utils/ids.ts";

export class RunStore {
  readonly runsDir: string;

  constructor(runsDir = "runs") {
    this.runsDir = path.resolve(runsDir);
  }

  getSnapshotPath(runId: string): string {
    return path.join(this.runsDir, `${runId}.json`);
  }

  exists(runId: string): boolean {
    return fs.existsSync(this.getSnapshotPath(runId));
  }
