import { OutlineSchema, type RunSnapshot } from "../../contracts.ts";
import type { WorkflowDependencies } from "../types.ts";
import { markNeedsRepair, transitionRunStatus } from "../guards.ts";

export async function runOutlineGenerationStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
  revisionNote?: string,
): Promise<RunSnapshot> {
  const effectiveRevisionNote = revisionNote ?? snapshot.pendingRevisionNote;
  const nextVersion = (snapshot.outline?.version ?? 0) + 1;
  const maxOutlineRetries = 1;
  let attempts = 0;
  let previousErrors: string[] = [];

  while (attempts <= maxOutlineRetries) {
    attempts += 1;

    if (!deps.store.recordModelCallBeforeSend(snapshot, "outline")) {
      return markNeedsRepair(
        deps.store,
        snapshot,
        "outline_generation",
        `Chạm giới hạn ${snapshot.budget.maxModelCalls} lượt gọi model ở bước lập dàn ý.`,
      );
    }

    let rawOutline: unknown;
    try {
      rawOutline = await deps.model.generate("outline", {
        brief: snapshot.brief,
        sources: snapshot.sources,
        passages: snapshot.passages,
        nextVersion,
        revisionNote: effectiveRevisionNote,
        previousErrors: previousErrors.length > 0 ? previousErrors : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      previousErrors = [`Lỗi gọi model lập dàn ý: ${msg}`];
      if (attempts > maxOutlineRetries) {
        return markNeedsRepair(
          deps.store,
          snapshot,
          "outline_generation",
          `Lỗi gọi model lập dàn ý sau ${attempts} lần thử: ${msg}`,
        );
      }
      deps.store.appendEvent(snapshot, "outline_retry", `Thử lại lập dàn ý lần ${attempts}: ${msg}`);
      deps.store.save(snapshot);
      continue;
    }

    const parsed = OutlineSchema.safeParse(rawOutline);
    if (!parsed.success) {
      const issueMsg = parsed.error.issues
        .map((i) => `${i.path.join(".") || "outline"}: ${i.message}`)
        .join("; ");
      previousErrors = [`Dàn ý trả về sai schema: ${issueMsg}`];
      if (attempts > maxOutlineRetries) {
        return markNeedsRepair(
          deps.store,
          snapshot,
          "outline_generation",
          `Dàn ý trả về sai schema sau ${attempts} lần thử: ${issueMsg}`,
        );
      }
      deps.store.appendEvent(
        snapshot,
        "outline_retry",
        `Dàn ý sai schema, thử lại kèm phản hồi lỗi: ${issueMsg}`,
      );
      deps.store.save(snapshot);
      continue;
    }

    // Reconcile wildly inconsistent estimatedMinutes against total scene seconds
    const totalSeconds = parsed.data.scenes.reduce((sum, sc) => sum + sc.seconds, 0);
    const computedMinutes = Number((totalSeconds / 60).toFixed(1));
    let estimatedMinutes = parsed.data.estimatedMinutes;
    if (
      computedMinutes > 0 &&
      Math.abs(estimatedMinutes - computedMinutes) / computedMinutes > 0.35
    ) {
      deps.store.appendEvent(
        snapshot,
        "outline_duration_adjusted",
        `Điều chỉnh estimatedMinutes từ ${estimatedMinutes} về ${computedMinutes} phút để khớp tổng ${totalSeconds}s của các cảnh.`,
      );
      estimatedMinutes = computedMinutes;
    }

    const validPassageIds = new Set(snapshot.passages.map((p) => p.passageId));
    const sanitizedOutline = {
      ...parsed.data,
      version: nextVersion,
      estimatedMinutes,
      revisionNote: effectiveRevisionNote,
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

  return markNeedsRepair(
    deps.store,
    snapshot,
    "outline_generation",
    "Không thể tạo dàn ý hợp lệ sau số lần thử cho phép.",
  );
}
