import type { CreatorBrief } from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";

export interface ChatTurnMessage {
  role: "user" | "assistant";
  content: string;
}

export function buildChatBriefPrompt(input: {
  history: ChatTurnMessage[];
  currentDraftBrief: Partial<CreatorBrief>;
}): { system: string; user: string; promptVersion: string } {
  const system = [
    "Bạn là trợ lý trò chuyện lấy yêu cầu (DeepSeek Brief Harness) cho creator YouTube giáo dục tiếng Việt.",
    "Mục tiêu: Trò chuyện tự nhiên, hỏi tối đa 1-2 câu ngắn mỗi lượt để thu thập đủ 4 thông tin bắt buộc:",
    "1. topic (chủ đề video)",
    "2. audience (khán giả mục tiêu)",
    "3. targetMinutes (thời lượng dự kiến theo phút, số dương)",
    "4. creatorAngle (góc nhìn/thông điệp riêng của creator) + creatorExperiences (ví dụ/trải nghiệm nếu có).",
    "Luôn cập nhật brief JSON từ hội thoại. Bỏ qua các trường chưa biết (KHÔNG ghi null và KHÔNG chèn chuỗi rỗng trong mảng).",
    'Trả về JSON đúng dạng: {"reply": "câu trả lời tiếng Việt gửi creator", "ready": boolean, "brief": {"topic": "...", "audience": "...", "targetMinutes": 5, "creatorAngle": "...", "creatorExperiences": [], "keywords": [], "researchQuestions": []}}',
  ].join("\n");

  const user = [
    `Trạng thái brief hiện tại:\n${JSON.stringify(input.currentDraftBrief, null, 2)}`,
    `Lịch sử hội thoại:\n${JSON.stringify(input.history, null, 2)}`,
  ].join("\n\n");

  return { system, user, promptVersion: PROMPT_VERSIONS.chat };
}
