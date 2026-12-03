import readline from "node:readline/promises";
import path from "node:path";
import { ZodError } from "zod";
import { assertLiveEnvReady, loadConfig } from "../config.ts";
import {
  CreatorBriefSchema,
  DecisionsFileSchema,
  type ReviewDecision,
  type RunMode,
} from "../contracts.ts";
import { createImageAdapter } from "../adapters/gemini-image.ts";
import { createModelAdapter } from "../adapters/model.ts";
import { createSearchAdapter } from "../adapters/search.ts";
import { DeepSeekBriefChatSession } from "../chat-brief.ts";
import {
  ClubNewsSelectionInputSchema,
  ClubPostsSelectionArraySchema,
  GitHubTrendingPeriodSchema,
  NewsSourceProviderSchema,
  type ClubPost,
} from "../club-news/contracts.ts";
import {
  loadNewsSourcesRegistry,
  newsSourceToClubConfig,
  removeNewsSource,
  toggleNewsSource,
  upsertNewsSource,
} from "../club-news/registry.ts";
import {
  formatVietnamDate,
  getPreviousWeekWindow,
  getVietnamWeekWindow,
  listClubNewsForSelection,
  resolveClubNewsSelection,
  saveClubScanBundle,
  scanClubs,
  scanLatestClubs,
  validateScanWindow,
} from "../club-news/scan.ts";
import { loadSourcesInputFile } from "../ingestion.ts";
import { RunStore } from "../run-store.ts";
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from "../utils/fs.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  runVerifierBenchmark,
} from "../verifier-eval.ts";
import {
  buildBaselineComparison,
  renderBaselineComparisonMarkdown,
  summarizeReviewReport,
} from "../benchmark-compare.ts";
import { formatDoctorReport, runDoctorDiagnostics } from "../doctor.ts";
import { formatRunListTable, formatRunVersionHistory, listRunSummaries } from "../history.ts";
import { VideoRenderError } from "../video/contracts.ts";
import { renderApprovedVideo } from "../video/render-video.ts";
import { ScriptHarnessWorkflow } from "../workflow.ts";
import {
  getBooleanFlag,
  getPositiveIntFlag,
  getStringFlag,
  parseCliArgs,
} from "./args.ts";
import { formatRunShowDetails, formatRunStatusSummary } from "./formatter.ts";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (t) => process.stdout.write(`${t}\n`),
  stderr: (t) => process.stderr.write(`${t}\n`),
};

function resolveMode(raw?: string): RunMode {
  if (!raw || raw === "mock") return "mock";
  if (raw === "live") return "live";
  throw new Error(`Chế độ --mode không hợp lệ: "${raw}". Chỉ chấp nhận "mock" hoặc "live".`);
}

function buildWorkflow(
  mode: RunMode,
  runsDir?: string,
  options: {
    requireModel?: boolean;
    requireSearch?: boolean;
    requireGemini?: boolean;
    requireImage?: boolean;
    envFilePath?: string;
  } = {},
) {
  const config = loadConfig({ mode, runsDir, envFilePath: options.envFilePath });
  assertLiveEnvReady(config, {
    ...options,
    requireImage: options.requireImage ?? options.requireGemini,
  });
  const store = new RunStore(config.runsDir);
  const model = createModelAdapter(config);
  const search = createSearchAdapter(config);
  const imageAdapter = createImageAdapter(config);
  return {
    config,
    store,
    model,
    workflow: new ScriptHarnessWorkflow({
      store,
      model,
      search,
      imageAdapter,
      baseDir: process.cwd(),
    }),
  };
}

export function getHelpText(): string {
  return [
    "YouTube Script Harness CLI (DeepSeek Harness + Tavily Search + Gemini Image)",
    "",
    "Các lệnh hỗ trợ:",
    "  start --brief <file.json> [--news-items <items.json> | --news-selection <selection.json>] [--mode mock|live] [--runs-dir runs]",
    "  news-list [--week current|previous | --from YYYY-MM-DD --to YYYY-MM-DD] [--runs-dir runs] [--json]  (bí danh cũ: club-news)",
    "  news-sources list | add --name <ten> [--id <id>] [--provider tavily|github_releases|github_trending] [--repo owner/repo] [--queries q1,q2] [--domains d1,d2] [--path-prefixes /p1,/p2] [--period weekly] | enable|disable|remove <id> [--sources-file news-sources.json] [--json]  (bí danh cũ: clubs)",
    "  scan-news [--latest <1-20> | --from YYYY-MM-DD --to YYYY-MM-DD | --week current|previous] [--sources <id1,id2>] [--sources-file news-sources.json] [--out <file> | --out-dir <dir>]  (bí danh cũ: scan-clubs)",
    "  show <run-id> [--runs-dir runs]",
    '  answer <run-id> --angle "<góc nhìn creator>" [--runs-dir runs]',
    "  approve <run-id> outline --version <n> [--by creator]",
    '  revise <run-id> outline|draft --note "<ghi chú sửa>"',
    "  resume <run-id>",
    "  recheck <run-id> --sources <sources.json>",
    "  approve <run-id> final --draft-version <d> --report-version <r> [--decisions <decisions.json>]",
    "  export <run-id> --out <output-dir> [--with-images]",
    "  generate-images <run-id> --out <output-dir> [--mode mock|live]",
    "  render-video <run-id> [--out <output-dir>] [--mode mock|live] [--force-regenerate]",
    "  chat [--mode mock|live] [--out brief.json] [--auto-start]",
    "  eval-verifier [--dataset fixtures/verifier-benchmark/dataset.json] [--mode mock|live] [--out output/verifier-eval]",
    "  compare-baseline --brief <file.json> [--mode mock|live] [--out output/comparison]",
    "  list [--runs-dir runs]",
    "  history <run-id> [--runs-dir runs]",
    "  doctor [--json]",
  ].join("\n");
}

export async function executeCli(
  argv: string[],
  io: CliIo = DEFAULT_IO,
  cliOptions: { envFilePath?: string } = {},
): Promise<number> {
  const parsed = parseCliArgs(argv);
  const runsDir = getStringFlag(parsed.flags, "runs-dir");
  const envFilePath = getStringFlag(parsed.flags, "env-file") ?? cliOptions.envFilePath;
  const jsonOutput = getBooleanFlag(parsed.flags, "json");

  const emitSnapshot = (snapshot: unknown, detailed = false) => {
    if (jsonOutput) {
      io.stdout(JSON.stringify(snapshot, null, 2));
    } else if (detailed) {
      io.stdout(formatRunShowDetails(snapshot as Parameters<typeof formatRunShowDetails>[0]));
    } else {
      io.stdout(formatRunStatusSummary(snapshot as Parameters<typeof formatRunStatusSummary>[0]));
    }
  };

  try {
    switch (parsed.command) {
      case "help":
      case "--help":
      case "-h":
        io.stdout(getHelpText());
        return 0;

      case "start": {
        const briefPath = getStringFlag(parsed.flags, "brief");
        if (!briefPath) throw new Error("Thiếu tham số --brief <path-to-brief.json>");
        const clubNewsPath =
          getStringFlag(parsed.flags, "news-items") ?? getStringFlag(parsed.flags, "club-news");
        const clubSelectionPath =
          getStringFlag(parsed.flags, "news-selection") ??
          getStringFlag(parsed.flags, "club-news-selection");
        if (clubNewsPath && clubSelectionPath) {
          throw new Error(
            "Chỉ được truyền một nguồn tin: --news-items/--club-news hoặc --news-selection/--club-news-selection.",
          );
        }
        const mode = resolveMode(getStringFlag(parsed.flags, "mode"));
        const rawBrief = readJsonFile(path.resolve(briefPath));
        const brief = CreatorBriefSchema.parse(rawBrief);
        let clubPosts: ClubPost[] | undefined;
        if (clubNewsPath) {
          const rawClub = readJsonFile(path.resolve(clubNewsPath)) as unknown;
          const items =
            rawClub && typeof rawClub === "object" && !Array.isArray(rawClub) && "posts" in rawClub
              ? (rawClub as { posts: unknown }).posts
              : rawClub;
          clubPosts = ClubPostsSelectionArraySchema.parse(items);
        } else if (clubSelectionPath) {
          const cfg = loadConfig({ runsDir, envFilePath });
          const rawSelection = readJsonFile(path.resolve(clubSelectionPath));
          const selection = ClubNewsSelectionInputSchema.parse(rawSelection);
          clubPosts = resolveClubNewsSelection(path.join(cfg.runsDir, "_club-news"), selection);
        }
        const { workflow } = buildWorkflow(mode, runsDir, {
          requireSearch: !clubPosts,
          envFilePath,
        });
        const snapshot = await workflow.start({ brief, mode, clubPosts });
        emitSnapshot(snapshot);
        return 0;
      }

      case "news-list":
      case "club-news": {
        const fromFlag = getStringFlag(parsed.flags, "from");
        const toFlag = getStringFlag(parsed.flags, "to");
        const weekFlag = getStringFlag(parsed.flags, "week");

        const window =
          fromFlag || toFlag
            ? (() => {
                if (!fromFlag || !toFlag) {
                  throw new Error("Cần truyền đủ cả --from <YYYY-MM-DD> và --to <YYYY-MM-DD>.");
                }
                return validateScanWindow(fromFlag, toFlag);
              })()
            : !weekFlag || weekFlag === "current"
              ? getVietnamWeekWindow()
              : weekFlag === "previous"
                ? getPreviousWeekWindow(getVietnamWeekWindow())
                : (() => {
                    throw new Error(
                      `Giá trị --week không hợp lệ: "${weekFlag}". Chỉ hỗ trợ "current" hoặc "previous".`,
                    );
                  })();

        const cfg = loadConfig({ runsDir, envFilePath });
        const listing = listClubNewsForSelection(path.join(cfg.runsDir, "_club-news"), window);
        if (jsonOutput) {
          io.stdout(JSON.stringify(listing, null, 2));
        } else {
          io.stdout(
            `Kho tin tuần ${listing.window.from} .. ${listing.window.to} (${listing.window.timezone}) | trạng thái=${listing.archiveStatus}`,
          );
          if (listing.clubs.length === 0) {
            io.stdout("  Chưa có lượt quét hợp lệ nào cho tuần này. Hãy chạy scan-news trước.");
          } else {
            for (const c of listing.clubs) {
              io.stdout(`  - ${c.clubName} (${c.clubId}): ${c.status} (${c.postCount} mục)`);
            }
          }
          for (const p of listing.posts) {
            const observedVn = p.observedAt ? formatVietnamDate(new Date(p.observedAt)) : "";
            const publishedVn = p.publishedAt ? formatVietnamDate(new Date(p.publishedAt)) : "";
            const dateLabel =
              p.dateStatus === "observed" && observedVn
                ? `Nổi bật trong kỳ (${p.trendingPeriod ?? "weekly"}, quan sát ${observedVn})`
                : publishedVn
                  ? `ngày đăng ${publishedVn}`
                  : p.eventDate
                    ? `ngày sự kiện ${p.eventDate}`
                    : "Chưa xác nhận ngày đăng";
            const statusLabel = p.selectable
              ? "sẵn sàng"
              : `Chờ bổ sung nội dung (${p.contentStatus})`;
            const typeLabel = p.itemType ?? "article";
            io.stdout(
              `  [${p.postId}] (${typeLabel}) ${p.clubName} | ${p.title} | ${dateLabel} | ${statusLabel} | ${p.url}`,
            );
          }
        }
        return 0;
      }

      case "news-sources":
      case "clubs": {
        const sub = (parsed.positionals[0] ?? "list").toLowerCase();
        const customFileFlag =
          getStringFlag(parsed.flags, "sources-file") ??
          getStringFlag(parsed.flags, "clubs-file");
        const splitList = (raw?: string): string[] | undefined =>
          raw !== undefined
            ? raw
                .split(/[,;\n]/)
                .map((x) => x.trim())
                .filter(Boolean)
            : undefined;

        if (sub === "list") {
          const { registry, paths } = loadNewsSourcesRegistry(process.cwd(), {
            customPath: customFileFlag,
          });
          if (jsonOutput) {
            io.stdout(
              JSON.stringify(
                {
                  sourcesFile: paths.readPath,
                  clubsFile: paths.readPath,
                  version: registry.version,
                  sources: registry.sources,
                  clubs: registry.sources.map(newsSourceToClubConfig),
                },
                null,
                2,
              ),
            );
          } else {
            io.stdout(`Danh sách Nguồn tin (${paths.readPath}):`);
            for (const s of registry.sources) {
              const state = s.enabled ? "ON " : "OFF";
              const detail =
                s.provider === "github_releases"
                  ? `repo=${s.repository}`
                  : s.provider === "github_trending"
                    ? `period=${s.trendingPeriod ?? "weekly"}`
                    : `domains=${s.includeDomains.length > 0 ? s.includeDomains.join(", ") : "toàn web"}${s.includePathPrefixes.length > 0 ? ` | paths=${s.includePathPrefixes.join(", ")}` : ""} | queries=${s.queries.join(" ; ")}`;
              io.stdout(`  [${state}] ${s.id} | ${s.name} | provider=${s.provider} | ${detail}`);
            }
          }
          return 0;
        }

        if (sub === "add" || sub === "upsert") {
          const name = getStringFlag(parsed.flags, "name");
          const id = getStringFlag(parsed.flags, "id") ?? parsed.positionals[1];
          const providerRaw = getStringFlag(parsed.flags, "provider");
          const provider = providerRaw
            ? NewsSourceProviderSchema.parse(providerRaw.trim().toLowerCase())
            : undefined;
          const queryRaw =
            getStringFlag(parsed.flags, "queries") ?? getStringFlag(parsed.flags, "query");
          const domainsRaw = getStringFlag(parsed.flags, "domains");
          const excludeRaw = getStringFlag(parsed.flags, "exclude-domains");
          const pathPrefixesRaw = getStringFlag(parsed.flags, "path-prefixes");
          const repository = getStringFlag(parsed.flags, "repo");
          const periodRaw = getStringFlag(parsed.flags, "period");
          const trendingPeriod = periodRaw
            ? GitHubTrendingPeriodSchema.parse(periodRaw.trim().toLowerCase())
            : undefined;
          const trendingLanguage = getStringFlag(parsed.flags, "language");
          const homepageUrl = getStringFlag(parsed.flags, "url");
          const notes = getStringFlag(parsed.flags, "notes");
          const maxResults = getPositiveIntFlag(parsed.flags, "max-results");
          const disabled = getBooleanFlag(parsed.flags, "disabled");

          const result = upsertNewsSource(
            process.cwd(),
            {
              id,
              name,
              provider,
              queries: splitList(queryRaw),
              includeDomains: domainsRaw !== undefined ? splitList(domainsRaw) ?? [] : undefined,
              excludeDomains: excludeRaw !== undefined ? splitList(excludeRaw) ?? [] : undefined,
              includePathPrefixes:
                pathPrefixesRaw !== undefined ? splitList(pathPrefixesRaw) ?? [] : undefined,
              repository,
              trendingPeriod,
              trendingLanguage,
              homepageUrl,
              maxResults,
              enabled: parsed.flags.disabled !== undefined ? !disabled : undefined,
              notes,
            },
            { customPath: customFileFlag },
          );
          if (jsonOutput) {
            io.stdout(
              JSON.stringify(
                {
                  sourcesFile: result.writtenPath,
                  clubsFile: result.writtenPath,
                  created: result.created,
                  source: result.source,
                  club: newsSourceToClubConfig(result.source),
                  sources: result.registry.sources,
                  clubs: result.registry.sources.map(newsSourceToClubConfig),
                },
                null,
                2,
              ),
            );
          } else {
            io.stdout(
              `${result.created ? "Đã thêm" : "Đã cập nhật"} nguồn "${result.source.name}" (id=${result.source.id}, provider=${result.source.provider}) tại ${result.writtenPath}`,
            );
          }
          return 0;
        }

        if (sub === "remove" || sub === "delete") {
          const targetId = parsed.positionals[1] ?? getStringFlag(parsed.flags, "id");
          if (!targetId) throw new Error("Cần truyền <id> để xóa nguồn tin.");
          const result = removeNewsSource(process.cwd(), targetId, {
            customPath: customFileFlag,
          });
          if (jsonOutput) {
            io.stdout(
              JSON.stringify(
                {
                  sourcesFile: result.writtenPath,
                  clubsFile: result.writtenPath,
                  removed: result.removed,
                  sources: result.registry.sources,
                  clubs: result.registry.sources.map(newsSourceToClubConfig),
                },
                null,
                2,
              ),
            );
          } else {
            io.stdout(`Đã xóa nguồn "${result.removed.name}" (id=${result.removed.id}).`);
          }
          return 0;
        }

        if (sub === "enable" || sub === "disable") {
          const targetId = parsed.positionals[1] ?? getStringFlag(parsed.flags, "id");
          if (!targetId) throw new Error(`Cần truyền <id> để ${sub} nguồn tin.`);
          const result = toggleNewsSource(process.cwd(), targetId, sub === "enable", {
            customPath: customFileFlag,
          });
          if (jsonOutput) {
            io.stdout(
              JSON.stringify(
                {
                  sourcesFile: result.writtenPath,
                  clubsFile: result.writtenPath,
                  source: result.source,
                  club: newsSourceToClubConfig(result.source),
                  sources: result.registry.sources,
                  clubs: result.registry.sources.map(newsSourceToClubConfig),
                },
                null,
                2,
              ),
            );
          } else {
            io.stdout(
              `Đã ${result.source.enabled ? "bật" : "tắt"} nguồn "${result.source.name}" (id=${result.source.id}).`,
            );
          }
          return 0;
        }

        throw new Error(
          `Lệnh con news-sources/clubs không hợp lệ: "${sub}". Chỉ hỗ trợ list, add, enable, disable, remove.`,
        );
      }

      case "scan-news":
      case "scan-clubs": {
        const fromFlag = getStringFlag(parsed.flags, "from");
        const toFlag = getStringFlag(parsed.flags, "to");
        const weekFlag = getStringFlag(parsed.flags, "week");
        const latestRaw = parsed.flags.latest;
        const clubsRaw =
          getStringFlag(parsed.flags, "sources") ??
          getStringFlag(parsed.flags, "source") ??
          getStringFlag(parsed.flags, "clubs") ??
          getStringFlag(parsed.flags, "club");
        const clubsFileFlag =
          getStringFlag(parsed.flags, "sources-file") ??
          getStringFlag(parsed.flags, "clubs-file");
        const outFile = getStringFlag(parsed.flags, "out");
        const outDirFlag = getStringFlag(parsed.flags, "out-dir");

        if (latestRaw !== undefined && (fromFlag || toFlag || weekFlag)) {
          throw new Error("Không kết hợp --latest với --from/--to/--week.");
        }

        const clubIds = clubsRaw
          ? clubsRaw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

        let bundle;
        if (latestRaw !== undefined) {
          const parsedLatest =
            typeof latestRaw === "string" && latestRaw.trim() !== ""
              ? Number(latestRaw.trim())
              : NaN;
          if (!Number.isInteger(parsedLatest) || parsedLatest < 1 || parsedLatest > 20) {
            throw new Error("Giá trị --latest phải là số nguyên từ 1 đến 20.");
          }
          bundle = await scanLatestClubs(parsedLatest, {
            envFilePath,
            clubsFilePath: clubsFileFlag,
            clubIds,
          });
        } else {
          const window =
            fromFlag || toFlag
              ? (() => {
                  if (!fromFlag || !toFlag) {
                    throw new Error("Cần truyền đủ cả --from <YYYY-MM-DD> và --to <YYYY-MM-DD>.");
                  }
                  return validateScanWindow(fromFlag, toFlag);
                })()
              : !weekFlag || weekFlag === "current"
                ? getVietnamWeekWindow()
                : weekFlag === "previous"
                  ? getPreviousWeekWindow(getVietnamWeekWindow())
                  : (() => {
                      throw new Error(
                        `Giá trị --week không hợp lệ: "${weekFlag}". Chỉ hỗ trợ "current" hoặc "previous".`,
                      );
                    })();
          bundle = await scanClubs(window, {
            envFilePath,
            clubsFilePath: clubsFileFlag,
            clubIds,
          });
        }

        const cfg = loadConfig({ runsDir, envFilePath });
        let savedPath: string;
        if (outFile) {
          savedPath = path.resolve(outFile);
          writeJsonAtomic(savedPath, bundle);
        } else {
          const archiveDir = path.resolve(outDirFlag ?? path.join(cfg.runsDir, "_club-news"));
          savedPath = saveClubScanBundle(archiveDir, bundle);
        }

        if (jsonOutput) {
          io.stdout(JSON.stringify({ savedPath, bundle }, null, 2));
        } else {
          io.stdout(
            latestRaw !== undefined
              ? `Đã quét ${latestRaw} bài mới nhất (khung ${bundle.window.from} .. ${bundle.window.to}, ${bundle.window.timezone})`
              : `Đã quét tuần ${bundle.window.from} .. ${bundle.window.to} (${bundle.window.timezone})`,
          );
          for (const res of bundle.results) {
            io.stdout(
              `  - ${res.clubName} (${res.clubId}): status=${res.status}, posts=${res.posts.length}, errors=${res.errors.length}`,
            );
          }
          io.stdout(`Đã lưu kết quả tại: ${savedPath}`);
        }
        return 0;
      }

      case "show": {
        const runId = parsed.positionals[0];
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh show.");
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const snapshot = store.load(runId);
        emitSnapshot(snapshot, true);
        return 0;
      }

      case "answer": {
        const runId = parsed.positionals[0];
        const angle = getStringFlag(parsed.flags, "angle");
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh answer.");
        if (!angle) throw new Error('Thiếu --angle "Góc nhìn của creator"');
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);
        const hasClubPosts = Boolean(existing.clubPosts && existing.clubPosts.length > 0);
        const { workflow } = buildWorkflow(existing.mode, runsDir, {
          requireSearch: !hasClubPosts,
          envFilePath,
        });
        const snapshot = await workflow.answer(runId, angle);
        emitSnapshot(snapshot);
        return 0;
      }

      case "approve": {
        const runId = parsed.positionals[0];
        const target = parsed.positionals[1];
        if (!runId || !target) {
          throw new Error("Cú pháp: approve <run-id> outline|final ...");
        }
        const by = getStringFlag(parsed.flags, "by") ?? "creator";
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);

        if (target === "outline") {
          const version = getPositiveIntFlag(parsed.flags, "version");
          if (!version) throw new Error("Thiếu hoặc sai --version <n> (số nguyên dương) khi duyệt dàn ý.");
          const { workflow } = buildWorkflow(existing.mode, runsDir, {
            requireSearch: false,
            envFilePath,
          });
          const snapshot = await workflow.approveOutline(runId, version, by);
          emitSnapshot(snapshot);
          return 0;
        }

        if (target === "final") {
          const draftVersion = getPositiveIntFlag(parsed.flags, "draft-version");
          const reportVersion = getPositiveIntFlag(parsed.flags, "report-version");
          if (!draftVersion || !reportVersion) {
            throw new Error(
              "Thiếu hoặc sai --draft-version <d> và --report-version <r> (số nguyên dương) khi duyệt cuối.",
            );
          }
          const decisionsPath = getStringFlag(parsed.flags, "decisions");
          let decisions: ReviewDecision[] = [];
          if (decisionsPath) {
            const rawDec = readJsonFile(path.resolve(decisionsPath));
            const parsedDec = DecisionsFileSchema.parse(
              Array.isArray(rawDec) ? { decisions: rawDec } : rawDec,
            );
            decisions = parsedDec.decisions;
          }
          const { workflow } = buildWorkflow("mock", runsDir, {
            requireModel: false,
            requireSearch: false,
            envFilePath,
          });
          const snapshot = workflow.approveFinal({
            runId,
            draftVersion,
            reportVersion,
            decisions,
            approvedBy: by,
          });
          emitSnapshot(snapshot);
          return 0;
        }

        throw new Error(`Mục tiêu approve không hợp lệ: "${target}". Dùng "outline" hoặc "final".`);
      }

      case "revise": {
        const runId = parsed.positionals[0];
        const target = parsed.positionals[1];
        const note = getStringFlag(parsed.flags, "note");
        if (!runId || !target) throw new Error("Cú pháp: revise <run-id> outline|draft --note ...");
        if (!note) throw new Error('Thiếu --note "Ghi chú chỉnh sửa"');
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);
        const { workflow } = buildWorkflow(existing.mode, runsDir, {
          requireSearch: false,
          envFilePath,
        });
        const snapshot =
          target === "outline"
            ? await workflow.reviseOutline(runId, note)
            : target === "draft"
              ? await workflow.reviseDraft(runId, note)
              : (() => {
                  throw new Error(`Mục tiêu revise không hợp lệ: "${target}".`);
                })();
        emitSnapshot(snapshot);
        return 0;
      }

      case "resume": {
        const runId = parsed.positionals[0];
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh resume.");
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);
        const needsModel =
          existing.status === "INITIALIZED" ||
          existing.status === "COLLECTING_SOURCES" ||
          existing.status === "GENERATING_OUTLINE" ||
          existing.status === "WRITING_DRAFT" ||
          existing.status === "DRAFT_READY_FOR_VERIFICATION" ||
          existing.status === "VERIFYING";
        const hasClubPosts = Boolean(existing.clubPosts && existing.clubPosts.length > 0);
        const { workflow } = buildWorkflow(existing.mode, runsDir, {
          requireModel: needsModel,
          requireSearch:
            !hasClubPosts &&
            (existing.status === "COLLECTING_SOURCES" || existing.status === "INITIALIZED"),
          envFilePath,
        });
        const snapshot = await workflow.resume(runId);
        emitSnapshot(snapshot);
        return 0;
      }

      case "recheck": {
        const runId = parsed.positionals[0];
        const sourcesPath = getStringFlag(parsed.flags, "sources");
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh recheck.");
        if (!sourcesPath) throw new Error("Thiếu --sources <sources.json>");
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);
        const updatedSources = loadSourcesInputFile(sourcesPath, process.cwd());
        const { workflow } = buildWorkflow(existing.mode, runsDir, {
          requireSearch: false,
          envFilePath,
        });
        const snapshot = await workflow.recheck(runId, updatedSources);
        emitSnapshot(snapshot);
        return 0;
      }

      case "export": {
        const runId = parsed.positionals[0];
        const outDir = getStringFlag(parsed.flags, "out") ?? "output";
        const withImages = getBooleanFlag(parsed.flags, "with-images");
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh export.");
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);
        const imgMode = resolveMode(getStringFlag(parsed.flags, "mode") ?? existing.mode);
        const { workflow } = buildWorkflow(imgMode, runsDir, {
          requireModel: false,
          requireSearch: false,
          requireImage: withImages && imgMode === "live",
          envFilePath,
        });
        const { snapshot, result } = await workflow.export(runId, outDir, { withImages });
        if (jsonOutput) {
          io.stdout(JSON.stringify({ snapshot, exported: result }, null, 2));
        } else {
          io.stdout(formatRunStatusSummary(snapshot));
          io.stdout(`Đã xuất bộ tài liệu tại: ${result.outDir}`);
          io.stdout(`  - ${result.files.script}`);
          io.stdout(`  - ${result.files.evidence}`);
          io.stdout(`  - ${result.files.metadata}`);
          io.stdout(`  - ${result.files.runReport}`);
        }
        return 0;
      }

      case "generate-images": {
        const runId = parsed.positionals[0];
        const outDir = getStringFlag(parsed.flags, "out") ?? "output";
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh generate-images.");
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const existing = store.load(runId);
        const mode = resolveMode(getStringFlag(parsed.flags, "mode") ?? existing.mode);
        const { workflow } = buildWorkflow(mode, runsDir, {
          requireModel: false,
          requireSearch: false,
          requireImage: mode === "live",
          envFilePath,
        });
        const visuals = await workflow.generateImages(runId, outDir);
        if (jsonOutput) {
          io.stdout(JSON.stringify(visuals, null, 2));
        } else {
          io.stdout(`Đã xử lý ${visuals.length} hình ảnh cảnh:`);
          for (const v of visuals) {
            io.stdout(
              v.error
                ? `  - ${v.sceneId}: LỖI (${v.error})`
                : `  - ${v.sceneId} [${v.provider}/${v.model}]: ${v.filePath}`,
            );
          }
        }
        return 0;
      }

      case "render-video": {
        const runId = parsed.positionals[0];
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh render-video.");
        const outDir = getStringFlag(parsed.flags, "out") ?? "output";
        const modeFlag = getStringFlag(parsed.flags, "mode");
        const mode = modeFlag ? resolveMode(modeFlag) : undefined;
        const forceRegenerateMedia = getBooleanFlag(parsed.flags, "force-regenerate");
        const manifest = await renderApprovedVideo(runId, {
          runsDir,
          outputBaseDir: outDir,
          mode,
          envFilePath,
          forceRegenerateMedia,
          onProgress: jsonOutput
            ? undefined
            : (ev) => {
                io.stdout(`  [render-video] ${ev.stage}`);
              },
        });
        if (jsonOutput) {
          io.stdout(JSON.stringify(manifest, null, 2));
        } else {
          io.stdout(
            `Đã dựng xong video (${manifest.resolution}, ${manifest.fps}fps, ${manifest.totalActualDurationSec}s / dự kiến ${manifest.totalPlannedSeconds}s):`,
          );
          io.stdout(`  - MP4: ${manifest.files.video}`);
          io.stdout(`  - SRT: ${manifest.files.subtitles}`);
          io.stdout(`  - Manifest: ${manifest.files.manifest}`);
        }
        return 0;
      }

      case "chat": {
        const mode = resolveMode(getStringFlag(parsed.flags, "mode") ?? "live");
        const outBriefPath = getStringFlag(parsed.flags, "out") ?? "brief-generated.json";
        const autoStart = getBooleanFlag(parsed.flags, "auto-start");
        const { model, workflow } = buildWorkflow(mode, runsDir, {
          requireSearch: autoStart,
          envFilePath,
        });
        const session = new DeepSeekBriefChatSession(model);
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        io.stdout(
          `[DeepSeek Brief Harness · mode=${mode}] Nhập chủ đề video bạn muốn làm (gõ "exit" để thoát):`,
        );
        try {
          while (true) {
            let rawAnswer: string;
            try {
              rawAnswer = await rl.question("Bạn > ");
            } catch {
              break;
            }
            const answer = rawAnswer.trim();
            if (!answer) continue;
            if (answer.toLowerCase() === "exit") break;
            const turn = await session.sendUserMessage(answer);
            io.stdout(`DeepSeek > ${turn.reply}`);
            if (turn.ready && turn.finalBrief) {
              const resolvedBrief = path.resolve(outBriefPath);
              writeJsonAtomic(resolvedBrief, turn.finalBrief);
              io.stdout(`Đã lưu CreatorBrief tại: ${resolvedBrief}`);
              if (autoStart) {
                const snap = await workflow.start({ brief: turn.finalBrief, mode });
                emitSnapshot(snap);
              }
              break;
            }
          }
        } finally {
          rl.close();
        }
        return 0;
      }

      case "eval-verifier": {
        const datasetPath =
          getStringFlag(parsed.flags, "dataset") ?? "fixtures/verifier-benchmark/dataset.json";
        const mode = resolveMode(getStringFlag(parsed.flags, "mode") ?? "mock");
        const outDir = getStringFlag(parsed.flags, "out") ?? "output/verifier-eval";
        const rawDataset = readJsonFile(path.resolve(datasetPath));
        const dataset = VerifierBenchmarkDatasetSchema.parse(rawDataset);
        const { model } = buildWorkflow(mode, runsDir, { requireSearch: false, envFilePath });
        const evalReport = await runVerifierBenchmark(dataset, model);
        const jsonPath = path.resolve(outDir, `verifier-eval-${mode}.json`);
        const mdPath = path.resolve(outDir, `verifier-eval-${mode}.md`);
        writeJsonAtomic(jsonPath, evalReport);
        writeFileAtomic(mdPath, renderVerifierEvalMarkdown(evalReport));
        if (jsonOutput) {
          io.stdout(JSON.stringify(evalReport, null, 2));
        } else {
          io.stdout(renderVerifierEvalMarkdown(evalReport));
          io.stdout(`Đã lưu báo cáo đánh giá tại: ${mdPath} và ${jsonPath}`);
        }
        return 0;
      }

      case "doctor": {
        const report = runDoctorDiagnostics({ baseDir: process.cwd(), envFilePath });
        io.stdout(jsonOutput ? JSON.stringify(report, null, 2) : formatDoctorReport(report));
        const criticalFailure = report.checks.some(
          (c) => !c.ok && (c.name === "runtime:node" || c.name.startsWith("fixture:")),
        );
        return criticalFailure ? 1 : 0;
      }

      case "list": {
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const entries = listRunSummaries(store);
        io.stdout(jsonOutput ? JSON.stringify(entries, null, 2) : formatRunListTable(entries));
        return 0;
      }

      case "history": {
        const runId = parsed.positionals[0];
        if (!runId) throw new Error("Thiếu <run-id> cho lệnh history.");
        const store = new RunStore(loadConfig({ runsDir, envFilePath }).runsDir);
        const snap = store.load(runId);
        io.stdout(jsonOutput ? JSON.stringify(snap, null, 2) : formatRunVersionHistory(snap));
        return 0;
      }

      case "compare-baseline": {
        const briefPath = getStringFlag(parsed.flags, "brief") ?? "fixtures/brief.json";
        const mode = resolveMode(getStringFlag(parsed.flags, "mode") ?? "mock");
        const outDir = getStringFlag(parsed.flags, "out") ?? "output/comparison";
        const brief = CreatorBriefSchema.parse(readJsonFile(path.resolve(briefPath)));
        const { workflow, model } = buildWorkflow(mode, runsDir, {
          requireSearch: true,
          envFilePath,
        });
        const s1 = await workflow.start({ brief, mode });
        if (s1.status !== "AWAITING_OUTLINE_APPROVAL" || !s1.outline) {
          throw new Error(
            `compare-baseline yêu cầu brief đủ creatorAngle và tạo được dàn ý (trạng thái hiện tại: ${s1.status}).`,
          );
        }
        const s2 = await workflow.approveOutline(s1.runId, s1.outline.version);
        if (!s2.report) {
          throw new Error(`Không tạo được báo cáo kiểm chứng cho draft v1 (trạng thái: ${s2.status}).`);
        }
        const directMetrics = summarizeReviewReport("Viết trực tiếp (draft v1)", s2.report);
        const s3 = await workflow.reviseDraft(
          s1.runId,
          "Bỏ số liệu thiếu nguồn ở tiêu đề và viết lại đoạn trùng kịch bản cũ",
        );
        if (!s3.report) {
          throw new Error(`Không tạo được báo cáo kiểm chứng cho draft v2 (trạng thái: ${s3.status}).`);
        }
        const harnessMetrics = summarizeReviewReport("Sau Harness (draft v2)", s3.report);
        const comparison = buildBaselineComparison({
          topic: brief.topic,
          modelName: model.modelName,
          directBaseline: directMetrics,
          harnessRevised: harnessMetrics,
        });
        const mdPath = path.resolve(outDir, `comparison-${mode}.md`);
        const jsonPath = path.resolve(outDir, `comparison-${mode}.json`);
        writeFileAtomic(mdPath, renderBaselineComparisonMarkdown(comparison));
        writeJsonAtomic(jsonPath, comparison);
        io.stdout(jsonOutput ? JSON.stringify(comparison, null, 2) : renderBaselineComparisonMarkdown(comparison));
        return 0;
      }

      default:
        io.stderr(`Lệnh không tồn tại: "${parsed.command}". Dùng --help để xem hướng dẫn.`);
        return 1;
    }
  } catch (err) {
    if (err instanceof ZodError) {
      const details = err.issues
        .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
        .join("; ");
      io.stderr(`LỖI DỮ LIỆU: ${details}`);
      return 1;
    }
    if (err instanceof VideoRenderError && err.sceneErrors.length > 0 && jsonOutput) {
      io.stderr(JSON.stringify({ error: err.message, sceneErrors: err.sceneErrors }, null, 2));
      return 1;
    }
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`LỖI: ${message}`);
    return 1;
  }
}
