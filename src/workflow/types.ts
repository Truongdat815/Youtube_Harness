import type { ImageAdapter } from "../adapters/gemini-image.ts";
import type { ModelAdapter } from "../adapters/model.ts";
import type { SearchAdapter } from "../adapters/search.ts";
import type { RunSnapshot } from "../contracts.ts";
import type { RunStore } from "../run-store.ts";

export interface WorkflowDependencies {
  store: RunStore;
  model: ModelAdapter;
  search: SearchAdapter;
  imageAdapter?: ImageAdapter;
  baseDir?: string;
  maxTechnicalRepairRounds?: number;
  maxModelCallsPerCycle?: number;
  /** Optional hook invoked right after key checkpoints (e.g. for crash/resume simulation) */
  onCheckpoint?: (stage: string, snapshot: RunSnapshot) => void;
}
