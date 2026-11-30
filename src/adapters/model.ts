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
