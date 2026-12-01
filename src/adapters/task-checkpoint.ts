import fs from "node:fs";
import path from "node:path";
import type { DraftScene, VerifierModelOutput } from "../contracts.ts";
import { assertSafeRunId } from "../run-store.ts";
import { assertPathWithinBaseDir, ensureDir, writeJsonAtomic } from "../utils/fs.ts";

export interface WriterCheckpointState {
  signature: string;
  scenes: Record<string, DraftScene>;
  meta?: {
    title: string;
    description: string;
  };
  updatedAt: string;
}

export interface VerifierCheckpointState {
  signature: string;
  scopes: Record<string, VerifierModelOutput>;
  updatedAt: string;
}

export interface RunTaskCheckpoint {
  runId: string;
  writer?: WriterCheckpointState;
  verifier?: VerifierCheckpointState;
  updatedAt: string;
}

export class TaskCheckpointStore {
  private readonly checkpointsDir: string;

  constructor(runsDir: string) {
    this.checkpointsDir = path.resolve(runsDir, "_checkpoints");
  }

  private filePath(runId: string): string {
    const safeId = assertSafeRunId(runId);
    ensureDir(this.checkpointsDir);
    return assertPathWithinBaseDir(`${safeId}.json`, this.checkpointsDir);
  }

  load(runId: string): RunTaskCheckpoint {
    const fp = this.filePath(runId);
    if (!fs.existsSync(fp)) {
      return {
        runId,
        updatedAt: new Date().toISOString(),
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as Partial<RunTaskCheckpoint>;
      return {
        runId,
        writer: parsed.writer,
        verifier: parsed.verifier,
        updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      };
    } catch {
      return {
        runId,
        updatedAt: new Date().toISOString(),
      };
    }
  }

  saveWriterScene(runId: string, signature: string, scene: DraftScene): RunTaskCheckpoint {
    const current = this.load(runId);
    const now = new Date().toISOString();
    const writer: WriterCheckpointState =
      current.writer && current.writer.signature === signature
        ? current.writer
        : { signature, scenes: {}, updatedAt: now };
    writer.scenes[scene.sceneId] = scene;
    writer.updatedAt = now;
    current.writer = writer;
    current.updatedAt = now;
    writeJsonAtomic(this.filePath(runId), current);
    return current;
  }

  saveWriterMeta(
    runId: string,
    signature: string,
    meta: { title: string; description: string },
  ): RunTaskCheckpoint {
    const current = this.load(runId);
    const now = new Date().toISOString();
    const writer: WriterCheckpointState =
      current.writer && current.writer.signature === signature
        ? current.writer
        : { signature, scenes: {}, updatedAt: now };
    writer.meta = meta;
    writer.updatedAt = now;
    current.writer = writer;
    current.updatedAt = now;
    writeJsonAtomic(this.filePath(runId), current);
    return current;
  }

  clearWriter(runId: string): void {
    const fp = this.filePath(runId);
    if (!fs.existsSync(fp)) return;
    const current = this.load(runId);
    current.writer = undefined;
    current.updatedAt = new Date().toISOString();
    writeJsonAtomic(fp, current);
  }

  saveVerifierScope(
    runId: string,
    signature: string,
    scopeKey: string,
    chunk: VerifierModelOutput,
  ): RunTaskCheckpoint {
    const current = this.load(runId);
    const now = new Date().toISOString();
    const verifier: VerifierCheckpointState =
      current.verifier && current.verifier.signature === signature
        ? current.verifier
        : { signature, scopes: {}, updatedAt: now };
    verifier.scopes[scopeKey] = chunk;
    verifier.updatedAt = now;
    current.verifier = verifier;
    current.updatedAt = now;
    writeJsonAtomic(this.filePath(runId), current);
    return current;
  }

  clearVerifier(runId: string): void {
    const fp = this.filePath(runId);
    if (!fs.existsSync(fp)) return;
    const current = this.load(runId);
    current.verifier = undefined;
    current.updatedAt = new Date().toISOString();
    writeJsonAtomic(fp, current);
  }
}
