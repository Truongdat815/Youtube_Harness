import {
  CreatorBriefSchema,
  type CreatorBrief,
  type GeneratedVisual,
  type Passage,
  type ReviewDecision,
  type RunMode,
  type RunSnapshot,
  type Source,
} from "./contracts.ts";
import { deduplicateSourcesAndOrigins } from "./ingestion.ts";
import { exportApprovedRun, type ExportResult } from "./export.ts";
import type { WorkflowDependencies } from "./workflow/types.ts";
import {
  assertFinalApprovalEligible,
  invalidateFinalApproval,
  transitionRunStatus,
} from "./workflow/guards.ts";
import { runBriefCheckStep } from "./workflow/steps/brief-step.ts";
import { runSourceCollectionStep } from "./workflow/steps/source-step.ts";
import { runOutlineGenerationStep } from "./workflow/steps/outline-step.ts";
import { runDraftWritingStep } from "./workflow/steps/draft-step.ts";
import { runVerificationStep } from "./workflow/steps/verify-step.ts";
import { runVisualGenerationStep } from "./workflow/steps/visual-step.ts";

export class ScriptHarnessWorkflow {
  private readonly deps: WorkflowDependencies;

  constructor(deps: WorkflowDependencies) {
    this.deps = deps;
  }

  async start(input: {
    brief: CreatorBrief;
    mode: RunMode;
    runId?: string;
  }): Promise<RunSnapshot> {
    const validatedBrief = CreatorBriefSchema.parse(input.brief);
    let snapshot = this.deps.store.createRun({
      brief: validatedBrief,
      mode: input.mode,
      runId: input.runId,
      maxModelCalls: this.deps.maxModelCallsPerCycle,
    });

    snapshot = await runBriefCheckStep(this.deps, snapshot);
    if (snapshot.status === "COLLECTING_SOURCES") {
      snapshot = await runSourceCollectionStep(this.deps, snapshot);
    }
    if (snapshot.status === "GENERATING_OUTLINE") {
      snapshot = await runOutlineGenerationStep(this.deps, snapshot);
    }
    return snapshot;
  }
