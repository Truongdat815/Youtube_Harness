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

  private mockOutline(input: Record<string, unknown>): Outline {
    const brief = input.brief as CreatorBrief;
    const passages = (input.passages as Passage[]) ?? [];
    const nextVersion = Number(input.nextVersion ?? 1);
    const revisionNote = input.revisionNote as string | undefined;
    const p1 = passages[0]?.passageId ? [passages[0].passageId] : [];
    const p12 = passages.slice(0, 2).map((p) => p.passageId);
    const p4 = passages[3]?.passageId ? [passages[3].passageId] : p1;
    const p5 = passages[4]?.passageId ? [passages[4].passageId] : p1;

    return {
      version: nextVersion,
      estimatedMinutes: brief.targetMinutes,
      revisionNote,
      scenes: [
        {
          sceneId: "S01",
          purpose: "Mở đầu bằng câu hỏi gần gũi và góc nhìn của creator",
          keyPoints: [
            `Đặt câu hỏi mở đầu cho chủ đề: ${brief.topic}`,
            `Giới thiệu góc nhìn creator: ${brief.creatorAngle || "Giải thích trực quan không công thức rối"}`,
          ],
          seconds: 40,
          passageIds: p1,
        },
        {
          sceneId: "S02",
          purpose: "Giải thích cơ chế tán xạ Rayleigh bằng ánh sáng và khí quyển",
          keyPoints: [
            "Ánh sáng mặt trời gồm nhiều bước sóng màu khác nhau",
            "Phân tử không khí tán xạ ánh sáng xanh bước sóng ngắn hiệu quả hơn ánh sáng đỏ",
          ],
          seconds: 90,
          passageIds: p12,
        },
        {
          sceneId: "S03",
          purpose: "Giải đáp vì sao bầu trời không có màu tím và đổi màu lúc hoàng hôn",
          keyPoints: [
            "Mắt người nhạy với xanh lam hơn ánh sáng tím",
            "Hoàng hôn có đường đi khí quyển dài hơn nên còn lại màu đỏ cam",
          ],
          seconds: 85,
          passageIds: [...new Set([...p4, ...p5])],
        },
        {
          sceneId: "S04",
          purpose: "Tổng kết và liên hệ thực tế theo trải nghiệm của creator",
          keyPoints: [
            "Tóm tắt 30 giây dễ nhớ cho khán giả",
            "Kêu gọi khán giả quan sát bầu trời lúc trưa và chiều tối",
          ],
          seconds: 45,
          passageIds: p1,
        },
      ],
    };
  }
