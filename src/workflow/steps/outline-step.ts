import { OutlineSchema, type RunSnapshot } from "../../contracts.ts";
import type { WorkflowDependencies } from "../types.ts";
import { markNeedsRepair, transitionRunStatus } from "../guards.ts";

export async function runOutlineGenerationStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
  revisionNote?: string,
): Promise<RunSnapshot> {
  if (!deps.store.recordModelCallBeforeSend(snapshot, "outline")) {
    return markNeedsRepair(
      deps.store,
      snapshot,
      "outline_generation",
      `Chạm giới hạn ${snapshot.budget.maxModelCalls} lượt gọi model ở bước lập dàn ý.`,
    );
  }

  const nextVersion = (snapshot.outline?.version ?? 0) + 1;
  let rawOutline: unknown;
  try {
    rawOutline = await deps.model.generate("outline", {
      brief: snapshot.brief,
      sources: snapshot.sources,
      passages: snapshot.passages,
      nextVersion,
      revisionNote,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return markNeedsRepair(deps.store, snapshot, "outline_generation", `Lỗi gọi model lập dàn ý: ${msg}`);
  }

  const parsed = OutlineSchema.safeParse(rawOutline);
  if (!parsed.success) {
    const issueMsg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return markNeedsRepair(
      deps.store,
      snapshot,
      "outline_generation",
      `Dàn ý trả về sai schema: ${issueMsg}`,
    );
  }

  const validPassageIds = new Set(snapshot.passages.map((p) => p.passageId));
  const sanitizedOutline = {
    ...parsed.data,
    version: nextVersion,
    revisionNote,
    scenes: parsed.data.scenes.map((sc) => ({
      ...sc,
      passageIds: sc.passageIds.filter((pid) => validPassageIds.has(pid)),
    })),
  };

  snapshot.outline = sanitizedOutline;
  snapshot.outlineHistory.push(sanitizedOutline);
  snapshot.outlineApproval = undefined;
  snapshot.pendingRevisionNote = undefined;

  return transitionRunStatus(
    deps.store,
    snapshot,
    "AWAITING_OUTLINE_APPROVAL",
    "outline_generated",
    `Đã tạo dàn ý v${sanitizedOutline.version} (${sanitizedOutline.scenes.length} cảnh). Dừng chờ creator duyệt.`,
    { outlineVersion: sanitizedOutline.version },
  );
}
