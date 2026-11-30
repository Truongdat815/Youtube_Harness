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
