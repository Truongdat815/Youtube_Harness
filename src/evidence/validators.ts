import {
  DraftBundleSchema,
  VerifierModelOutputSchema,
  type DraftBundle,
  type Outline,
  type Passage,
  type Source,
  type TechnicalError,
  type VerifierModelOutput,
} from "../contracts.ts";
import { containsNormalizedQuote } from "../utils/text.ts";
import { resolveDraftLocationText } from "./location.ts";

export function validateDraftSchemaAndRefs(
  rawDraft: unknown,
  outline: Outline,
  passages: Passage[],
  sources: Source[],
): { draft?: DraftBundle; errors: TechnicalError[] } {
  const errors: TechnicalError[] = [];
  const parsed = DraftBundleSchema.safeParse(rawDraft);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: "SCHEMA_INVALID",
        location: issue.path.join(".") || "draft",
        message: `DraftBundle sai schema: ${issue.message}`,
      });
    }
    return { errors };
  }

  const draft = parsed.data;
  const outlineSceneIds = new Set(outline.scenes.map((s) => s.sceneId));
  const draftSceneIds = new Set(draft.scenes.map((s) => s.sceneId));
  const passageMap = new Map(passages.map((p) => [p.passageId, p]));
  const sourceIds = new Set(sources.map((s) => s.sourceId));

  for (const sc of draft.scenes) {
    if (!outlineSceneIds.has(sc.sceneId)) {
      errors.push({
        code: "UNKNOWN_SCENE_ID",
        location: `scenes.${sc.sceneId}`,
        message: `Cảnh ${sc.sceneId} không có trong dàn ý phiên bản ${outline.version}.`,
      });
    }
    for (const pid of sc.passageIds) {
      const passage = passageMap.get(pid);
      if (!passage) {
        errors.push({
          code: "UNKNOWN_PASSAGE_ID",
          location: `scenes.${sc.sceneId}.passageIds`,
          message: `Cảnh ${sc.sceneId} dùng đoạn nguồn ${pid} chưa có trong danh mục.`,
        });
      } else if (!sourceIds.has(passage.sourceId)) {
        errors.push({
          code: "UNKNOWN_SOURCE_ID",
          location: `scenes.${sc.sceneId}.passageIds`,
          message: `Đoạn ${pid} tham chiếu nguồn ${passage.sourceId} không tồn tại.`,
        });
      }
    }
  }

  for (const expectedScene of outline.scenes) {
    if (!draftSceneIds.has(expectedScene.sceneId)) {
      errors.push({
        code: "UNKNOWN_SCENE_ID",
        location: `scenes.${expectedScene.sceneId}`,
        message: `Bản nháp thiếu cảnh ${expectedScene.sceneId} theo dàn ý đã duyệt.`,
      });
    }
  }

  return { draft, errors };
}
