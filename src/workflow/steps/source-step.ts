import { collectSourcesForBrief } from "../../adapters/search.ts";
import type { RunSnapshot } from "../../contracts.ts";
import { validateBriefInputFiles } from "../../ingestion.ts";
import type { WorkflowDependencies } from "../types.ts";
import { markNeedsRepair, transitionRunStatus } from "../guards.ts";

export async function runSourceCollectionStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
): Promise<RunSnapshot> {
  let outcome;
  try {
    // Re-validate local files before firing paid web searches
    validateBriefInputFiles(snapshot.brief, deps.baseDir);
    outcome = await collectSourcesForBrief({
      brief: snapshot.brief,
      searchAdapter: deps.search,
      baseDir: deps.baseDir,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return markNeedsRepair(
      deps.store,
      snapshot,
      "collecting_sources",
      `Lỗi thu thập nguồn tài liệu: ${msg}`,
    );
  }

  snapshot.sources = outcome.sources;
  snapshot.passages = outcome.passages;
  snapshot.searchStatus = outcome.searchStatus;
  snapshot.searchLogs = outcome.searchLogs;

  deps.store.appendEvent(
    snapshot,
    "sources_collected",
    `Thu thập được ${outcome.sources.length} nguồn và ${outcome.passages.length} đoạn (searchStatus=${outcome.searchStatus}).`,
    {
      sourceCount: outcome.sources.length,
      passageCount: outcome.passages.length,
      searchStatus: outcome.searchStatus,
    },
  );

  return transitionRunStatus(
    deps.store,
    snapshot,
    "GENERATING_OUTLINE",
    "ready_for_outline",
    "Hoàn tất thu thập nguồn, chuyển sang lập dàn ý.",
  );
}
