import { BriefCheckResultSchema, type BriefCheckResult, type RunSnapshot } from "../../contracts.ts";
import { BRIEF_ANGLE_QUESTIONS } from "../../constants.ts";
import type { WorkflowDependencies } from "../types.ts";
import { markNeedsRepair, transitionRunStatus } from "../guards.ts";

export async function runBriefCheckStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
): Promise<RunSnapshot> {
  const hasAngle = Boolean(snapshot.brief.creatorAngle && snapshot.brief.creatorAngle.trim().length >= 5);

  if (hasAngle) {
    snapshot.briefCheck = {
      ready: true,
      missingFields: [],
      questions: [],
    };
    return transitionRunStatus(
      deps.store,
      snapshot,
      "COLLECTING_SOURCES",
      "brief_ready",
      "CreatorBrief đã đủ góc nhìn creator, chuyển sang thu thập nguồn.",
    );
  }

  // Ask model role for tailored Vietnamese clarifying questions while respecting budget
  if (!deps.store.recordModelCallBeforeSend(snapshot, "ask_brief")) {
    return markNeedsRepair(
      deps.store,
      snapshot,
      "brief_check",
      `Hết ngân sách ${snapshot.budget.maxModelCalls} lượt gọi model khi hỏi bổ sung brief.`,
    );
  }

  let checkResult: BriefCheckResult = {
    ready: false,
    missingFields: ["creatorAngle"],
    questions: [
      { id: "Q1", question: BRIEF_ANGLE_QUESTIONS[0] },
      { id: "Q2", question: BRIEF_ANGLE_QUESTIONS[1] },
    ],
  };

  try {
    const raw = await deps.model.generate("ask_brief", { brief: snapshot.brief });
    const parsed = BriefCheckResultSchema.safeParse(raw);
    if (parsed.success && !parsed.data.ready && parsed.data.questions.length > 0) {
      checkResult = parsed.data;
    }
  } catch {
    // Fallback to deterministic Vietnamese brief questions if ask_brief call fails
  }

  snapshot.briefCheck = checkResult;
  return transitionRunStatus(
    deps.store,
    snapshot,
    "AWAITING_BRIEF_ANGLE",
    "brief_missing_angle",
    "Thiếu góc nhìn creator (creatorAngle), dừng chờ bổ sung trước khi gọi Writer.",
    { questions: checkResult.questions },
  );
}
