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
  const draftSceneIds = new Set<string>();
  const passageMap = new Map(passages.map((p) => [p.passageId, p]));
  const sourceIds = new Set(sources.map((s) => s.sourceId));

  for (const sc of draft.scenes) {
    if (draftSceneIds.has(sc.sceneId)) {
      errors.push({
        code: "SCHEMA_INVALID",
        location: `scenes.${sc.sceneId}`,
        message: `Cảnh ${sc.sceneId} bị trùng lặp nhiều lần trong bản nháp.`,
      });
    }
    draftSceneIds.add(sc.sceneId);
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

export function validateVerifierSchemaAndRefs(
  rawVerifierOutput: unknown,
  draft: DraftBundle,
  sources: Source[],
  passages: Passage[],
): { output?: VerifierModelOutput; errors: TechnicalError[] } {
  const errors: TechnicalError[] = [];
  const parsed = VerifierModelOutputSchema.safeParse(rawVerifierOutput);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: "SCHEMA_INVALID",
        location: issue.path.join(".") || "verifier",
        message: `Verifier output sai schema: ${issue.message}`,
      });
    }
    return { errors };
  }

  const output = parsed.data;
  const hasDraftContent =
    draft.title.trim().length > 0 ||
    draft.description.trim().length > 0 ||
    draft.scenes.some((s) => s.narration.trim().length > 0);
  if (output.claims.length === 0 && hasDraftContent) {
    errors.push({
      code: "SCHEMA_INVALID",
      location: "verifier.claims",
      message: "Verifier trả về 0 phát biểu dù bản nháp có nội dung cần kiểm chứng.",
    });
  }

  const claimIds = new Set<string>();
  const passageMap = new Map(passages.map((p) => [p.passageId, p]));
  const sourceIds = new Set(sources.map((s) => s.sourceId));

  for (const claim of output.claims) {
    if (claimIds.has(claim.claimId)) {
      errors.push({
        code: "SCHEMA_INVALID",
        location: `claims.${claim.claimId}`,
        message: `claimId ${claim.claimId} bị trùng lặp trong kết quả Verifier.`,
      });
    }
    claimIds.add(claim.claimId);
    const resolved = resolveDraftLocationText(draft, claim.location);
    if (!resolved.found) {
      errors.push({
        code: "UNKNOWN_SCENE_ID",
        location: claim.location,
        message: `Phát biểu ${claim.claimId} khai báo vị trí ${claim.location} không tồn tại trong bản nháp.`,
      });
      continue;
    }
    if (!containsNormalizedQuote(resolved.text, claim.text)) {
      errors.push({
        code: "QUOTE_NOT_FOUND_AT_LOCATION",
        location: claim.location,
        message: `Phát biểu ${claim.claimId} ("${claim.text.slice(0, 80)}") không khớp nguyên văn tại vị trí ${claim.location}.`,
      });
    }
  }

  const seenLinks = new Set<string>();
  for (const link of output.evidenceLinks) {
    const pairKey = `${link.claimId}::${link.passageId}`;
    if (seenLinks.has(pairKey)) {
      errors.push({
        code: "SCHEMA_INVALID",
        location: `evidenceLinks.${link.claimId}.${link.passageId}`,
        message: `Cặp liên kết (${link.claimId}, ${link.passageId}) bị trùng lặp trong kết quả Verifier.`,
      });
    }
    seenLinks.add(pairKey);
    if (!claimIds.has(link.claimId)) {
      errors.push({
        code: "UNKNOWN_CLAIM_ID",
        location: `evidenceLinks.${link.claimId}`,
        message: `Liên kết bằng chứng tham chiếu claimId ${link.claimId} không tồn tại.`,
      });
    }
    const passage = passageMap.get(link.passageId);
    if (!passage) {
      errors.push({
        code: "UNKNOWN_PASSAGE_ID",
        location: `evidenceLinks.${link.claimId}.${link.passageId}`,
        message: `Liên kết bằng chứng cho ${link.claimId} dùng passageId ${link.passageId} không tồn tại.`,
      });
    } else if (!sourceIds.has(passage.sourceId)) {
      errors.push({
        code: "UNKNOWN_SOURCE_ID",
        location: `evidenceLinks.${link.claimId}.${link.passageId}`,
        message: `Đoạn nguồn ${link.passageId} trỏ tới sourceId ${passage.sourceId} không tồn tại.`,
      });
    }
  }

  return { output, errors };
}
