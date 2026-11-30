import type { CreatorBrief, DraftBundle, Passage, Source } from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";
import { UNTRUSTED_SOURCE_GUARD, wrapUntrustedPassages } from "./guard.ts";

export function buildVerifierPrompt(input: {
  brief: CreatorBrief;
  draft: DraftBundle;
  sources: Source[];
  passages: Passage[];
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
    "- Nếu là quan điểm hoặc trải nghiệm cá nhân của creator từ brief, gắn kind = 'creator_view' và briefAttribution.",
    "- Các phát biểu sự thật gắn kind = 'fact'.",
    "NHIỆM VỤ 2 - ĐỐI CHIẾU BẰNG CHỨNG:",
    "- Chỉ đánh verdict = 'supports' khi đoạn nguồn hỗ trợ ĐÚNG phạm vi, con số và điều kiện của phát biểu.",
    "- Nếu đoạn nguồn chỉ nói chung chung hoặc thiếu con số -> 'partial' (KHÔNG được gắn supports).",
    "- Nếu đoạn nguồn đưa con số hoặc kết luận trái ngược -> 'conflicts'.",
    "- Nếu đoạn nguồn chỉ cùng chủ đề nhưng không liên quan đến phát biểu -> 'unrelated'.",
    "- Chỉ sử dụng passageId có thật trong <UNTRUSTED_SOURCE_PASSAGES>.",
    'Trả về JSON đúng dạng: {"claims": [{"claimId": "C01", "location": "scenes.S01.narration", "text": "...", "kind": "fact"}], "evidenceLinks": [{"claimId": "C01", "passageId": "P01", "verdict": "supports", "rationale": "..."}]}',
  ].join("\n");

  const user = [
    `Góc nhìn và trải nghiệm creator trong brief:\n${JSON.stringify({ creatorAngle: input.brief.creatorAngle, creatorExperiences: input.brief.creatorExperiences }, null, 2)}`,
    `DraftBundle cần kiểm chứng:\n${JSON.stringify(input.draft, null, 2)}`,
    wrapped,
  ].join("\n\n");

  return { system, user, promptVersion: PROMPT_VERSIONS.verifier };
}
