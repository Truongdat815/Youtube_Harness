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
import type { ClubPost } from "./club-news/contracts.ts";
import { WORKFLOW_LIMITS } from "./constants.ts";
import { ensureDir, readJsonFile, writeJsonAtomic } from "./utils/fs.ts";
import { generateRunId } from "./utils/ids.ts";

const SAFE_RUN_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/;

export function assertSafeRunId(runId: string): string {
  if (!SAFE_RUN_ID_REGEX.test(runId) || runId.includes("..")) {
    throw new Error(
      `runId không hợp lệ (chỉ chấp nhận chữ, số, '-' và '_', không cho phép path traversal): ${runId}`,
    );
  }
  return runId;
}

export class RunStore {
  readonly runsDir: string;

  constructor(runsDir = "runs") {
    this.runsDir = path.resolve(runsDir);
  }

  getSnapshotPath(runId: string): string {
    const safeId = assertSafeRunId(runId);
    const resolved = path.resolve(this.runsDir, `${safeId}.json`);
    const rel = path.relative(this.runsDir, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`runId vượt ra ngoài thư mục runsDir: ${runId}`);
    }
    return resolved;
  }

  exists(runId: string): boolean {
    return fs.existsSync(this.getSnapshotPath(runId));
  }

  createRun(options: {
    brief: CreatorBrief;
    mode: RunMode;
    runId?: string;
    maxModelCalls?: number;
    clubPosts?: ClubPost[];
  }): RunSnapshot {
    const now = new Date().toISOString();
    const runId = options.runId ? assertSafeRunId(options.runId) : generateRunId();
    if (this.exists(runId)) {
      throw new Error(`Phiên làm việc với runId "${runId}" đã tồn tại.`);
    }
    const snapshot: RunSnapshot = {
      runId,
      mode: options.mode,
      status: "INITIALIZED",
      createdAt: now,
      updatedAt: now,
      brief: options.brief,
      ...(options.clubPosts && options.clubPosts.length > 0
        ? { clubPosts: options.clubPosts }
        : {}),
      sources: [],
      passages: [],
      searchStatus: "complete",
      searchLogs: [],
      outlineHistory: [],
      draftHistory: [],
      reportHistory: [],
      generatedVisuals: [],
      budget: {
        cycleId: 1,
        maxModelCalls: options.maxModelCalls ?? WORKFLOW_LIMITS.maxModelCallsPerCycle,
        usedModelCalls: 0,
        totalModelCalls: 0,
        writerCalls: 0,
        verifierCalls: 0,
        outlineCalls: 0,
        briefCalls: 0,
      },
      events: [
        {
          timestamp: now,
          type: "run_created",
          status: "INITIALIZED",
          detail: `Khởi tạo phiên ${runId} ở chế độ ${options.mode}`,
        },
      ],
      pendingRepairCount: 0,
    };
    this.save(snapshot);
    return snapshot;
  }

  save(snapshot: RunSnapshot): RunSnapshot {
    snapshot.updatedAt = new Date().toISOString();
    const validated = RunSnapshotSchema.parse(snapshot);
    ensureDir(this.runsDir);
    writeJsonAtomic(this.getSnapshotPath(validated.runId), validated);
    return validated;
  }

  load(runId: string): RunSnapshot {
    const filePath = this.getSnapshotPath(runId);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Không tìm thấy phiên làm việc với runId: ${runId}`);
    }
    const raw = readJsonFile(filePath);
    return RunSnapshotSchema.parse(raw);
  }

  listRunIds(): string[] {
    if (!fs.existsSync(this.runsDir)) return [];
    return fs
      .readdirSync(this.runsDir)
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .map((name) => name.slice(0, -5))
      .filter((id) => id !== "web-conversations" && SAFE_RUN_ID_REGEX.test(id))
      .sort();
  }

  appendEvent(
    snapshot: RunSnapshot,
    type: string,
    detail: string,
    metadata?: Record<string, unknown>,
    statusOverride?: RunStatus,
  ): void {
    snapshot.events.push({
      timestamp: new Date().toISOString(),
      type,
      status: statusOverride ?? snapshot.status,
      detail,
      metadata,
    });
  }

  recordModelCallBeforeSend(snapshot: RunSnapshot, role: ModelRole): boolean {
    if (snapshot.budget.usedModelCalls >= snapshot.budget.maxModelCalls) {
      return false;
    }
    snapshot.budget.usedModelCalls += 1;
    snapshot.budget.totalModelCalls += 1;
    if (role === "writer") snapshot.budget.writerCalls += 1;
    if (role === "verifier") snapshot.budget.verifierCalls += 1;
    if (role === "outline") snapshot.budget.outlineCalls += 1;
    if (role === "ask_brief" || role === "chat_brief") snapshot.budget.briefCalls += 1;
    this.appendEvent(snapshot, "model_call_reserved", `Ghi nhận lượt gọi model cho vai trò ${role}`, {
      role,
      cycleUsed: snapshot.budget.usedModelCalls,
      cycleMax: snapshot.budget.maxModelCalls,
      totalCalls: snapshot.budget.totalModelCalls,
    });
    this.save(snapshot);
    return true;
  }

  startNewBudgetCycle(snapshot: RunSnapshot, reason: string): void {
    snapshot.budget.cycleId += 1;
    snapshot.budget.usedModelCalls = 0;
    this.appendEvent(snapshot, "budget_cycle_reset", reason, {
      cycleId: snapshot.budget.cycleId,
      maxModelCalls: snapshot.budget.maxModelCalls,
    });
    this.save(snapshot);
  }
}
