import type {
  CreatorBrief,
  DraftBundle,
  DraftScene,
  Passage,
  Source,
  TechnicalError,
} from "../contracts.ts";
import { PROMPT_VERSIONS } from "../constants.ts";
import { UNTRUSTED_SOURCE_GUARD, wrapUntrustedPassages } from "./guard.ts";

function selectTopPassagesForText(
  text: string,
  passages: Passage[],
  citedIds: string[] = [],
  maxCount = 4,
): Passage[] {
  if (passages.length <= maxCount) return passages;
  const citedSet = new Set(citedIds);
  const words = new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3),
  );
  const scored = passages.map((p, idx) => {
    let score = citedSet.has(p.passageId) ? 100 : 0;
    const pLower = p.text.toLowerCase();
    for (const w of words) {
      if (pLower.includes(w)) score += 1;
    }
    return { p, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, maxCount).map((x) => x.p);
}

export function buildSingleScopeVerifierPrompt(input: {
  brief: CreatorBrief;
  scope: "meta" | "scene";
  title?: string;
  description?: string;
  scene?: DraftScene;
  sources: Source[];
  passages: Passage[];
  previousErrors?: TechnicalError[];
}): { system: string; user: string; promptVersion: string } {
  const sourceMap = new Map(input.sources.map((s) => [s.sourceId, s]));
  const focusText =
    input.scope === "meta"
      ? `${input.title ?? ""} ${input.description ?? ""}`
      : (input.scene?.narration ?? "");
  const maxCount = input.scope === "meta" ? 10 : 6;
  const chosenPassages = selectTopPassagesForText(
    focusText,
    input.passages,
    input.scope === "scene" ? input.scene?.passageIds : [],
    maxCount,
  ).map((p) => ({
    ...p,
    text: p.text.length > 460 ? `${p.text.slice(0, 460)}...` : p.text,
  }));
  const wrapped = wrapUntrustedPassages(
    chosenPassages.map((p) => {
      const src = sourceMap.get(p.sourceId);
      return {
        ...p,
        visibility: src?.visibility ?? "public",
        title: src?.title,
        authorOrOrg: src?.authorOrOrg,
      };
    }),
  );

  const locationRule =
    input.scope === "meta"
      ? "- CHỈ kiểm chứng title và description; location chỉ dùng 'title' hoặc 'description'."
      : `- CHỈ kiểm chứng cảnh ${input.scene?.sceneId ?? "S01"}; location BẮT BUỘC là 'scenes.${input.scene?.sceneId ?? "S01"}.narration'.`;

  const system = [
    "Verifier kiểm chứng sự thật siêu gọn cho từng phần kịch bản YouTube.",
    UNTRUSTED_SOURCE_GUARD,
    locationRule,
    "- Trích tối đa 1-3 phát biểu sự thật/số liệu quan trọng nhất — COPY NGUYÊN VĂN chính xác từng chữ từ văn bản trên.",
    "- Quan điểm cá nhân creator -> kind='creator_view' kèm briefAttribution (ngắn; bỏ nếu kind='fact', không đặt null).",
    "- verdict: 'supports' (khớp đúng số liệu/cơ chế), 'partial' (chung chung), 'conflicts' (trái ngược), 'unrelated' (bỏ qua nếu không cần).",
    "- Chỉ dùng passageId có thật trong nguồn; rationale ≤ 8 từ. Không có phát biểu -> {\"claims\":[],\"evidenceLinks\":[]}.",
    '- Chỉ trả JSON: {"claims":[{"claimId":"C01","location":"...","text":"...","kind":"fact"}],"evidenceLinks":[{"claimId":"C01","passageId":"P01","verdict":"supports","rationale":"..."}]}',
  ].join("\n");

  const targetPayload =
    input.scope === "meta"
      ? { title: input.title ?? "", description: input.description ?? "" }
      : { sceneId: input.scene?.sceneId ?? "", narration: input.scene?.narration ?? "" };

  const parts = [
    `creatorAngle: ${input.brief.creatorAngle ?? ""}`,
    `Nội dung: ${JSON.stringify(targetPayload)}`,
    wrapped,
  ];

  if (input.previousErrors && input.previousErrors.length > 0) {
    parts.push(`Sửa lỗi trước (copy nguyên văn từng chữ, dùng passageId có thật): ${JSON.stringify(input.previousErrors)}`);
  }

  return { system, user: parts.join("\n\n"), promptVersion: PROMPT_VERSIONS.verifier };
}

export function buildVerifierPrompt(input: {
  brief: CreatorBrief;
  draft: DraftBundle;
  sources: Source[];
  passages: Passage[];
  previousErrors?: TechnicalError[];
}): { system: string; user: string; promptVersion: string } {
  const sourceMap = new Map(input.sources.map((s) => [s.sourceId, s]));
  const wrapped = wrapUntrustedPassages(
    input.passages.map((p) => {
      const src = sourceMap.get(p.sourceId);
      return {
        ...p,
        visibility: src?.visibility ?? "public",
        title: src?.title,
        authorOrOrg: src?.authorOrOrg,
      };
    }),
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
