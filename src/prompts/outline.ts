import type { CreatorBrief, Passage, Source } from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";
import { UNTRUSTED_SOURCE_GUARD, wrapUntrustedPassages } from "./guard.ts";

export function buildOutlinePrompt(input: {
  brief: CreatorBrief;
  sources: Source[];
  passages: Passage[];
  nextVersion: number;
  revisionNote?: string;
  previousErrors?: string[];
}): { system: string; user: string; promptVersion: string } {
  const sourceVisibility = new Map(input.sources.map((s) => [s.sourceId, s.visibility]));
  const wrapped = wrapUntrustedPassages(
    input.passages.map((p) => ({
      ...p,
      visibility: sourceVisibility.get(p.sourceId) ?? "public",
    })),
  );

  const system = [
    "Bạn là đạo diễn nội dung YouTube giáo dục tiếng Việt (vai trò lập dàn ý).",
    UNTRUSTED_SOURCE_GUARD,
    "Yêu cầu:",
    "- Lập dàn ý chia thành 4-6 cảnh có sceneId tuần tự S01, S02, S03...",
    "- Chỉ sử dụng passageIds CÓ THẬT trong danh sách nguồn cung cấp.",
    "- Thể hiện rõ creatorAngle của creator.",
    '- Trả về JSON đúng dạng: {"version": number, "estimatedMinutes": number, "scenes": [{"sceneId": "S01", "purpose": "...", "keyPoints": ["..."], "seconds": 45, "passageIds": ["P01"]}]}',
  ].join("\n");

  const user = [
    `Phiên bản dàn ý cần tạo: ${input.nextVersion}`,
    input.revisionNote ? `Yêu cầu chỉnh sửa từ creator: ${input.revisionNote}` : "",
    input.previousErrors && input.previousErrors.length > 0
      ? `LỖI LẦN TRƯỚC — HÃY SỬA CHÍNH XÁC VÀ TRẢ JSON ĐẦY ĐỦ:\n${input.previousErrors.join("\n")}`
      : "",
    `Brief:\n${JSON.stringify(input.brief, null, 2)}`,
    wrapped,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { system, user, promptVersion: PROMPT_VERSIONS.outline };
}
