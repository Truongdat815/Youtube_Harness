import { z } from "zod";
import { CreatorBriefSchema, type CreatorBrief } from "./contracts.ts";
import type { ModelAdapter } from "./adapters/model.ts";
import type { ChatTurnMessage } from "./prompts/chat.ts";

const ChatBriefResponseSchema = z.object({
  reply: z.string().min(1),
  ready: z.boolean(),
  brief: z.record(z.string(), z.unknown()),
});

export interface ChatBriefSessionState {
  history: ChatTurnMessage[];
  draftBrief: Partial<CreatorBrief>;
  ready: boolean;
  finalBrief?: CreatorBrief;
}

export class DeepSeekBriefChatSession {
  private readonly model: ModelAdapter;
  private readonly state: ChatBriefSessionState;

  constructor(model: ModelAdapter, initialBrief: Partial<CreatorBrief> = {}) {
    this.model = model;
    this.state = {
      history: [],
      draftBrief: { ...initialBrief },
      ready: false,
    };
  }

  getState(): ChatBriefSessionState {
    return {
      history: [...this.state.history],
      draftBrief: { ...this.state.draftBrief },
      ready: this.state.ready,
      finalBrief: this.state.finalBrief,
    };
  }

  async sendUserMessage(content: string): Promise<{
    reply: string;
    ready: boolean;
    draftBrief: Partial<CreatorBrief>;
    finalBrief?: CreatorBrief;
  }> {
    this.state.history.push({ role: "user", content: content.trim() });

    const raw = await this.model.generate("chat_brief", {
      history: this.state.history,
      currentDraftBrief: this.state.draftBrief,
    });
    const parsed = ChatBriefResponseSchema.parse(raw);

    this.state.history.push({ role: "assistant", content: parsed.reply });
    this.state.draftBrief = {
      ...this.state.draftBrief,
      ...(parsed.brief as Partial<CreatorBrief>),
    };

    const briefCheck = CreatorBriefSchema.safeParse(this.state.draftBrief);
    const hasAngle = Boolean(
      briefCheck.success &&
        briefCheck.data.creatorAngle &&
        briefCheck.data.creatorAngle.trim().length >= 5,
    );

    if (parsed.ready && briefCheck.success && hasAngle) {
      this.state.ready = true;
      this.state.finalBrief = briefCheck.data;
    } else {
      this.state.ready = false;
    }

    return {
      reply: parsed.reply,
      ready: this.state.ready,
      draftBrief: { ...this.state.draftBrief },
      finalBrief: this.state.finalBrief,
    };
  }
}
