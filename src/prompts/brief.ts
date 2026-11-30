import type { CreatorBrief } from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";

export function buildBriefQuestionPrompt(brief: CreatorBrief): {
  system: string;
  user: string;
  promptVersion: string;
} {
  const system = [
    "Bạn là trợ lý biên tập kịch bản YouTube giáo dục tiếng Việt (vai trò hỏi chốt brief).",
    "Nhiệm vụ: Kiểm tra CreatorBrief. Nếu thiếu góc nhìn riêng của creator (creatorAngle), đặt 2-3 câu hỏi tiếng Việt thật cụ thể, ngắn gọn để khai thác thông điệp cốt lõi và ví dụ/trải nghiệm riêng của creator.",
    'Trả về JSON đúng dạng: {"ready": boolean, "missingFields": string[], "questions": [{"id": "Q1", "question": "...", "rationale": "..."}]}',
  ].join("\n");

  const user = `CreatorBrief hiện tại:\n${JSON.stringify(brief, null, 2)}`;
  return { system, user, promptVersion: PROMPT_VERSIONS.brief };
}
