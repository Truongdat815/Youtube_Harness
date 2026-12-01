import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CreatorBriefSchema, RunModeSchema, type CreatorBrief, type RunMode } from "../contracts.ts";
import { ensureDir, readJsonFile, writeJsonAtomic } from "../utils/fs.ts";

export const WebChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
  timestamp: z.string().min(1),
  cardType: z.enum(["brief_ready", "run_update", "error"]).optional(),
});
export type WebChatMessage = z.infer<typeof WebChatMessageSchema>;

export const WebConversationSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  mode: RunModeSchema,
  pinned: z.boolean().default(false),
  pinnedAt: z.string().nullable().default(null),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  messages: z.array(WebChatMessageSchema),
  draftBrief: z.record(z.string(), z.unknown()).default({}),
  briefReady: z.boolean().default(false),
  finalBrief: CreatorBriefSchema.optional(),
  runId: z.string().nullable().default(null),
});
export type WebConversation = z.infer<typeof WebConversationSchema>;

const ConversationsFileSchema = z.object({
  conversations: z.array(WebConversationSchema),
});

export class WebConversationStore {
  private readonly filePath: string;
  private readonly legacyFilePath: string;
  private lockChain: Promise<void> = Promise.resolve();

  constructor(runsDir: string) {
    const resolvedRuns = path.resolve(runsDir);
    // Keep conversations inside hidden `.web/` subdir so RunStore.listRunIds() never sees them as RunSnapshots
    this.filePath = path.join(resolvedRuns, ".web", "conversations.json");
    this.legacyFilePath = path.join(resolvedRuns, "web-conversations.json");
    this.migrateLegacyIfNeeded();
  }

  private migrateLegacyIfNeeded(): void {
    if (!fs.existsSync(this.filePath) && fs.existsSync(this.legacyFilePath)) {
      try {
        const parsed = ConversationsFileSchema.parse(readJsonFile(this.legacyFilePath));
        this.writeAllRaw(parsed.conversations);
        fs.rmSync(this.legacyFilePath, { force: true });
      } catch {
        // Leave legacy file intact if unreadable
      }
    }
  }

  async withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.lockChain;
    this.lockChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private readAllRaw(): WebConversation[] {
    if (!fs.existsSync(this.filePath)) return [];
    const parsed = ConversationsFileSchema.parse(readJsonFile(this.filePath));
    return parsed.conversations;
  }

  private writeAllRaw(conversations: WebConversation[]): void {
    ensureDir(path.dirname(this.filePath));
    writeJsonAtomic(this.filePath, { conversations });
  }

  list(): WebConversation[] {
    const items = this.readAllRaw();
    return items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) {
        const pa = a.pinnedAt ?? a.updatedAt;
        const pb = b.pinnedAt ?? b.updatedAt;
        if (pa !== pb) return pb.localeCompare(pa);
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  get(id: string): WebConversation | undefined {
    return this.readAllRaw().find((c) => c.id === id);
  }

  create(options: { title?: string; mode?: RunMode; runId?: string | null } = {}): WebConversation {
    const now = new Date().toISOString();
    const conv: WebConversation = {
      id: `conv-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      title: options.title?.trim() || "Cuộc trò chuyện mới",
      mode: options.mode ?? "mock",
      pinned: false,
      pinnedAt: null,
      createdAt: now,
      updatedAt: now,
      messages: [],
      draftBrief: {},
      briefReady: false,
      runId: options.runId ?? null,
    };
    const all = this.readAllRaw();
    all.unshift(conv);
    this.writeAllRaw(all);
    return conv;
  }

  save(updated: WebConversation): WebConversation {
    const validated = WebConversationSchema.parse(updated);
    const all = this.readAllRaw();
    const idx = all.findIndex((c) => c.id === validated.id);
    if (idx >= 0) {
      all[idx] = validated;
    } else {
      all.unshift(validated);
    }
    this.writeAllRaw(all);
    return validated;
  }

  /**
   * Atomically reload and update an existing conversation without ever resurrecting a deleted one.
   */
  updateIfExists(
    id: string,
    updater: (conv: WebConversation) => void,
  ): WebConversation | null {
    const all = this.readAllRaw();
    const idx = all.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    const conv = all[idx];
    updater(conv);
    const validated = WebConversationSchema.parse(conv);
    all[idx] = validated;
    this.writeAllRaw(all);
    return validated;
  }

  appendMessage(
    conv: WebConversation,
    role: "user" | "assistant" | "system",
    content: string,
    cardType?: "brief_ready" | "run_update" | "error",
  ): WebConversation {
    const now = new Date().toISOString();
    const updated = this.updateIfExists(conv.id, (latest) => {
      latest.messages.push({
        id: `msg-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`,
        role,
        content,
        timestamp: now,
        cardType,
      });
      latest.updatedAt = now;
    });
    if (updated) return updated;
    // Fallback if caller passed a freshly constructed conversation not yet on disk
    conv.messages.push({
      id: `msg-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`,
      role,
      content,
      timestamp: now,
      cardType,
    });
    conv.updatedAt = now;
    return this.save(conv);
  }

  bumpToTop(id: string): WebConversation {
    const now = new Date().toISOString();
    const updated = this.updateIfExists(id, (conv) => {
      conv.updatedAt = now;
      if (conv.pinned) conv.pinnedAt = now;
    });
    if (!updated) throw new Error(`Không tìm thấy cuộc trò chuyện: ${id}`);
    return updated;
  }

  setPinned(id: string, pinned: boolean): WebConversation {
    const now = new Date().toISOString();
    const updated = this.updateIfExists(id, (conv) => {
      conv.pinned = pinned;
      conv.pinnedAt = pinned ? now : null;
      conv.updatedAt = now;
    });
    if (!updated) throw new Error(`Không tìm thấy cuộc trò chuyện: ${id}`);
    return updated;
  }

  rename(id: string, title: string): WebConversation {
    const trimmed = title.trim();
    if (!trimmed) throw new Error("Tên cuộc trò chuyện không được để trống.");
    const updated = this.updateIfExists(id, (conv) => {
      conv.title = trimmed.slice(0, 120);
      conv.updatedAt = new Date().toISOString();
    });
    if (!updated) throw new Error(`Không tìm thấy cuộc trò chuyện: ${id}`);
    return updated;
  }

  delete(id: string): boolean {
    const all = this.readAllRaw();
    const filtered = all.filter((c) => c.id !== id);
    if (filtered.length === all.length) return false;
    this.writeAllRaw(filtered);
    return true;
  }

  updateBriefState(
    conv: WebConversation,
    draftBrief: Partial<CreatorBrief>,
    ready: boolean,
    finalBrief?: CreatorBrief,
  ): WebConversation {
    const apply = (target: WebConversation) => {
      target.draftBrief = { ...target.draftBrief, ...draftBrief };
      target.briefReady = ready;
      target.finalBrief = ready ? finalBrief : undefined;
      if (
        target.title === "Cuộc trò chuyện mới" &&
        typeof draftBrief.topic === "string" &&
        draftBrief.topic.trim().length > 0
      ) {
        target.title = draftBrief.topic.trim().slice(0, 80);
      }
      target.updatedAt = new Date().toISOString();
    };
    const updated = this.updateIfExists(conv.id, apply);
    if (updated) return updated;
    apply(conv);
    return this.save(conv);
  }
}
