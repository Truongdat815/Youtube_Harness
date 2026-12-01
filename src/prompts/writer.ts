import type {
  CreatorBrief,
  DraftBundle,
  DraftScene,
  Outline,
  OutlineScene,
  Passage,
  Source,
  TechnicalError,
} from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";
import { UNTRUSTED_SOURCE_GUARD, wrapUntrustedPassages } from "./guard.ts";

function buildWrappedPassages(sources: Source[], passages: Passage[]): string {
  const sourceVisibility = new Map(sources.map((s) => [s.sourceId, s.visibility]));
  return wrapUntrustedPassages(
    passages.map((p) => ({
      ...p,
      visibility: sourceVisibility.get(p.sourceId) ?? "public",
    })),
  );
}

export function buildSingleSceneWriterPrompt(input: {
  brief: CreatorBrief;
  outlineVersion: number;
  sceneOutline: OutlineScene;
  sceneIndex: number;
  totalScenes: number;
  sources: Source[];
  passages: Passage[];
  completedScenes: DraftScene[];
  revisionNote?: string;
  previousScene?: DraftScene;
  technicalErrors?: TechnicalError[];
}): { system: string; user: string; promptVersion: string } {
  const relevantIds = new Set(input.sceneOutline.passageIds);
  const preferredPassages = input.passages.filter((p) => relevantIds.has(p.passageId));
  const selectedPassages =
    preferredPassages.length > 0 ? preferredPassages : input.passages.slice(0, 6);
  const wrapped = buildWrappedPassages(input.sources, selectedPassages);
  const validIdsList = selectedPassages.map((p) => p.passageId);

  const system = [
    "Bạn là biên kịch YouTube giáo dục tiếng Việt chuyên nghiệp (vai trò Writer — chế độ viết từng cảnh tuần tự).",
    UNTRUSTED_SOURCE_GUARD,
    "Yêu cầu bắt buộc:",
    `- CHỈ viết DUY NHẤT cảnh ${input.sceneOutline.sceneId} (cảnh ${input.sceneIndex + 1}/${input.totalScenes}).`,
    "- Không bịa số liệu hay sự kiện ngoài nguồn; giữ đúng góc nhìn creator trong Brief.",
    "- visualCue viết ngắn gọn, rõ bố cục hình ảnh để sinh storyboard 16:9.",
    `- passageIds chỉ được chọn từ các ID có thật sau: ${JSON.stringify(validIdsList)} (có thể để mảng rỗng [] nếu cảnh thuần dẫn chuyện/góc nhìn cá nhân).`,
    '- Trả về JSON đúng dạng: {"sceneId": "S01", "narration": "...", "visualCue": "...", "seconds": 45, "passageIds": ["P01"]}',
  ].join("\n");

  const parts = [
    `Chủ đề: ${input.brief.topic}\nKhán giả: ${input.brief.audience}\nGóc nhìn creator: ${input.brief.creatorAngle ?? ""}`,
    `Dàn ý của cảnh cần viết (${input.sceneOutline.sceneId}):\n${JSON.stringify(input.sceneOutline, null, 2)}`,
    wrapped,
  ];

  if (input.completedScenes.length > 0) {
    const recap = input.completedScenes
      .slice(-2)
      .map((s) => `${s.sceneId}: ${s.narration.slice(0, 180)}`)
      .join("\n");
    parts.push(`Tóm tắt cảnh liền trước để giữ mạch tự nhiên (KHÔNG lặp lại):\n${recap}`);
  }
  if (input.revisionNote) {
    parts.push(`Phản hồi chỉnh sửa từ creator: ${input.revisionNote}`);
  }
  if (input.previousScene) {
    parts.push(`Bản nháp cũ của cảnh ${input.sceneOutline.sceneId}:\n${JSON.stringify(input.previousScene, null, 2)}`);
  }
  if (input.technicalErrors && input.technicalErrors.length > 0) {
    parts.push(`SỬA LỖI KỸ THUẬT CHO CẢNH NÀY:\n${JSON.stringify(input.technicalErrors, null, 2)}`);
  }

  return { system, user: parts.join("\n\n"), promptVersion: PROMPT_VERSIONS.writer };
}

export function buildDraftMetaWriterPrompt(input: {
  brief: CreatorBrief;
  scenes: DraftScene[];
  revisionNote?: string;
  previousTitle?: string;
  previousDescription?: string;
}): { system: string; user: string; promptVersion: string } {
  const system = [
    "Bạn là biên kịch YouTube giáo dục tiếng Việt (vai trò Writer — chốt tiêu đề và mô tả).",
    "Yêu cầu bắt buộc:",
    "- Tạo title (tiêu đề YouTube hấp dẫn, trung thực, KHÔNG bịa con số thống kê chưa có nguồn).",
    "- Tạo description (mô tả video YouTube 2-4 câu ngắn gọn, KHÔNG tiết lộ tài liệu nội bộ).",
    '- Trả về JSON đúng dạng: {"title": "...", "description": "..."}',
  ].join("\n");

  const sceneRecap = input.scenes
    .map((s) => `${s.sceneId} (${s.seconds}s): ${s.narration.slice(0, 160)}`)
    .join("\n");
  const parts = [
    `Chủ đề: ${input.brief.topic}\nKhán giả: ${input.brief.audience}\nGóc nhìn creator: ${input.brief.creatorAngle ?? ""}`,
    `Tóm tắt các cảnh đã viết xong:\n${sceneRecap}`,
  ];
  if (input.revisionNote) {
    parts.push(`Phản hồi chỉnh sửa từ creator: ${input.revisionNote}`);
  }
  if (input.previousTitle || input.previousDescription) {
    parts.push(
      `Tiêu đề/mô tả trước đó:\nTitle: ${input.previousTitle ?? ""}\nDescription: ${input.previousDescription ?? ""}`,
    );
  }
  return { system, user: parts.join("\n\n"), promptVersion: PROMPT_VERSIONS.writer };
}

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
  }
  if (input.previousDraft) {
    parts.push(`Bản nháp trước:\n${JSON.stringify(input.previousDraft, null, 2)}`);
  }

  return { system, user: parts.join("\n\n"), promptVersion: PROMPT_VERSIONS.writer };
}
