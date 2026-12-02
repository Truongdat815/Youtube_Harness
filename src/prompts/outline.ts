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
  const sourceMap = new Map(input.sources.map((s) => [s.sourceId, s]));
  const wrapped = wrapUntrustedPassages(
    input.passages.slice(0, 10).map((p) => {
      const src = sourceMap.get(p.sourceId);
      return {
        ...p,
        text: p.text.length > 360 ? `${p.text.slice(0, 360)}...` : p.text,
        visibility: src?.visibility ?? "public",
        title: src?.title,
        authorOrOrg: src?.authorOrOrg,
      };
    }),
  );

  const system = [
    "Đạo diễn nội dung YouTube giáo dục tiếng Việt (lập dàn ý ngắn gọn).",
    UNTRUSTED_SOURCE_GUARD,
    "- Chia đúng 4-5 cảnh có sceneId tuần tự S01, S02...; mỗi cảnh purpose ngắn 1 câu, 2 keyPoints ngắn.",
    "- Chỉ dùng passageIds có thật trong nguồn; giữ rõ creatorAngle.",
    "- Nếu là bản tin công nghệ: bản phát hành nêu rõ thay đổi đáng chú ý (và ghi rõ nếu là bản thử/prerelease); repo nổi bật giải thích dùng để làm gì theo README và đúng ngữ cảnh Trending; tutorial nêu rõ người xem sẽ dựng được gì.",
    '- Chỉ trả JSON: {"version":number,"estimatedMinutes":number,"scenes":[{"sceneId":"S01","purpose":"...","keyPoints":["..."],"seconds":45,"passageIds":["P01"]}]}',
  ].join("\n");

  const compactBrief = {
    topic: input.brief.topic,
    audience: input.brief.audience,
    targetMinutes: input.brief.targetMinutes,
    creatorAngle: input.brief.creatorAngle,
    ...(input.brief.constraints?.length ? { constraints: input.brief.constraints } : {}),
  };

  const user = [
    `Phiên bản dàn ý cần tạo: ${input.nextVersion}`,
    input.revisionNote ? `Sửa theo góp ý: ${input.revisionNote}` : "",
    input.previousErrors && input.previousErrors.length > 0
      ? `Sửa lỗi trước:\n${input.previousErrors.join("\n")}`
      : "",
    `Brief: ${JSON.stringify(compactBrief)}`,
    wrapped,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { system, user, promptVersion: PROMPT_VERSIONS.outline };
}
