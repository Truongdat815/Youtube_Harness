import { z } from "zod";
import { CreatorBriefSchema, type CreatorBrief } from "./contracts.ts";
import type { ModelAdapter } from "./adapters/model.ts";
import type { ChatTurnMessage } from "./prompts/chat.ts";

const ChatBriefResponseSchema = z.object({
  reply: z.string().trim().min(1),
  ready: z.boolean(),
  brief: z.record(z.string(), z.unknown()),
});

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  return cleaned;
}

/**
 * Safely extract only chat-editable brief fields from LLM output:
 * - Never allows LLM to inject local file paths (referenceFiles, previousScripts)
 * - Never overwrites previously collected fields with null / empty strings
 * - Coerces numeric strings for targetMinutes
 */
export function sanitizeChatBriefPatch(rawBrief: Record<string, unknown>): Partial<CreatorBrief> {
  const patch: Partial<CreatorBrief> = {};

  if (typeof rawBrief.topic === "string" && rawBrief.topic.trim().length > 0) {
    patch.topic = rawBrief.topic.trim();
  }
  if (typeof rawBrief.audience === "string" && rawBrief.audience.trim().length > 0) {
    patch.audience = rawBrief.audience.trim();
  }
  if (typeof rawBrief.targetMinutes === "number" && Number.isFinite(rawBrief.targetMinutes) && rawBrief.targetMinutes > 0) {
    patch.targetMinutes = rawBrief.targetMinutes;
  } else if (typeof rawBrief.targetMinutes === "string" && rawBrief.targetMinutes.trim().length > 0) {
    const parsedNum = Number(rawBrief.targetMinutes.trim());
    if (Number.isFinite(parsedNum) && parsedNum > 0) {
      patch.targetMinutes = parsedNum;
    }
  }
  if (typeof rawBrief.creatorAngle === "string" && rawBrief.creatorAngle.trim().length > 0) {
    patch.creatorAngle = rawBrief.creatorAngle.trim();
  }

  const experiences = sanitizeStringArray(rawBrief.creatorExperiences);
  if (experiences !== undefined) patch.creatorExperiences = experiences;

  const constraints = sanitizeStringArray(rawBrief.constraints);
  if (constraints !== undefined) patch.constraints = constraints;

  const researchQuestions = sanitizeStringArray(rawBrief.researchQuestions);
  if (researchQuestions !== undefined) patch.researchQuestions = researchQuestions;

  const keywords = sanitizeStringArray(rawBrief.keywords);
  if (keywords !== undefined) patch.keywords = keywords;

  return patch;
}

export interface ChatBriefSessionState {
  history: ChatTurnMessage[];
  draftBrief: Partial<CreatorBrief>;
  ready: boolean;
  finalBrief?: CreatorBrief;
}

const MAX_HISTORY_MESSAGES = 24;

export class DeepSeekBriefChatSession {
  private readonly model: ModelAdapter;
  private readonly state: ChatBriefSessionState;
  private inFlight = false;

  constructor(model: ModelAdapter, initialBrief: Partial<CreatorBrief> = {}) {
    this.model = model;
    this.state = {
      history: [],
      draftBrief: structuredClone(initialBrief),
      ready: false,
    };
  }

  getState(): ChatBriefSessionState {
    return structuredClone(this.state);
  }

  async sendUserMessage(content: string): Promise<{
    reply: string;
    ready: boolean;
    draftBrief: Partial<CreatorBrief>;
    finalBrief?: CreatorBrief;
  }> {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error("Nội dung tin nhắn không được để trống.");
    }
    if (this.inFlight) {
      throw new Error("Phiên trò chuyện đang xử lý tin nhắn trước đó, vui lòng chờ hoàn tất.");
    }

    this.inFlight = true;
    try {
      const userMsg: ChatTurnMessage = { role: "user", content: trimmed };
      const pendingHistory = [...this.state.history, userMsg].slice(-MAX_HISTORY_MESSAGES);

      const raw = await this.model.generate("chat_brief", {
        history: pendingHistory,
        currentDraftBrief: this.state.draftBrief,
      });
      const parsed = ChatBriefResponseSchema.parse(raw);

      const patch = sanitizeChatBriefPatch(parsed.brief);
      const mergedBrief: Partial<CreatorBrief> = {
        ...this.state.draftBrief,
        ...patch,
      };

      const briefCheck = CreatorBriefSchema.safeParse(mergedBrief);
      const hasAngle = Boolean(
        briefCheck.success &&
          briefCheck.data.creatorAngle &&
          briefCheck.data.creatorAngle.trim().length >= 5,
      );

      let finalReply = parsed.reply;
      if (parsed.ready && briefCheck.success && hasAngle) {
        this.state.ready = true;
        this.state.finalBrief = briefCheck.data;
      } else {
        this.state.ready = false;
        this.state.finalBrief = undefined;
        if (parsed.ready && (!briefCheck.success || !hasAngle)) {
          finalReply = `${parsed.reply}\n\n(Lưu ý: Brief vẫn còn thiếu thông tin bắt buộc hoặc góc nhìn creator chưa đủ 5 ký tự — hãy bổ sung thêm nhé.)`;
        }
      }

      // Commit history & draftBrief ONLY after model call & validation succeed
      const assistantMsg: ChatTurnMessage = { role: "assistant", content: finalReply };
      this.state.history = [...pendingHistory, assistantMsg].slice(-MAX_HISTORY_MESSAGES);
      this.state.draftBrief = mergedBrief;

      return {
        reply: finalReply,
        ready: this.state.ready,
        draftBrief: structuredClone(this.state.draftBrief),
        finalBrief: this.state.finalBrief ? structuredClone(this.state.finalBrief) : undefined,
      };
    } finally {
      this.inFlight = false;
    }
  }
}
