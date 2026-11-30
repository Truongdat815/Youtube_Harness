import { collectSourcesForBrief } from "../../adapters/search.ts";
import type { RunSnapshot } from "../../contracts.ts";
import type { WorkflowDependencies } from "../types.ts";
import { transitionRunStatus } from "../guards.ts";

export async function runSourceCollectionStep(
  deps: WorkflowDependencies,
  snapshot: RunSnapshot,
): Promise<RunSnapshot> {
  const outcome = await collectSourcesForBrief({
    brief: snapshot.brief,
    searchAdapter: deps.search,
    baseDir: deps.baseDir,
  });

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
  deps.store.save(snapshot);

  return transitionRunStatus(
    deps.store,
    snapshot,
    "GENERATING_OUTLINE",
    "ready_for_outline",
    "Hoàn tất thu thập nguồn, chuyển sang lập dàn ý.",
  );
}
