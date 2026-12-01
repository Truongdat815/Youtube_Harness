import type {
  CreatorBrief,
  DraftBundle,
  Passage,
  Source,
  TechnicalError,
} from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";
import { UNTRUSTED_SOURCE_GUARD, wrapUntrustedPassages } from "./guard.ts";

export function buildVerifierPrompt(input: {
  brief: CreatorBrief;
  draft: DraftBundle;
  sources: Source[];
  passages: Passage[];
  previousErrors?: TechnicalError[];
}): { system: string; user: string; promptVersion: string } {
  const sourceVisibility = new Map(input.sources.map((s) => [s.sourceId, s.visibility]));
  const wrapped = wrapUntrustedPassages(
    input.passages.map((p) => ({
      ...p,
      visibility: sourceVisibility.get(p.sourceId) ?? "public",
    })),
  );

  const system = [
    "Bạn là biên tập viên kiểm chứng sự thật nghiêm ngặt cho kịch bản YouTube (vai trò Verifier).",
    UNTRUSTED_SOURCE_GUARD,
    "NHIỆM VỤ 1 - TRÍCH XUẤT PHÁT BIỂU:",
    "- Đọc toàn bộ title, description, và narration của từng cảnh trong DraftBundle.",
    "- Trích nguyên văn câu hoặc cụm câu có thể kiểm chứng (đặc biệt mọi số liệu, cơ chế khoa học, sự kiện, kể cả câu CHỈ xuất hiện ở title hoặc description).",
    "- location phải đúng định dạng: 'title', 'description', hoặc 'scenes.S01.narration'.",
    "- Nếu là quan điểm hoặc trải nghiệm cá nhân của creator từ brief, gắn kind = 'creator_view' và briefAttribution (chuỗi ngắn, bỏ trường này nếu kind = 'fact', KHÔNG đặt null).",
    "- Các phát biểu sự thật gắn kind = 'fact'.",
    "NHIỆM VỤ 2 - ĐỐI CHIẾU BẰNG CHỨNG:",
    "- Chỉ đánh verdict = 'supports' khi đoạn nguồn hỗ trợ ĐÚNG phạm vi, con số và điều kiện của phát biểu.",
    "- Nếu đoạn nguồn chỉ nói chung chung hoặc thiếu con số -> 'partial' (KHÔNG được gắn supports).",
    "- Nếu đoạn nguồn đưa con số hoặc kết luận trái ngược -> 'conflicts'.",
    "- Nếu đoạn nguồn chỉ cùng chủ đề nhưng không chứng minh phát biểu -> 'unrelated' (chỉ cần liệt kê khi đoạn nguồn dễ gây nhầm lẫn; không cần sinh link unrelated cho mọi đoạn không liên quan).",
    "- Chỉ sử dụng passageId có thật trong <UNTRUSTED_SOURCE_PASSAGES>, KHÔNG lặp lại cùng cặp (claimId, passageId). Trả lời ngắn gọn, không dài dòng, rationale tối đa 10 từ (bỏ qua nếu không cần, không đặt null).",
    'Trả về JSON đúng dạng: {"claims": [{"claimId": "C01", "location": "scenes.S01.narration", "text": "...", "kind": "fact"}], "evidenceLinks": [{"claimId": "C01", "passageId": "P01", "verdict": "supports", "rationale": "..."}]}',
  ].join("\n");

  const compactDraft = {
    title: input.draft.title,
    description: input.draft.description,
    scenes: input.draft.scenes.map((s) => ({
      sceneId: s.sceneId,
      narration: s.narration,
    })),
  };

  const parts = [
    `Góc nhìn creator:\n${JSON.stringify({ creatorAngle: input.brief.creatorAngle, creatorExperiences: input.brief.creatorExperiences })}`,
    `Nội dung cần kiểm chứng:\n${JSON.stringify(compactDraft)}`,
    wrapped,
  ];

  if (input.previousErrors && input.previousErrors.length > 0) {
    parts.push(
      `SỬA LỖI LẦN TRƯỚC — BẮT BUỘC TRÍCH NGUYÊN VĂN (COPY CHÍNH XÁC TỪNG TỪ) TỪ BẢN NHÁP, KHÔNG DIỄN GIẢI LẠI, KHÔNG TRÙNG claimId VÀ CHỈ DÙNG passageId CÓ THẬT:\n${JSON.stringify(input.previousErrors, null, 2)}`,
    );
  }

  const user = parts.join("\n\n");

  return { system, user, promptVersion: PROMPT_VERSIONS.verifier };
}
