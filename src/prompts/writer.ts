import type {
  CreatorBrief,
  DraftBundle,
  Outline,
  Passage,
  Source,
  TechnicalError,
} from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";
import { UNTRUSTED_SOURCE_GUARD, wrapUntrustedPassages } from "./guard.ts";

export function buildWriterPrompt(input: {
  brief: CreatorBrief;
  outline: Outline;
  sources: Source[];
  passages: Passage[];
  nextVersion: number;
  revisionNote?: string;
  previousDraft?: DraftBundle;
  technicalErrors?: TechnicalError[];
}): { system: string; user: string; promptVersion: string } {
  const sourceVisibility = new Map(input.sources.map((s) => [s.sourceId, s.visibility]));
  const wrapped = wrapUntrustedPassages(
    input.passages.map((p) => ({
      ...p,
      visibility: sourceVisibility.get(p.sourceId) ?? "public",
    })),
  );

  const system = [
    "Bạn là biên kịch YouTube giáo dục tiếng Việt chuyên nghiệp (vai trò Writer).",
    UNTRUSTED_SOURCE_GUARD,
    "Yêu cầu bắt buộc:",
    "- Giữ nguyên đúng danh sách sceneId từ dàn ý đã duyệt (S01, S02, ...).",
    "- Mỗi cảnh gồm: sceneId, narration (lời thoại tiếng Việt tự nhiên), visualCue (mô tả hình ảnh minh họa rõ ràng để tạo ảnh bằng Gemini), seconds, passageIds (chỉ dùng ID có thật trong danh sách nguồn).",
    "- Tạo title (tiêu đề YouTube hấp dẫn nhưng KHÔNG bịa số liệu thiếu nguồn) và description (mô tả video rõ ràng, không tiết lộ tài liệu nội bộ).",
    '- Trả về JSON đúng dạng: {"version": number, "outlineVersion": number, "title": "...", "description": "...", "scenes": [{"sceneId": "S01", "narration": "...", "visualCue": "...", "seconds": 45, "passageIds": ["P01"]}]}',
  ].join("\n");

  const parts = [
    `Phiên bản bản nháp cần tạo: ${input.nextVersion} (dựa trên outlineVersion ${input.outline.version})`,
    `Brief:\n${JSON.stringify(input.brief, null, 2)}`,
    `Dàn ý đã duyệt:\n${JSON.stringify(input.outline, null, 2)}`,
    wrapped,
  ];

  if (input.revisionNote) {
    parts.push(`Phản hồi chỉnh sửa từ creator: ${input.revisionNote}`);
  }
  if (input.technicalErrors && input.technicalErrors.length > 0) {
    parts.push(
      `SỬA LỖI KỸ THUẬT: Lần trước bị lỗi sau, hãy sửa chính xác các vị trí lỗi, trả đủ mọi trường bắt buộc (version, outlineVersion, title, description, scenes không trùng sceneId) và giữ nguyên sceneId từ dàn ý:\n${JSON.stringify(input.technicalErrors, null, 2)}`,
    );
    if (input.previousDraft) {
      parts.push(`Bản nháp trước:\n${JSON.stringify(input.previousDraft, null, 2)}`);
    }
  }

  return { system, user: parts.join("\n\n"), promptVersion: PROMPT_VERSIONS.writer };
}
