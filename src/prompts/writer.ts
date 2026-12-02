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
  const sourceMap = new Map(sources.map((s) => [s.sourceId, s]));
  return wrapUntrustedPassages(
    passages.map((p) => {
      const src = sourceMap.get(p.sourceId);
      return {
        ...p,
        visibility: src?.visibility ?? "public",
        title: src?.title,
        authorOrOrg: src?.authorOrOrg,
      };
    }),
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
  const selectedPassages = (
    preferredPassages.length > 0 ? preferredPassages : input.passages
  )
    .slice(0, 6)
    .map((p) => ({
      ...p,
      text: p.text.length > 420 ? `${p.text.slice(0, 420)}...` : p.text,
    }));
  const wrapped = buildWrappedPassages(input.sources, selectedPassages);
  const validIdsList = selectedPassages.map((p) => p.passageId);

  const system = [
    "Biên kịch YouTube giáo dục tiếng Việt (viết từng cảnh tuần tự, siêu gọn).",
    UNTRUSTED_SOURCE_GUARD,
    `- CHỈ viết DUY NHẤT cảnh ${input.sceneOutline.sceneId} (${input.sceneIndex + 1}/${input.totalScenes}).`,
    "- narration: 70-120 từ tiếng Việt nói tự nhiên, KHÔNG bịa số liệu ngoài nguồn, giữ đúng creatorAngle.",
    "- Với tin công nghệ: release nêu thay đổi đáng chú ý (nêu rõ prerelease nếu là bản thử); repo nêu dùng để làm gì theo README; tutorial nêu người xem sẽ dựng được gì.",
    "- visualCue: 1 câu ngắn rõ bố cục hình ảnh 16:9.",
    `- passageIds chỉ chọn trong ${JSON.stringify(validIdsList)} (hoặc []).`,
    '- Chỉ trả JSON: {"sceneId":"S01","narration":"...","visualCue":"...","seconds":45,"passageIds":["P01"]}',
  ].join("\n");

  const parts = [
    `Chủ đề: ${input.brief.topic} | Khán giả: ${input.brief.audience} | Góc nhìn: ${input.brief.creatorAngle ?? ""}`,
    `Cảnh ${input.sceneOutline.sceneId}: ${JSON.stringify(input.sceneOutline)}`,
    wrapped,
  ];

  if (input.completedScenes.length > 0) {
    const prev = input.completedScenes[input.completedScenes.length - 1];
    parts.push(`Cảnh liền trước (${prev.sceneId}): ${prev.narration.slice(0, 120)}...`);
  }
  if (input.revisionNote) {
    parts.push(`Góp ý sửa: ${input.revisionNote}`);
  }
  if (input.previousScene) {
    parts.push(`Bản cũ ${input.sceneOutline.sceneId}: ${input.previousScene.narration.slice(0, 260)}`);
  }
  if (input.technicalErrors && input.technicalErrors.length > 0) {
    parts.push(`Sửa lỗi kỹ thuật: ${JSON.stringify(input.technicalErrors)}`);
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
    "Biên kịch YouTube tiếng Việt (chốt tiêu đề và mô tả siêu gọn).",
    "- title: 1 câu hấp dẫn, trung thực, KHÔNG bịa con số thống kê.",
    "- description: 2-3 câu ngắn, KHÔNG nhắc tài liệu nội bộ.",
    '- Chỉ trả JSON: {"title":"...","description":"..."}',
  ].join("\n");

  const sceneRecap = input.scenes
    .map((s) => `${s.sceneId}: ${s.narration.slice(0, 90)}`)
    .join("\n");
  const parts = [
    `Chủ đề: ${input.brief.topic} | Góc nhìn: ${input.brief.creatorAngle ?? ""}`,
    `Tóm tắt cảnh:\n${sceneRecap}`,
  ];
  if (input.revisionNote) {
    parts.push(`Góp ý sửa: ${input.revisionNote}`);
  }
  if (input.previousTitle) {
    parts.push(`Tiêu đề trước: ${input.previousTitle}`);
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
  const wrapped = buildWrappedPassages(input.sources, input.passages);

  const system = [
    "Bạn là biên kịch YouTube giáo dục tiếng Việt chuyên nghiệp (vai trò Writer).",
    UNTRUSTED_SOURCE_GUARD,
    "Yêu cầu bắt buộc:",
    "- Giữ nguyên đúng danh sách sceneId từ dàn ý đã duyệt (S01, S02, ...).",
    "- Mỗi cảnh gồm: sceneId, narration (lời thoại tiếng Việt tự nhiên), visualCue (mô tả hình ảnh minh họa rõ ràng để tạo ảnh bằng Gemini), seconds, passageIds (chỉ dùng ID có thật trong danh sách nguồn).",
    "- Nếu viết bản tin công nghệ: bản phát hành giải thích thay đổi đáng chú ý (nêu rõ prerelease nếu có); repo nổi bật giải thích dùng để làm gì và giữ đúng kỳ Trending; tutorial nêu người xem sẽ dựng được gì.",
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
