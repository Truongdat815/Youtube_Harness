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

  constructor(runsDir: string) {
    this.filePath = path.join(path.resolve(runsDir), "web-conversations.json");
  }

  private readAllRaw(): WebConversation[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed = ConversationsFileSchema.parse(readJsonFile(this.filePath));
      return parsed.conversations;
    } catch {
      return [];
    }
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

  appendMessage(
    conv: WebConversation,
    role: "user" | "assistant" | "system",
    content: string,
    cardType?: "brief_ready" | "run_update" | "error",
  ): WebConversation {
    const now = new Date().toISOString();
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
    const conv = this.get(id);
    if (!conv) throw new Error(`Không tìm thấy cuộc trò chuyện: ${id}`);
    const now = new Date().toISOString();
    conv.updatedAt = now;
    if (conv.pinned) {
      conv.pinnedAt = now;
    }
    return this.save(conv);
  }

  setPinned(id: string, pinned: boolean): WebConversation {
    const conv = this.get(id);
    if (!conv) throw new Error(`Không tìm thấy cuộc trò chuyện: ${id}`);
    const now = new Date().toISOString();
    conv.pinned = pinned;
    conv.pinnedAt = pinned ? now : null;
    conv.updatedAt = now;
    return this.save(conv);
  }

  rename(id: string, title: string): WebConversation {
    const conv = this.get(id);
    if (!conv) throw new Error(`Không tìm thấy cuộc trò chuyện: ${id}`);
    const trimmed = title.trim();
    if (!trimmed) throw new Error("Tên cuộc trò chuyện không được để trống.");
    conv.title = trimmed.slice(0, 120);
    conv.updatedAt = new Date().toISOString();
    return this.save(conv);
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
    conv.draftBrief = { ...conv.draftBrief, ...draftBrief };
    conv.briefReady = ready;
    if (finalBrief) {
      conv.finalBrief = finalBrief;
    }
    if (
      conv.title === "Cuộc trò chuyện mới" &&
      typeof draftBrief.topic === "string" &&
      draftBrief.topic.trim().length > 0
    ) {
      conv.title = draftBrief.topic.trim().slice(0, 80);
    }
    conv.updatedAt = new Date().toISOString();
    return this.save(conv);
  }
}
