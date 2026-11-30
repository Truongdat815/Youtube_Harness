import type { HarnessConfig } from "../config.ts";
import type {
  BriefCheckResult,
  CreatorBrief,
  DraftBundle,
  ModelRole,
  Outline,
  Passage,
  Source,
  TechnicalError,
  VerifierModelOutput,
} from "../contracts.ts";
import { BRIEF_ANGLE_QUESTIONS } from "../constants.ts";
import { buildBriefQuestionPrompt } from "../prompts/brief.ts";
import { buildChatBriefPrompt, type ChatTurnMessage } from "../prompts/chat.ts";
import { extractJsonFromModelText } from "../prompts/guard.ts";
import { buildOutlinePrompt } from "../prompts/outline.ts";
import { buildVerifierPrompt } from "../prompts/verifier.ts";
import { buildWriterPrompt } from "../prompts/writer.ts";

export interface ModelAdapter {
  readonly providerName: string;
  readonly modelName: string;
  generate(role: ModelRole, input: Record<string, unknown>): Promise<unknown>;
}

export interface MockModelOptions {
  /** Inject broken passageId on first N writer calls to test technical auto-repair */
  badWriterCalls?: number;
  /** Inject schema-invalid JSON on every writer call to test NEEDS_REPAIR */
  alwaysInvalidWriterSchema?: boolean;
  /** Inject unverified stat in title on first draft for 3-5 min demo */
  includeUnsupportedTitleStat?: boolean;
  /** Include overlapping paragraph matching old-light-scattering.md for similarity test */
  includeDuplicateParagraph?: boolean;
  /** Custom override handler per role */
  customHandler?: (role: ModelRole, input: Record<string, unknown>, callIndex: number) => unknown;
}

const DEMO_DUPLICATE_PARAGRAPH =
  "Khi ánh sáng mặt trời đi vào bầu khí quyển Trái Đất, nó chạm vào hàng tỷ phân tử khí nitơ và oxy siêu nhỏ khiến ánh sáng xanh bị tán xạ mạnh ra khắp mọi hướng xung quanh chúng ta.";

export class MockModelAdapter implements ModelAdapter {
  readonly providerName = "mock-deepseek";
  readonly modelName = "mock-deepseek-chat";
  private readonly options: MockModelOptions;
  private readonly roleCallCounts = new Map<ModelRole, number>();

  constructor(options: MockModelOptions = {}) {
    this.options = options;
  }

  getCallCount(role?: ModelRole): number {
    if (role) return this.roleCallCounts.get(role) ?? 0;
    let total = 0;
    for (const c of this.roleCallCounts.values()) total += c;
    return total;
  }

  async generate(role: ModelRole, input: Record<string, unknown>): Promise<unknown> {
    const nextCount = (this.roleCallCounts.get(role) ?? 0) + 1;
    this.roleCallCounts.set(role, nextCount);

    if (this.options.customHandler) {
      const overridden = this.options.customHandler(role, input, nextCount);
      if (overridden !== undefined) return overridden;
    }

    switch (role) {
      case "ask_brief":
        return this.mockAskBrief(input.brief as CreatorBrief);
      case "outline":
        return this.mockOutline(input);
      case "writer":
        return this.mockWriter(input, nextCount);
      case "verifier":
        return this.mockVerifier(input);
      case "chat_brief":
        return this.mockChatBrief(input);
      default:
        throw new Error(`Vai trò model chưa hỗ trợ: ${String(role)}`);
    }
  }

  private mockAskBrief(brief: CreatorBrief): BriefCheckResult {
    const missing: string[] = [];
    if (!brief.creatorAngle || brief.creatorAngle.trim().length < 5) {
      missing.push("creatorAngle");
    }
    if (missing.length === 0) {
      return { ready: true, missingFields: [], questions: [] };
    }
    return {
      ready: false,
      missingFields: missing,
      questions: [
        {
          id: "Q1",
          question: BRIEF_ANGLE_QUESTIONS[0],
          rationale: "Xác định thông điệp chính giúp kịch bản có trọng tâm riêng.",
        },
        {
          id: "Q2",
          question: BRIEF_ANGLE_QUESTIONS[1],
          rationale: "Gắn trải nghiệm thật của creator để phân biệt với kiến thức bách khoa chung.",
        },
      ],
    };
  }
