import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { createImageAdapter } from "../adapters/gemini-image.ts";
import {
  createModelAdapter,
  type ModelAdapter,
  type ModelProgressEvent,
  type TaskItemProgress,
} from "../adapters/model.ts";
import { TaskCheckpointStore } from "../adapters/task-checkpoint.ts";
import { MockSearchAdapter, createSearchAdapter } from "../adapters/search.ts";
import { DeepSeekBriefChatSession, sanitizeChatBriefPatch } from "../chat-brief.ts";
import {
  ClubNewsSelectionInputSchema,
  ClubPostsSelectionArraySchema,
  evaluateClubPostSelectable,
  GitHubTrendingPeriodSchema,
  NewsSourceProviderSchema,
  type ClubPost,
} from "../club-news/contracts.ts";
import {
  loadNewsSourcesRegistry,
  newsSourceToClubConfig,
  removeNewsSource,
  resolveClubsFilePath,
  toggleNewsSource,
  upsertNewsSource,
} from "../club-news/registry.ts";
import {
  computeClubPostSelectionId,
  getPreviousWeekWindow,
  getVietnamWeekWindow,
  loadWeeklyClubNews,
  refreshAndListClubNews,
  resolveClubNewsSelection,
  validateScanWindow,
} from "../club-news/scan.ts";
import { assertLiveEnvReady, loadConfig, loadDotEnvFile, normalizeComfyUiUrl } from "../config.ts";
import {
  CreatorBriefSchema,
  ReviewDecisionSchema,
  type CreatorBrief,
  type DraftScene,
  type RunMode,
  type RunSnapshot,
} from "../contracts.ts";
import {
  formatDoctorReport,
  isConfiguredSecret,
  maskSecretStatus,
  runDoctorDiagnostics,
} from "../doctor.ts";
import { formatRunVersionHistory, listRunSummaries } from "../history.ts";
import { loadSourcesInputFile } from "../ingestion.ts";
import { RunStore, assertSafeRunId } from "../run-store.ts";
import { assertPathWithinBaseDir, ensureDir, readJsonFile, writeFileAtomic } from "../utils/fs.ts";
import { redactSecret } from "../utils/text.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  runVerifierBenchmark,
} from "../verifier-eval.ts";
import { VideoRenderError } from "../video/contracts.ts";
import {
  readPublishedVideoManifest,
  renderApprovedVideo,
  type RenderVideoOptions,
} from "../video/render-video.ts";
import { assertExportEligible } from "../workflow/guards.ts";
import { ScriptHarnessWorkflow } from "../workflow.ts";
import { WebConversationStore, type WebConversation } from "./conversation-store.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "ui.html");

export interface WebServerOptions {
  port?: number;
  host?: string;
  runsDir?: string;
  outputBaseDir?: string;
  baseDir?: string;
  envFilePath?: string;
  clubsFilePath?: string;
  clubScanFetchImpl?: typeof fetch;
  videoRenderOverrides?: Partial<
    Pick<RenderVideoOptions, "imageAdapter" | "speechAdapter" | "execRunner" | "ffmpegBin" | "ffprobeBin">
  >;
}

const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024; // 1 MB
const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg"]);
const MAX_LEGACY_CHAT_SESSIONS = 50;
const MAX_TRACKED_JOBS = 40;

export interface BackgroundJob {
  id: string;
  convId?: string;
  runId?: string;
  kind: string;
  title: string;
  stage: string;
  stepIndex?: number;
  totalSteps?: number;
  tasks?: TaskItemProgress[];
  partialScenes?: DraftScene[];
  partialTitle?: string;
  partialDescription?: string;
  partialClaimsCount?: number;
  status: "running" | "done" | "error";
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  resultMessage?: string;
  error?: string;
}

const FAVICON_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">',
  "  <defs>",
  '    <linearGradient id="shBg" x1="0" y1="0" x2="1" y2="1">',
  '      <stop offset="0%" stop-color="#0b1020"/>',
  '      <stop offset="100%" stop-color="#172038"/>',
  "    </linearGradient>",
  '    <radialGradient id="shGlow" cx="50%" cy="45%" r="55%">',
  '      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28"/>',
  '      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>',
  "    </radialGradient>",
  '    <linearGradient id="shTop" x1="0" y1="0" x2="1" y2="1">',
  '      <stop offset="0%" stop-color="#f8fafc"/>',
  '      <stop offset="100%" stop-color="#7dd3fc"/>',
  "    </linearGradient>",
  '    <linearGradient id="shBot" x1="0" y1="0" x2="1" y2="1">',
  '      <stop offset="0%" stop-color="#818cf8"/>',
  '      <stop offset="100%" stop-color="#2dd4bf"/>',
  "    </linearGradient>",
  "  </defs>",
  '  <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#shBg)" stroke="#94a3b8" stroke-opacity="0.26" stroke-width="1.5"/>',
  '  <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#shGlow)"/>',
  '  <path d="M18 22C18 16.5 22.5 13 29 13H45C46.7 13 47.6 15 46.4 16.2L39.6 23H28.5C26.6 23 25.5 24 25.5 25.4C25.5 26.8 26.7 27.6 29.2 28.1L35.4 29.3L27.5 34.4L24.8 33.8C20.2 32.8 18 29.5 18 25.2V22Z" fill="url(#shTop)"/>',
  '  <path d="M46 42C46 47.5 41.5 51 35 51H19C17.3 51 16.4 49 17.6 47.8L24.4 41H35.5C37.4 41 38.5 40 38.5 38.6C38.5 37.2 37.3 36.4 34.8 35.9L28.6 34.7L36.5 29.6L39.2 30.2C43.8 31.2 46 34.5 46 38.8V42Z" fill="url(#shBot)"/>',
  '  <path d="M32 24.5C32.4 28.4 35.6 31.6 39.5 32C35.6 32.4 32.4 35.6 32 39.5C31.6 35.6 28.4 32.4 24.5 32C28.4 31.6 31.6 28.4 32 24.5Z" fill="#ffffff"/>',
  "</svg>",
].join("\n");

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, "Dữ liệu gửi lên vượt quá giới hạn 1MB.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Dữ liệu JSON gửi lên không hợp lệ.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Thân yêu cầu JSON phải là một đối tượng ({ ... }).");
  }
  return parsed as Record<string, unknown>;
}

function parseMode(raw: unknown): RunMode {
  return raw === "live" ? "live" : "mock";
}

function getRunOutputDir(outputBaseDir: string, runId: string): string {
  const safeId = assertSafeRunId(runId);
  return assertPathWithinBaseDir(safeId, outputBaseDir);
}

function readExportedFilesIfPresent(outDir: string): Record<string, string> | null {
  const names = ["script.md", "evidence.md", "youtube-metadata.md", "run-report.json"];
  if (!names.every((n) => fs.existsSync(path.join(outDir, n)))) {
    return null;
  }
  const files: Record<string, string> = {};
  for (const n of names) {
    files[n] = fs.readFileSync(path.join(outDir, n), "utf8");
  }
  return files;
}

function contentTypeForImage(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function humanizeError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("vượt quá thời gian chờ") || lower.includes("timeout") || lower.includes("abort")) {
    return "Mô hình phản hồi lâu hơn dự kiến. Bạn hãy bấm Thử lại hoặc chuyển sang chế độ Mock để kiểm thử nhanh.";
  }
  if (lower.includes("http 403") || lower.includes("forbidden")) {
    return "API key hiện tại chưa có quyền dùng tên model này. Hãy mở Cài đặt → Quét model khả dụng rồi lưu lại.";
  }
  if (lower.includes("http 401") || lower.includes("unauthorized")) {
    return "API key chưa hợp lệ hoặc đã hết hạn. Hãy kiểm tra lại trong phần Cài đặt.";
  }
  if (lower.includes("http 429") || lower.includes("rate limit")) {
    return "Hệ thống API đang bận tạm thời. Vui lòng đợi vài giây rồi thử lại.";
  }
  if (lower.includes("thiếu biến môi trường")) {
    return "Chưa cấu hình đủ API key cho chế độ Live. Bạn có thể điền key trong phần Cài đặt hoặc dùng chế độ Mock.";
  }
  return raw.replace(/\s*\(request id:[^)]+\)/gi, "").trim();
}

function describeRunMilestone(snap: RunSnapshot): string {
  switch (snap.status) {
    case "AWAITING_BRIEF_ANGLE":
      return "Mình cần thêm **góc nhìn riêng của bạn** để kịch bản có dấu ấn cá nhân hơn. Hãy bổ sung trong khung Canvas bên phải nhé.";
    case "AWAITING_OUTLINE_APPROVAL":
      return `Mình đã tổng hợp **${snap.sources.length} nguồn** và hoàn thiện **Dàn ý phiên bản ${snap.outline?.version ?? 1}** gồm ${snap.outline?.scenes.length ?? 0} cảnh. Bạn xem qua ở khung Canvas bên phải rồi bấm **Duyệt dàn ý** khi ưng ý nhé.`;
    case "AWAITING_FINAL_APPROVAL": {
      const warnCount = snap.report?.warnings.length ?? 0;
      return warnCount > 0
        ? `Đã viết xong **Bản nháp ${snap.draft?.version ?? 1}** và đối chiếu bằng chứng: phát hiện **${warnCount} điểm cần bạn xem lại** trước khi duyệt cuối. Mở tab **Bằng chứng** ở Canvas bên phải để xem chi tiết.`
        : `Đã viết xong **Bản nháp ${snap.draft?.version ?? 1}** và kiểm chứng đạt chuẩn, không còn cảnh báo nào. Bạn có thể duyệt cuối và xuất tài liệu ngay ở Canvas bên phải.`;
    }
    case "NEEDS_REPAIR":
      return `Bước xử lý chưa hoàn tất: ${humanizeError(snap.repairState?.reason ?? "Cần thử chạy lại.")}`;
    case "FINAL_APPROVED":
      return `Bạn đã duyệt cuối thành công cho **Bản nháp ${snap.draft?.version}**. Sang tab **Xuất file** ở Canvas để tải trọn bộ 4 tài liệu và ảnh minh họa.`;
    case "EXPORTED":
      return "Đã xuất xong trọn bộ 4 tài liệu bàn giao (kịch bản, bảng bằng chứng, metadata YouTube và báo cáo). Bạn có thể xem hoặc sao chép ngay ở khung Canvas.";
    default:
      return "Đã cập nhật trạng thái phiên làm việc.";
  }
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "::" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  if (
    /^0\./.test(h) ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
  ) {
    return true;
  }
  const match172 = h.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(fc|fd|fe80|::ffff:)/i.test(h)) return true;
  return false;
}

function assertSafeApiBaseUrl(rawUrl: string, fieldName: string): string {
  const trimmed = rawUrl.trim();
  if (/[\r\n\0]/.test(trimmed)) {
    throw new HttpError(400, `${fieldName} chứa ký tự không hợp lệ.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, `${fieldName} không phải là URL hợp lệ.`);
  }
  if (parsed.protocol !== "https:") {
    throw new HttpError(400, `${fieldName} bắt buộc sử dụng giao thức https://.`);
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, `${fieldName} không được chứa thông tin đăng nhập (user:pass@).`);
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new HttpError(400, `${fieldName} không được trỏ tới địa chỉ nội bộ/localhost.`);
  }
  return trimmed.replace(/\/+$/, "");
}

function assertSafeNineRouterUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (/[\r\n\0]/.test(trimmed)) {
    throw new HttpError(400, "NINEROUTER_URL chứa ký tự không hợp lệ.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, "NINEROUTER_URL không phải là URL hợp lệ.");
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, "NINEROUTER_URL không được chứa thông tin đăng nhập (user:pass@).");
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "http:" && LOCAL_HOSTNAMES.has(host)) {
    return trimmed.replace(/\/+$/, "");
  }
  if (parsed.protocol === "https:" && !isPrivateOrLocalHostname(host)) {
    return trimmed.replace(/\/+$/, "");
  }
  throw new HttpError(
    400,
    "NINEROUTER_URL chỉ cho phép http://localhost (hoặc 127.0.0.1 / [::1]) hoặc https:// công khai.",
  );
}

function serializeEnvValue(val: string): string {
  if (/[\s#"']/.test(val)) {
    return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return val;
}

function writeLocalDotEnv(
  envFilePath: string,
  updates: Record<string, string>,
  clearKeys: string[] = [],
): void {
  const existing = loadDotEnvFile(envFilePath);
  const merged: Record<string, string> = { ...existing };
  for (const k of clearKeys) {
    delete merged[k];
  }
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) {
      if (/[\r\n\0]/.test(v)) {
        throw new HttpError(400, `Giá trị của ${k} không được chứa ký tự xuống dòng.`);
      }
      merged[k] = v.trim();
    }
  }
  const orderedKeys = [
    "MODEL_API_KEY",
    "MODEL_NAME",
    "MODEL_BASE_URL",
    "MODEL_TIMEOUT_MS",
    "SEARCH_API_KEY",
    "SEARCH_BASE_URL",
    "SEARCH_TIMEOUT_MS",
    "IMAGE_PROVIDER",
    "VIDEO_SCENE_PROVIDER",
    "TTS_PROVIDER",
    "COMFYUI_URL",
    "GEMINI_API_KEY",
    "GEMINI_IMAGE_MODEL",
    "GEMINI_BASE_URL",
    "GEMINI_TIMEOUT_MS",
    "NINEROUTER_URL",
    "NINEROUTER_API_KEY",
    "NINEROUTER_IMAGE_MODEL",
    "NINEROUTER_TTS_MODEL",
    "NINEROUTER_TIMEOUT_MS",
    "FFMPEG_BIN",
    "FFPROBE_BIN",
    "RUNS_DIR",
  ];
  const lines: string[] = [];
  for (const k of orderedKeys) {
    if (merged[k] !== undefined) {
      lines.push(`${k}=${serializeEnvValue(merged[k])}`);
    }
  }
  for (const [k, v] of Object.entries(merged)) {
    if (!orderedKeys.includes(k)) {
      lines.push(`${k}=${serializeEnvValue(v)}`);
    }
  }
  writeFileAtomic(envFilePath, lines.join("\n") + "\n");
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const STRICT_LOCAL_HOST_REGEX = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

function extractHostPort(hostHeader: string | undefined): string {
  if (!hostHeader) return "";
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const idx = trimmed.indexOf("]:");
    return idx >= 0 ? trimmed.slice(idx + 2) : "";
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : "";
}

function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return STRICT_LOCAL_HOST_REGEX.test(hostHeader.trim().toLowerCase());
}

function isAllowedLocalUrlHeader(
  urlHeader: string | undefined,
  reqHostHeader?: string,
): boolean {
  if (!urlHeader) return true;
  try {
    const parsed = new URL(urlHeader);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (!LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) return false;
    const expectedPort = extractHostPort(reqHostHeader);
    if (expectedPort && parsed.port !== expectedPort) return false;
    return true;
  } catch {
    return false;
  }
}

export function createHarnessWebServer(options: WebServerOptions = {}): http.Server {
  const baseDir = options.baseDir ?? process.cwd();
  const runsDir = path.resolve(baseDir, options.runsDir ?? "runs");
  const outputBaseDir = path.resolve(
    baseDir,
    options.outputBaseDir ?? path.join("output", "web-runs"),
  );
  const envFilePath = options.envFilePath ?? path.resolve(baseDir, ".env");
  const clubsFilePath = resolveClubsFilePath(baseDir, options.clubsFilePath);
  const customSourcesPath = options.clubsFilePath;
  const store = new RunStore(runsDir);
  const convStore = new WebConversationStore(runsDir);
  const checkpointStore = new TaskCheckpointStore(runsDir);
  const legacyChatSessions = new Map<string, DeepSeekBriefChatSession>();
  const jobs = new Map<string, BackgroundJob>();
  let jobSeq = 0;

  const findConvIdForRun = (runId: string): string | undefined =>
    convStore.list().find((c) => c.runId === runId)?.id;

  const findRunningJobFor = (convId?: string, runId?: string): BackgroundJob | undefined => {
    for (const job of jobs.values()) {
      if (job.status !== "running") continue;
      if (convId && job.convId === convId) return job;
      if (runId && job.runId === runId) return job;
    }
    return undefined;
  };

  const pruneOldJobs = () => {
    while (jobs.size > MAX_TRACKED_JOBS) {
      let oldestCompletedId: string | undefined;
      for (const [id, j] of jobs.entries()) {
        if (j.status !== "running") {
          oldestCompletedId = id;
          break;
        }
      }
      if (!oldestCompletedId) break;
      jobs.delete(oldestCompletedId);
    }
  };

  const enqueueBackgroundJob = (input: {
    convId?: string;
    runId?: string;
    kind: string;
    title: string;
    stage: string;
    work: (controls: {
      setStage: (stage: string, stepIndex?: number, totalSteps?: number) => void;
      setRunId: (runId: string) => void;
      attachModel: (model: ModelAdapter) => void;
    }) => Promise<string>;
  }): BackgroundJob => {
    const existingRunning = findRunningJobFor(input.convId, input.runId);
    if (existingRunning) {
      throw new HttpError(
        409,
        `Phiên này đang chạy ngầm (${existingRunning.stage}). Vui lòng đợi hoàn tất.`,
      );
    }
    const now = new Date().toISOString();
    const id = `job-${Date.now()}-${++jobSeq}`;
    const job: BackgroundJob = {
      id,
      convId: input.convId,
      runId: input.runId,
      kind: input.kind,
      title: input.title,
      stage: input.stage,
      status: "running",
      startedAt: now,
      updatedAt: now,
    };
    jobs.set(id, job);
    pruneOldJobs();

    const handleModelProgress = (ev: ModelProgressEvent) => {
      job.stage = ev.stage;
      job.stepIndex = ev.stepIndex;
      job.totalSteps = ev.totalSteps;
      if (ev.tasks) {
        job.tasks = ev.tasks;
      }
      if (ev.completedScene) {
        const list = job.partialScenes ?? [];
        const existingIdx = list.findIndex((s) => s.sceneId === ev.completedScene?.sceneId);
        if (existingIdx >= 0) {
          list[existingIdx] = ev.completedScene;
        } else {
          list.push(ev.completedScene);
        }
        job.partialScenes = list;
      }
      if (ev.partialTitle) job.partialTitle = ev.partialTitle;
      if (ev.partialDescription) job.partialDescription = ev.partialDescription;
      if (typeof ev.partialClaimsCount === "number") job.partialClaimsCount = ev.partialClaimsCount;
      job.updatedAt = new Date().toISOString();
    };

    void (async () => {
      try {
        const resultMessage = await input.work({
          setStage: (stage: string, stepIndex?: number, totalSteps?: number) => {
            job.stage = stage;
            if (typeof stepIndex === "number") job.stepIndex = stepIndex;
            if (typeof totalSteps === "number") job.totalSteps = totalSteps;
            job.updatedAt = new Date().toISOString();
          },
          setRunId: (runId: string) => {
            job.runId = runId;
            job.updatedAt = new Date().toISOString();
          },
          attachModel: (model: ModelAdapter) => {
            model.setProgressListener?.(handleModelProgress);
            if (job.runId) {
              model.setCheckpointContext?.(checkpointStore, job.runId);
            }
          },
        });
        const doneAt = new Date().toISOString();
        job.status = "done";
        job.stage = "Hoàn tất";
        job.resultMessage = resultMessage;
        job.updatedAt = doneAt;
        job.finishedAt = doneAt;
      } catch (err) {
        const failAt = new Date().toISOString();
        const raw = err instanceof Error ? err.message : String(err);
        job.status = "error";
        job.stage = "Thất bại";
        job.error = humanizeError(raw);
        job.updatedAt = failAt;
        job.finishedAt = failAt;
      }
    })();

    return job;
  };

  const buildWorkflow = (
    mode: RunMode,
    reqs: {
      requireModel?: boolean;
      requireSearch?: boolean;
      requireGemini?: boolean;
      requireImage?: boolean;
      allowMockSearchFallback?: boolean;
    } = {},
  ) => {
    const config = loadConfig({ mode, runsDir, envFilePath, preferFileEnv: true });
    const fallbackSearch =
      mode === "live" &&
      Boolean(reqs.allowMockSearchFallback) &&
      !isConfiguredSecret(config.searchApiKey);

    assertLiveEnvReady(config, {
      requireModel: reqs.requireModel,
      requireSearch: fallbackSearch ? false : reqs.requireSearch,
      requireImage: reqs.requireImage ?? reqs.requireGemini,
    });
    const model = createModelAdapter(config);
    const search = fallbackSearch ? new MockSearchAdapter() : createSearchAdapter(config);
    const imageAdapter = createImageAdapter(config);
    return {
      config,
      model,
      usedMockSearchFallback: fallbackSearch,
      workflow: new ScriptHarnessWorkflow({
        store,
        model,
        search,
        imageAdapter,
        baseDir,
      }),
    };
  };

  const buildConversationPayload = (conv: WebConversation) => {
    let snapshot: RunSnapshot | null = null;
    let historyText = "";
    let exportedFiles: Record<string, string> | null = null;
    let videoManifest = null;
    let checkpoint = null;
    if (conv.runId) {
      try {
        if (store.exists(conv.runId)) {
          snapshot = store.load(conv.runId);
          historyText = formatRunVersionHistory(snapshot);
          exportedFiles = readExportedFilesIfPresent(getRunOutputDir(outputBaseDir, conv.runId));
          videoManifest = readPublishedVideoManifest(outputBaseDir, snapshot);
          checkpoint = checkpointStore.load(conv.runId);
        }
      } catch {
        // Corrupt run snapshot must not brick the conversation view
        snapshot = null;
      }
    }
    return { conversation: conv, snapshot, historyText, exportedFiles, videoManifest, checkpoint };
  };

  const syncConversationForRun = async (
    runId: string,
    snapshot: RunSnapshot,
    customMessage?: string,
  ) => {
    await convStore.withLock(() => {
      const linked = convStore.list().find((c) => c.runId === runId);
      if (!linked) return;
      convStore.appendMessage(
        linked,
        "assistant",
        customMessage ?? describeRunMilestone(snapshot),
        "run_update",
      );
    });
  };

  return http.createServer(async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(res, 400, { error: "Đường dẫn yêu cầu không hợp lệ." });
        return;
      }
      const pathname = parsedUrl.pathname;

      // 1. DNS Rebinding guard: allow ONLY strict localhost / 127.0.0.1 / [::1] Host headers
      if (!isAllowedLocalHost(req.headers.host)) {
        sendJson(res, 403, { error: "Host header không hợp lệ (chỉ cho phép truy cập cục bộ localhost/127.0.0.1)." });
        return;
      }

      // 2. CSRF guard on state-changing requests: verify same-port local Origin/Referer and exact JSON MIME
      if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
        if (req.headers.origin && !isAllowedLocalUrlHeader(req.headers.origin, req.headers.host)) {
          sendJson(res, 403, { error: "Origin không được phép truy cập Local Web Studio." });
          return;
        }
        if (
          !req.headers.origin &&
          req.headers.referer &&
          !isAllowedLocalUrlHeader(req.headers.referer, req.headers.host)
        ) {
          sendJson(res, 403, { error: "Referer không được phép truy cập Local Web Studio." });
          return;
        }
        if (method !== "DELETE") {
          const rawCt = String(req.headers["content-type"] ?? "").toLowerCase();
          const mimeEssence = rawCt.split(";")[0].trim();
          if (mimeEssence !== "application/json") {
            sendJson(res, 415, { error: "Yêu cầu bắt buộc Content-Type: application/json." });
            return;
          }
        }
      }

      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.readFileSync(UI_HTML_PATH, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "X-Frame-Options": "DENY",
          "Content-Security-Policy": "frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        });
        res.end(html);
        return;
      }

      if (method === "GET" && (pathname === "/favicon.svg" || pathname === "/favicon.ico")) {
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(FAVICON_SVG);
        return;
      }

      if (method === "GET" && pathname === "/api/jobs") {
        const list = [...jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        sendJson(res, 200, list);
        return;
      }

      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
      if (method === "GET" && jobMatch) {
        const jobId = decodeURIComponent(jobMatch[1]);
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, { error: "Không tìm thấy tác vụ chạy ngầm." });
          return;
        }
        sendJson(res, 200, job);
        return;
      }

      // Doctor diagnostics
      if (method === "GET" && pathname === "/api/doctor") {
        const report = runDoctorDiagnostics({ baseDir, envFilePath, preferFileEnv: true });
        sendJson(res, 200, { ...report, formatted: formatDoctorReport(report) });
        return;
      }

      // Settings (strictly masked, never returns raw secret values!)
      if (method === "GET" && pathname === "/api/settings") {
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
        const doctor = runDoctorDiagnostics({ baseDir, envFilePath, preferFileEnv: true });
        sendJson(res, 200, {
          modelName: cfg.modelName,
          modelBaseUrl: cfg.modelBaseUrl,
          modelKeyStatus: maskSecretStatus(cfg.modelApiKey),
          hasModelKey: isConfiguredSecret(cfg.modelApiKey),
          searchBaseUrl: cfg.searchBaseUrl,
          searchKeyStatus: maskSecretStatus(cfg.searchApiKey),
          hasSearchKey: isConfiguredSecret(cfg.searchApiKey),
          imageProvider: cfg.imageProvider,
          videoSceneProvider: cfg.videoSceneProvider,
          ttsProvider: cfg.ttsProvider,
          comfyUiUrl: cfg.comfyUiUrl,
          geminiImageModel: cfg.geminiImageModel,
          geminiBaseUrl: cfg.geminiBaseUrl,
          geminiKeyStatus: maskSecretStatus(cfg.geminiApiKey),
          hasGeminiKey: isConfiguredSecret(cfg.geminiApiKey),
          nineRouterUrl: cfg.nineRouterUrl,
          nineRouterImageModel: cfg.nineRouterImageModel,
          nineRouterTtsModel: cfg.nineRouterTtsModel,
          nineRouterKeyStatus: maskSecretStatus(cfg.nineRouterApiKey),
          hasNineRouterKey: isConfiguredSecret(cfg.nineRouterApiKey),
          doctor: { ...doctor, formatted: formatDoctorReport(doctor) },
        });
        return;
      }

      if (method === "POST" && pathname === "/api/settings") {
        const body = await readJsonBody(req);
        const currentCfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
        const updates: Record<string, string> = {};
        const allowList = [
          "MODEL_API_KEY",
          "MODEL_NAME",
          "MODEL_BASE_URL",
          "SEARCH_API_KEY",
          "SEARCH_BASE_URL",
          "IMAGE_PROVIDER",
          "VIDEO_SCENE_PROVIDER",
          "TTS_PROVIDER",
          "COMFYUI_URL",
          "GEMINI_API_KEY",
          "GEMINI_IMAGE_MODEL",
          "GEMINI_BASE_URL",
          "NINEROUTER_URL",
          "NINEROUTER_API_KEY",
          "NINEROUTER_IMAGE_MODEL",
          "NINEROUTER_TTS_MODEL",
        ];
        const urlFields = new Set(["MODEL_BASE_URL", "SEARCH_BASE_URL", "GEMINI_BASE_URL"]);
        const providerChoices: Record<string, string[]> = {
          IMAGE_PROVIDER: ["gemini", "9router", "comfyui"],
          VIDEO_SCENE_PROVIDER: ["still", "comfyui", "python"],
          TTS_PROVIDER: ["9router", "windows"],
        };
        const modelNameFields = new Set([
          "MODEL_NAME",
          "GEMINI_IMAGE_MODEL",
          "NINEROUTER_IMAGE_MODEL",
          "NINEROUTER_TTS_MODEL",
        ]);

        for (const key of allowList) {
          const val = body[key];
          if (typeof val !== "string") continue;
          const trimmed = val.trim();
          if (trimmed.length === 0) continue;
          if (/[\r\n\0]/.test(val)) {
            throw new HttpError(400, `Trường ${key} không được chứa ký tự xuống dòng hoặc null.`);
          }
          const choices = providerChoices[key];
          if (choices) {
            const norm = trimmed.toLowerCase();
            if (!choices.includes(norm)) {
              throw new HttpError(400, `${key} chỉ chấp nhận ${choices.join(", ")}.`);
            }
            updates[key] = norm;
          } else if (key === "COMFYUI_URL") {
            try {
              updates[key] = normalizeComfyUiUrl(trimmed);
            } catch (error) {
              throw new HttpError(400, (error as Error).message);
            }
          } else if (key === "NINEROUTER_URL") {
            updates[key] = assertSafeNineRouterUrl(trimmed);
          } else if (urlFields.has(key)) {
            updates[key] = assertSafeApiBaseUrl(trimmed, key);
          } else if (modelNameFields.has(key)) {
            if (!/^[a-zA-Z0-9._:/-]{1,120}$/.test(trimmed)) {
              throw new HttpError(400, `Tên model ${key} chứa ký tự không hợp lệ.`);
            }
            updates[key] = trimmed;
          } else {
            updates[key] = trimmed;
          }
        }

        // Prevent SSRF key exfiltration: changing any API base URL host requires re-entering its paired API key
        const hostChangeGuards: Array<{
          urlKey: "MODEL_BASE_URL" | "SEARCH_BASE_URL" | "GEMINI_BASE_URL" | "NINEROUTER_URL";
          apiKeyField: "MODEL_API_KEY" | "SEARCH_API_KEY" | "GEMINI_API_KEY" | "NINEROUTER_API_KEY";
          currentUrl: string;
          currentKey: string;
        }> = [
          {
            urlKey: "MODEL_BASE_URL",
            apiKeyField: "MODEL_API_KEY",
            currentUrl: currentCfg.modelBaseUrl,
            currentKey: currentCfg.modelApiKey,
          },
          {
            urlKey: "SEARCH_BASE_URL",
            apiKeyField: "SEARCH_API_KEY",
            currentUrl: currentCfg.searchBaseUrl,
            currentKey: currentCfg.searchApiKey,
          },
          {
            urlKey: "GEMINI_BASE_URL",
            apiKeyField: "GEMINI_API_KEY",
            currentUrl: currentCfg.geminiBaseUrl,
            currentKey: currentCfg.geminiApiKey,
          },
          {
            urlKey: "NINEROUTER_URL",
            apiKeyField: "NINEROUTER_API_KEY",
            currentUrl: currentCfg.nineRouterUrl,
            currentKey: currentCfg.nineRouterApiKey,
          },
        ];
        for (const guard of hostChangeGuards) {
          const nextUrl = updates[guard.urlKey];
          if (!nextUrl || updates[guard.apiKeyField] || !isConfiguredSecret(guard.currentKey)) {
            continue;
          }
          let oldHost = "";
          let newHost = "";
          try {
            oldHost = new URL(guard.currentUrl).host.toLowerCase();
            newHost = new URL(nextUrl).host.toLowerCase();
          } catch {
            // ignore
          }
          if (oldHost && newHost && oldHost !== newHost) {
            throw new HttpError(
              400,
              `Khi đổi ${guard.urlKey} sang máy chủ khác, vui lòng nhập lại ${guard.apiKeyField} để bảo vệ khóa API cũ.`,
            );
          }
        }

        const clearKeys = Array.isArray(body.clearKeys)
          ? body.clearKeys.filter((k): k is string => typeof k === "string" && allowList.includes(k))
          : [];

        await convStore.withLock(() => {
          writeLocalDotEnv(envFilePath, updates, clearKeys);
        });
        legacyChatSessions.clear();

        const doctor = runDoctorDiagnostics({ baseDir, envFilePath, preferFileEnv: true });
        sendJson(res, 200, {
          saved: true,
          message: "Đã lưu cấu hình vào file .env cục bộ (được .gitignore bảo vệ, không đẩy lên GitHub).",
          doctor: { ...doctor, formatted: formatDoctorReport(doctor) },
        });
        return;
      }

      if (method === "POST" && pathname === "/api/settings/models") {
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
        assertLiveEnvReady(cfg, { requireSearch: false });
        const safeBase = assertSafeApiBaseUrl(cfg.modelBaseUrl, "MODEL_BASE_URL");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(cfg.modelTimeoutMs, 30_000));
        try {
          const resp = await fetch(`${safeBase}/models`, {
            headers: { Authorization: `Bearer ${cfg.modelApiKey}` },
            signal: controller.signal,
          });
          if (!resp.ok) {
            const text = redactSecret(await resp.text().catch(() => ""), cfg.modelApiKey);
            throw new HttpError(502, `Không lấy được danh sách model (HTTP ${resp.status}): ${text.slice(0, 180)}`);
          }
          const data = (await resp.json()) as { data?: Array<{ id?: string }> };
          const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
          sendJson(res, 200, { models });
        } finally {
          clearTimeout(timer);
        }
        return;
      }

      if (method === "POST" && pathname === "/api/settings/test-deepseek") {
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
        assertLiveEnvReady(cfg, { requireSearch: false });
        assertSafeApiBaseUrl(cfg.modelBaseUrl, "MODEL_BASE_URL");
        const startedAt = Date.now();
        const model = createModelAdapter(cfg);
        const out = await model.generate("chat_brief", {
          history: [{ role: "user", content: "Chào DeepSeek, kiểm tra kết nối ngắn gọn." }],
          currentDraftBrief: {},
        });
        sendJson(res, 200, {
          ok: true,
          latencyMs: Date.now() - startedAt,
          modelName: cfg.modelName,
          baseUrl: cfg.modelBaseUrl,
          sampleReply: (out as { reply?: string })?.reply ?? "Kết nối thành công!",
        });
        return;
      }

      // Fixture presets
      if (method === "GET" && pathname === "/api/fixtures/demo") {
        sendJson(res, 200, readJsonFile(path.resolve(baseDir, "fixtures/brief.json")));
        return;
      }
      if (method === "GET" && pathname === "/api/fixtures/missing-angle") {
        sendJson(res, 200, readJsonFile(path.resolve(baseDir, "fixtures/brief-missing-angle.json")));
        return;
      }

      // Upload .txt/.md file or pasted text for Brief reference docs / previous scripts
      if (method === "POST" && pathname === "/api/uploads/text") {
        const body = await readJsonBody(req);
        const category = body.category === "previous" ? "previous" : body.category === "reference" ? "reference" : null;
        if (!category) {
          throw new HttpError(400, "Loại tài liệu không hợp lệ (chỉ chấp nhận reference hoặc previous).");
        }
        const content = typeof body.content === "string" ? body.content.trim() : "";
        if (!content) {
          throw new HttpError(400, "Nội dung tài liệu không được để trống.");
        }
        const byteLen = Buffer.byteLength(content, "utf8");
        if (byteLen > 512 * 1024) {
          throw new HttpError(413, "Tài liệu vượt quá giới hạn 512KB.");
        }
        const rawName = typeof body.fileName === "string" ? path.basename(body.fileName.trim()) : "";
        const fallbackBase = category === "previous" ? "kich-ban-cu" : "tai-lieu-noi-bo";
        const ext = /\.(txt|md)$/i.test(rawName) ? path.extname(rawName).toLowerCase() : ".md";
        const stem = (rawName ? rawName.replace(/\.[^.]+$/, "") : fallbackBase)
          .normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-zA-Z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 60) || fallbackBase;
        const storedFileName = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${stem}${ext}`;
        const uploadsDir = path.resolve(baseDir, "runs", "_uploads", category);
        ensureDir(uploadsDir);
        const targetPath = assertPathWithinBaseDir(storedFileName, uploadsDir);
        writeFileAtomic(targetPath, content + "\n");
        const relPath = path.relative(path.resolve(baseDir), targetPath).replace(/\\/g, "/");
        sendJson(res, 201, {
          path: relPath,
          displayName: rawName || `${stem}${ext}`,
          bytes: byteLen,
        });
        return;
      }

      // =================================================================
      // Conversation Management API (ChatGPT / Gemini Web experience)
      // =================================================================
      if (method === "GET" && pathname === "/api/conversations") {
        const list = convStore.list().map((c) => {
          let snap: RunSnapshot | null = null;
          if (c.runId) {
            try {
              if (store.exists(c.runId)) snap = store.load(c.runId);
            } catch {
              snap = null;
            }
          }
          return {
            id: c.id,
            title: c.title,
            mode: c.mode,
            pinned: c.pinned,
            pinnedAt: c.pinnedAt,
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
            messageCount: c.messages.length,
            briefReady: c.briefReady,
            runId: c.runId,
            runStatus: snap?.status ?? null,
            draftVersion: snap?.draft?.version ?? 0,
            reportVersion: snap?.report?.reportVersion ?? 0,
          };
        });
        sendJson(res, 200, list);
        return;
      }

      if (method === "POST" && pathname === "/api/conversations") {
        const body = await readJsonBody(req);
        const mode = parseMode(body.mode);
        const title = typeof body.title === "string" ? body.title : undefined;
        const conv = await convStore.withLock(() => convStore.create({ mode, title }));
        sendJson(res, 201, buildConversationPayload(conv));
        return;
      }

      const convMatch = pathname.match(/^\/api\/conversations\/([^/]+)(?:\/([^/]+))?$/);
      if (convMatch) {
        const convId = decodeURIComponent(convMatch[1]);
        const action = convMatch[2];

        if (method === "GET" && !action) {
          const conv = convStore.get(convId);
          if (!conv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          sendJson(res, 200, buildConversationPayload(conv));
          return;
        }

        if (method === "PATCH" && !action) {
          const body = await readJsonBody(req);
          const conv = await convStore.withLock(() => {
            let current = convStore.get(convId);
            if (!current) return null;
            if (typeof body.title === "string") {
              current = convStore.rename(convId, body.title);
            }
            if (typeof body.pinned === "boolean") {
              current = convStore.setPinned(convId, body.pinned);
            }
            if (body.bump === true) {
              current = convStore.bumpToTop(convId);
            }
            if (body.mode === "mock" || body.mode === "live") {
              current =
                convStore.updateIfExists(convId, (c) => {
                  c.mode = body.mode as RunMode;
                }) ?? current;
            }
            return current;
          });
          if (!conv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          sendJson(res, 200, buildConversationPayload(conv));
          return;
        }

        if (method === "DELETE" && !action) {
          const deleted = await convStore.withLock(() => convStore.delete(convId));
          if (!deleted) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện để xóa." });
            return;
          }
          sendJson(res, 200, { deleted: true, id: convId });
          return;
        }

        if (method === "POST" && action === "messages") {
          const body = await readJsonBody(req);
          const initialConv = convStore.get(convId);
          if (!initialConv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          const content = String(body.content ?? "").trim();
          if (!content) {
            sendJson(res, 400, { error: "Nội dung tin nhắn không được để trống." });
            return;
          }
          const mode = parseMode(body.mode ?? initialConv.mode);
          const runInBackground = body.background === true;
          // Validate env/model BEFORE mutating conversation so failed calls leave zero orphan user turns
          const { model } = buildWorkflow(mode, { requireSearch: false });

          const executeMessageTurn = async (): Promise<WebConversation | null> => {
            const latestBefore = convStore.get(convId);
            if (!latestBefore) return null;
            const historyForModel = [
              ...latestBefore.messages
                .filter((m) => (m.role === "user" || m.role === "assistant") && !m.cardType)
                .map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
              { role: "user" as const, content },
            ].slice(-24);

            const rawReply = await model.generate("chat_brief", {
              history: historyForModel,
              currentDraftBrief: latestBefore.draftBrief,
            });
            const parsedReply = z
              .object({
                reply: z.string().trim().min(1),
                ready: z.boolean(),
                brief: z.record(z.string(), z.unknown()),
              })
              .parse(rawReply);

            const safePatch = sanitizeChatBriefPatch(parsedReply.brief);

            // Atomically reload & commit both turns only if conversation still exists (never resurrects deleted chat)
            return convStore.withLock(() => {
              const latest = convStore.get(convId);
              if (!latest) return null;
              const mergedBrief = { ...latest.draftBrief, ...safePatch };
              const briefCheck = CreatorBriefSchema.safeParse(mergedBrief);
              const hasAngle = Boolean(
                briefCheck.success &&
                  briefCheck.data.creatorAngle &&
                  briefCheck.data.creatorAngle.trim().length >= 5,
              );
              const isReady = parsedReply.ready && briefCheck.success && hasAngle;
              const replyText =
                parsedReply.ready && !isReady
                  ? `${parsedReply.reply}\n\n(Lưu ý: Brief còn thiếu trường bắt buộc hoặc góc nhìn creator chưa đủ 5 ký tự — hãy bổ sung thêm nhé.)`
                  : parsedReply.reply;

              return convStore.updateIfExists(convId, (c) => {
                const now = new Date().toISOString();
                c.mode = mode;
                c.messages.push(
                  {
                    id: `msg-${Date.now()}-u`,
                    role: "user",
                    content,
                    timestamp: now,
                  },
                  {
                    id: `msg-${Date.now()}-a`,
                    role: "assistant",
                    content: replyText,
                    timestamp: new Date().toISOString(),
                    cardType: isReady ? "brief_ready" : undefined,
                  },
                );
                c.draftBrief = mergedBrief;
                c.briefReady = isReady;
                c.finalBrief = isReady && briefCheck.success ? briefCheck.data : undefined;
                if (c.title === "Cuộc trò chuyện mới") {
                  const candidate =
                    (typeof safePatch.topic === "string" && safePatch.topic) || content;
                  c.title = candidate.slice(0, 80);
                }
                c.updatedAt = new Date().toISOString();
              });
            });
          };

          if (runInBackground) {
            const job = enqueueBackgroundJob({
              convId,
              runId: initialConv.runId ?? undefined,
              kind: "chat_message",
              title: initialConv.title === "Cuộc trò chuyện mới" ? content.slice(0, 60) : initialConv.title,
              stage: "Đang xử lý hội thoại với DeepSeek...",
              work: async () => {
                const updated = await executeMessageTurn();
                if (!updated) {
                  throw new Error("Cuộc trò chuyện đã bị xóa trong lúc đang xử lý.");
                }
                return updated.briefReady
                  ? "Brief đã đủ thông tin — bạn có thể bắt đầu lập dàn ý!"
                  : "DeepSeek đã phản hồi xong.";
              },
            });
            sendJson(res, 202, { accepted: true, job, pendingUserMessage: content });
            return;
          }

          const updatedConv = await executeMessageTurn();
          if (!updatedConv) {
            sendJson(res, 404, { error: "Cuộc trò chuyện đã bị xóa trong lúc đang xử lý." });
            return;
          }
          sendJson(res, 200, buildConversationPayload(updatedConv));
          return;
        }

        if (method === "POST" && action === "start-run") {
          const body = await readJsonBody(req);
          const initialConv = convStore.get(convId);
          if (!initialConv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          const mode = parseMode(body.mode ?? initialConv.mode);
          const allowMockSearchFallback = Boolean(body.allowMockSearchFallback);
          const runInBackground = body.background === true;
          const rawSelection = body.newsSelection ?? body.clubNewsSelection;
          const rawItems = body.newsItems ?? body.clubPosts;
          if (rawSelection !== undefined && rawItems !== undefined) {
            throw new HttpError(400, "Chỉ được truyền một nguồn tin: newsSelection hoặc newsItems.");
          }
          const clubPosts: ClubPost[] | undefined = rawSelection
            ? resolveClubNewsSelection(
                path.join(runsDir, "_club-news"),
                ClubNewsSelectionInputSchema.parse(rawSelection),
              )
            : rawItems !== undefined
              ? ClubPostsSelectionArraySchema.parse(rawItems)
              : undefined;
          const brief = CreatorBriefSchema.parse(
            body.brief ?? initialConv.finalBrief ?? initialConv.draftBrief,
          );

          const { workflow, usedMockSearchFallback } = buildWorkflow(mode, {
            requireSearch: !clubPosts,
            allowMockSearchFallback,
          });

          const executeStartRun = async (onRunId?: (id: string) => void): Promise<WebConversation | null> => {
            const snapshot = await workflow.start({ brief, mode, clubPosts });
            onRunId?.(snapshot.runId);
            return convStore.withLock(() =>
              convStore.updateIfExists(convId, (c) => {
                const now = new Date().toISOString();
                c.mode = mode;
                c.title = brief.topic.slice(0, 80);
                c.runId = snapshot.runId;
                c.draftBrief = { ...c.draftBrief, ...brief };
                c.briefReady = true;
                c.finalBrief = brief;
                const fallbackNote = usedMockSearchFallback
                  ? "\n*(Đang sử dụng bộ nguồn tham khảo cục bộ kết hợp với DeepSeek Live)*"
                  : "";
                c.messages.push({
                  id: `msg-${Date.now()}-r`,
                  role: "assistant",
                  content: `${describeRunMilestone(snapshot)}${fallbackNote}`,
                  timestamp: now,
                  cardType: "run_update",
                });
                c.updatedAt = now;
              }),
            );
          };

          if (runInBackground) {
            const job = enqueueBackgroundJob({
              convId,
              kind: "start_run",
              title: brief.topic.slice(0, 80),
              stage: "Đang thu thập nguồn & lập dàn ý...",
              work: async ({ setRunId }) => {
                const updated = await executeStartRun(setRunId);
                if (!updated) {
                  throw new Error("Cuộc trò chuyện đã bị xóa trong lúc khởi tạo phiên.");
                }
                const snap = updated.runId && store.exists(updated.runId) ? store.load(updated.runId) : null;
                return snap?.status === "AWAITING_OUTLINE_APPROVAL"
                  ? `Đã lập xong dàn ý v${snap.outline?.version ?? 1} cho "${brief.topic}"!`
                  : snap?.status === "AWAITING_BRIEF_ANGLE"
                    ? "Cần bạn bổ sung thêm góc nhìn riêng trước khi lập dàn ý."
                    : snap?.status === "NEEDS_REPAIR"
                      ? `Phiên dừng an toàn: ${humanizeError(snap.repairState?.reason ?? "Cần thử lại")}`
                      : "Đã hoàn tất khởi tạo phiên.";
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }

          const updatedConv = await executeStartRun();
          if (!updatedConv) {
            sendJson(res, 404, { error: "Cuộc trò chuyện đã bị xóa trong lúc khởi tạo phiên." });
            return;
          }

          sendJson(res, 201, buildConversationPayload(updatedConv));
          return;
        }
      }

      // =================================================================
      // News Sources Registry & Multi-Source Scan API (with legacy /api/clubs aliases)
      // =================================================================
      if (method === "GET" && (pathname === "/api/news-sources" || pathname === "/api/clubs")) {
        const { registry, paths } = loadNewsSourcesRegistry(baseDir, {
          customPath: customSourcesPath,
        });
        sendJson(res, 200, {
          sourcesFile: paths.readPath,
          clubsFile: paths.readPath,
          version: registry.version,
          sources: registry.sources,
          clubs: registry.sources.map(newsSourceToClubConfig),
        });
        return;
      }

      if (method === "POST" && (pathname === "/api/news-sources" || pathname === "/api/clubs")) {
        const body = await readJsonBody(req);
        const providerRaw = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : undefined;
        const provider = providerRaw ? NewsSourceProviderSchema.parse(providerRaw) : undefined;
        const periodRaw =
          typeof body.trendingPeriod === "string"
            ? body.trendingPeriod.trim().toLowerCase()
            : undefined;
        const trendingPeriod = periodRaw ? GitHubTrendingPeriodSchema.parse(periodRaw) : undefined;

        const result = await convStore.withLock(() =>
          upsertNewsSource(
            baseDir,
            {
              id:
                typeof body.id === "string"
                  ? body.id
                  : typeof body.clubId === "string"
                    ? body.clubId
                    : undefined,
              name:
                typeof body.name === "string"
                  ? body.name
                  : typeof body.clubName === "string"
                    ? body.clubName
                    : undefined,
              provider,
              queries: Array.isArray(body.queries) ? body.queries.map(String) : undefined,
              includeDomains: Array.isArray(body.includeDomains)
                ? body.includeDomains.map(String)
                : undefined,
              excludeDomains: Array.isArray(body.excludeDomains)
                ? body.excludeDomains.map(String)
                : undefined,
              includePathPrefixes: Array.isArray(body.includePathPrefixes)
                ? body.includePathPrefixes.map(String)
                : undefined,
              repository: typeof body.repository === "string" ? body.repository : undefined,
              trendingPeriod,
              trendingLanguage:
                typeof body.trendingLanguage === "string" ? body.trendingLanguage : undefined,
              homepageUrl: typeof body.homepageUrl === "string" ? body.homepageUrl : undefined,
              enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
              maxResults:
                typeof body.maxResults === "number" ? body.maxResults : undefined,
              notes: typeof body.notes === "string" ? body.notes : undefined,
            },
            { customPath: customSourcesPath },
          ),
        );
        sendJson(res, 200, {
          saved: true,
          sourcesFile: result.writtenPath,
          clubsFile: result.writtenPath,
          created: result.created,
          source: result.source,
          club: newsSourceToClubConfig(result.source),
          sources: result.registry.sources,
          clubs: result.registry.sources.map(newsSourceToClubConfig),
        });
        return;
      }

      const sourceItemMatch = pathname.match(/^\/api\/(?:news-sources|clubs)\/([^/]+)$/);
      if (sourceItemMatch) {
        const targetId = decodeURIComponent(sourceItemMatch[1]);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const isToggleOnly =
            typeof body.enabled === "boolean" &&
            body.name === undefined &&
            body.clubName === undefined &&
            body.provider === undefined &&
            body.queries === undefined &&
            body.includeDomains === undefined &&
            body.excludeDomains === undefined &&
            body.includePathPrefixes === undefined &&
            body.repository === undefined &&
            body.trendingPeriod === undefined &&
            body.trendingLanguage === undefined &&
            body.homepageUrl === undefined &&
            body.maxResults === undefined &&
            body.notes === undefined;

          const providerRaw =
            typeof body.provider === "string" ? body.provider.trim().toLowerCase() : undefined;
          const provider = providerRaw ? NewsSourceProviderSchema.parse(providerRaw) : undefined;
          const periodRaw =
            typeof body.trendingPeriod === "string"
              ? body.trendingPeriod.trim().toLowerCase()
              : undefined;
          const trendingPeriod = periodRaw
            ? GitHubTrendingPeriodSchema.parse(periodRaw)
            : undefined;

          const result = await convStore.withLock(() =>
            isToggleOnly
              ? toggleNewsSource(baseDir, targetId, Boolean(body.enabled), {
                  customPath: customSourcesPath,
                })
              : upsertNewsSource(
                  baseDir,
                  {
                    id: targetId,
                    name:
                      typeof body.name === "string"
                        ? body.name
                        : typeof body.clubName === "string"
                          ? body.clubName
                          : undefined,
                    provider,
                    queries: Array.isArray(body.queries) ? body.queries.map(String) : undefined,
                    includeDomains: Array.isArray(body.includeDomains)
                      ? body.includeDomains.map(String)
                      : undefined,
                    excludeDomains: Array.isArray(body.excludeDomains)
                      ? body.excludeDomains.map(String)
                      : undefined,
                    includePathPrefixes: Array.isArray(body.includePathPrefixes)
                      ? body.includePathPrefixes.map(String)
                      : undefined,
                    repository: typeof body.repository === "string" ? body.repository : undefined,
                    trendingPeriod,
                    trendingLanguage:
                      typeof body.trendingLanguage === "string"
                        ? body.trendingLanguage
                        : undefined,
                    homepageUrl:
                      typeof body.homepageUrl === "string" ? body.homepageUrl : undefined,
                    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
                    maxResults:
                      typeof body.maxResults === "number" ? body.maxResults : undefined,
                    notes: typeof body.notes === "string" ? body.notes : undefined,
                  },
                  { customPath: customSourcesPath },
                ),
          );
          sendJson(res, 200, {
            saved: true,
            sourcesFile: result.writtenPath,
            clubsFile: result.writtenPath,
            source: result.source,
            club: newsSourceToClubConfig(result.source),
            sources: result.registry.sources,
            clubs: result.registry.sources.map(newsSourceToClubConfig),
          });
          return;
        }
        if (method === "DELETE") {
          const result = await convStore.withLock(() =>
            removeNewsSource(baseDir, targetId, { customPath: customSourcesPath }),
          );
          sendJson(res, 200, {
            deleted: true,
            sourcesFile: result.writtenPath,
            clubsFile: result.writtenPath,
            removed: result.removed,
            sources: result.registry.sources,
            clubs: result.registry.sources.map(newsSourceToClubConfig),
          });
          return;
        }
      }

      if (method === "POST" && (pathname === "/api/news/scan" || pathname === "/api/club-news/scan")) {
        const body = await readJsonBody(req);
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
        const rawIds = Array.isArray(body.sourceIds)
          ? body.sourceIds
          : Array.isArray(body.clubIds)
            ? body.clubIds
            : undefined;
        const clubIds = rawIds ? rawIds.map((x) => String(x).trim()).filter(Boolean) : undefined;
        const fromFlag = typeof body.from === "string" && body.from.trim() ? body.from.trim() : undefined;
        const toFlag = typeof body.to === "string" && body.to.trim() ? body.to.trim() : undefined;
        const weekFlag = typeof body.week === "string" && body.week.trim() ? body.week.trim() : undefined;
        const latestNum =
          typeof body.latest === "number"
            ? body.latest
            : !fromFlag && !toFlag && !weekFlag
              ? 5
              : undefined;

        const window =
          fromFlag || toFlag
            ? (() => {
                if (!fromFlag || !toFlag) {
                  throw new HttpError(400, "Cần truyền đủ cả from và to (YYYY-MM-DD).");
                }
                return validateScanWindow(fromFlag, toFlag);
              })()
            : weekFlag === "previous"
              ? getPreviousWeekWindow(getVietnamWeekWindow())
              : weekFlag === "current"
                ? getVietnamWeekWindow()
                : undefined;

        const clubNewsDir = path.join(runsDir, "_club-news");
        const result = await refreshAndListClubNews(clubNewsDir, {
          window,
          latest: latestNum,
          clubsFilePath: customSourcesPath,
          clubIds: clubIds && clubIds.length > 0 ? clubIds : undefined,
          projectRoot: baseDir,
          envFilePath,
          searchConfig: {
            searchApiKey: cfg.searchApiKey,
            searchBaseUrl: cfg.searchBaseUrl,
            searchTimeoutMs: cfg.searchTimeoutMs,
          },
          fetchImpl: options.clubScanFetchImpl,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && (pathname === "/api/news" || pathname === "/api/club-news")) {
        const fromParam = parsedUrl.searchParams.get("from");
        const toParam = parsedUrl.searchParams.get("to");
        const window =
          fromParam !== null || toParam !== null
            ? (() => {
                if (!fromParam || !toParam) {
                  throw new HttpError(400, "Cần truyền đủ cả tham số from và to (YYYY-MM-DD).");
                }
                return validateScanWindow(fromParam, toParam);
              })()
            : getVietnamWeekWindow();
        const clubNewsDir = path.join(runsDir, "_club-news");
        const feed = loadWeeklyClubNews(clubNewsDir, window);
        const enrichedPosts = feed.posts.map((post) => {
          const eligibility = evaluateClubPostSelectable(post);
          return {
            ...post,
            postId: computeClubPostSelectionId(post),
            selectable: eligibility.selectable,
            effectiveContentStatus: eligibility.effectiveContentStatus,
            unselectableReason: eligibility.selectable ? undefined : eligibility.reason,
          };
        });
        sendJson(res, 200, {
          ...feed,
          posts: enrichedPosts,
        });
        return;
      }

      // =================================================================
      // Runs API (full backward compatibility + conversation sync)
      // =================================================================
      if (method === "GET" && pathname === "/api/runs") {
        sendJson(res, 200, listRunSummaries(store));
        return;
      }

      if (method === "POST" && pathname === "/api/runs") {
        const body = await readJsonBody(req);
        const mode = parseMode(body.mode);
        const rawSelection = body.newsSelection ?? body.clubNewsSelection;
        const rawItems = body.newsItems ?? body.clubPosts;
        if (rawSelection !== undefined && rawItems !== undefined) {
          throw new HttpError(400, "Chỉ được truyền một nguồn tin: newsSelection hoặc newsItems.");
        }
        const clubPosts: ClubPost[] | undefined = rawSelection
          ? resolveClubNewsSelection(
              path.join(runsDir, "_club-news"),
              ClubNewsSelectionInputSchema.parse(rawSelection),
            )
          : rawItems !== undefined
            ? ClubPostsSelectionArraySchema.parse(rawItems)
            : undefined;
        const brief = CreatorBriefSchema.parse(body.brief);
        const { workflow } = buildWorkflow(mode, {
          requireSearch: !clubPosts,
          allowMockSearchFallback: Boolean(body.allowMockSearchFallback),
        });
        const snapshot = await workflow.start({ brief, mode, clubPosts });
        sendJson(res, 201, {
          snapshot,
          historyText: formatRunVersionHistory(snapshot),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/chat") {
        const body = await readJsonBody(req);
        const mode = parseMode(body.mode);
        const sessionId = String(body.sessionId ?? "default");
        const message = String(body.message ?? "").trim();
        if (!message) {
          sendJson(res, 400, { error: "Tin nhắn không được để trống." });
          return;
        }
        const key = `${mode}:${sessionId}`;
        let session = legacyChatSessions.get(key);
        if (!session) {
          const { model } = buildWorkflow(mode, { requireSearch: false });
          session = new DeepSeekBriefChatSession(model);
          if (legacyChatSessions.size >= MAX_LEGACY_CHAT_SESSIONS) {
            const oldestKey = legacyChatSessions.keys().next().value;
            if (oldestKey) legacyChatSessions.delete(oldestKey);
          }
          legacyChatSessions.set(key, session);
        }
        const turn = await session.sendUserMessage(message);
        sendJson(res, 200, turn);
        return;
      }

      if (method === "POST" && pathname === "/api/eval-verifier") {
        const body = await readJsonBody(req);
        const mode = parseMode(body.mode);
        const dataset = VerifierBenchmarkDatasetSchema.parse(
          readJsonFile(path.resolve(baseDir, "fixtures/verifier-benchmark/dataset.json")),
        );
        const { model } = buildWorkflow(mode, { requireSearch: false });
        const report = await runVerifierBenchmark(dataset, model);
        sendJson(res, 200, {
          report,
          markdown: renderVerifierEvalMarkdown(report),
        });
        return;
      }

      const imgMatch = pathname.match(/^\/api\/runs\/([^/]+)\/images\/([^/]+)$/);
      if (method === "GET" && imgMatch) {
        const runId = assertSafeRunId(decodeURIComponent(imgMatch[1]));
        const rawFileName = decodeURIComponent(imgMatch[2]);
        const fileName = path.basename(rawFileName);
        const ext = path.extname(fileName).toLowerCase();
        if (
          !fileName ||
          fileName === "." ||
          fileName === ".." ||
          fileName !== rawFileName ||
          !ALLOWED_IMAGE_EXTS.has(ext)
        ) {
          sendJson(res, 400, { error: "Tên file ảnh không hợp lệ." });
          return;
        }
        const imagesDir = path.join(getRunOutputDir(outputBaseDir, runId), "images");
        const filePath = assertPathWithinBaseDir(fileName, imagesDir);
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
          sendJson(res, 404, { error: "Không tìm thấy ảnh cảnh." });
          return;
        }
        const bytes = fs.readFileSync(filePath);
        res.writeHead(200, {
          "Content-Type": contentTypeForImage(fileName),
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(bytes);
        return;
      }

      const runMatch = pathname.match(/^\/api\/runs\/([^/]+)(?:\/([^/]+))?$/);
      if (runMatch) {
        const runId = decodeURIComponent(runMatch[1]);
        const action = runMatch[2];

        if (method === "GET" && !action) {
          const snapshot = store.load(runId);
          const outDir = getRunOutputDir(outputBaseDir, runId);
          sendJson(res, 200, {
            snapshot,
            historyText: formatRunVersionHistory(snapshot),
            exportedFiles: readExportedFilesIfPresent(outDir),
            videoManifest: readPublishedVideoManifest(outputBaseDir, snapshot),
          });
          return;
        }

        if (method === "POST" && action === "answer") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const angle = String(body.angle ?? "");
          const hasClubPosts = Boolean(existing.clubPosts && existing.clubPosts.length > 0);
          const { workflow } = buildWorkflow(existing.mode, {
            requireSearch: !hasClubPosts,
            allowMockSearchFallback: Boolean(body.allowMockSearchFallback),
          });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "answer",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang bổ sung góc nhìn, thu thập nguồn & lập dàn ý...",
              work: async () => {
                const snapshot = await workflow.answer(runId, angle);
                await syncConversationForRun(runId, snapshot);
                return "Đã bổ sung góc nhìn và lập xong dàn ý!";
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.answer(runId, angle);
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "approve-outline") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const version = Number(body.version);
          const approvedBy = String(body.approvedBy ?? "creator");
          const { workflow, model } = buildWorkflow(existing.mode, { requireSearch: false });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "approve_outline",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang viết từng cảnh tuần tự & kiểm chứng bằng chứng...",
              work: async ({ attachModel }) => {
                attachModel(model);
                const snapshot = await workflow.approveOutline(runId, version, approvedBy);
                await syncConversationForRun(runId, snapshot);
                return snapshot.status === "AWAITING_FINAL_APPROVAL"
                  ? `Đã viết xong bản nháp v${snapshot.draft?.version ?? 1} và kiểm chứng bằng chứng!`
                  : `Đã cập nhật trạng thái phiên (${snapshot.status}).`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.approveOutline(runId, version, approvedBy);
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "revise-outline") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const note = String(body.note ?? "");
          const { workflow, model } = buildWorkflow(existing.mode, { requireSearch: false });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "revise_outline",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang lập lại dàn ý theo góp ý của bạn...",
              work: async ({ attachModel }) => {
                attachModel(model);
                const snapshot = await workflow.reviseOutline(runId, note);
                await syncConversationForRun(runId, snapshot);
                return `Đã hoàn tất dàn ý v${snapshot.outline?.version ?? 1}!`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.reviseOutline(runId, note);
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "revise-draft") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const note = String(body.note ?? "");
          const { workflow, model } = buildWorkflow(existing.mode, { requireSearch: false });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "revise_draft",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang sửa từng cảnh tuần tự & kiểm chứng lại...",
              work: async ({ attachModel }) => {
                attachModel(model);
                const snapshot = await workflow.reviseDraft(runId, note);
                await syncConversationForRun(runId, snapshot);
                return `Đã sửa xong bản nháp v${snapshot.draft?.version ?? 1} và kiểm chứng lại!`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.reviseDraft(runId, note);
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "retry-verify") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow, model } = buildWorkflow(existing.mode, { requireSearch: false });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "retry_verify",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang kiểm chứng tuần tự từng cảnh (giữ nguyên kịch bản)...",
              work: async ({ attachModel }) => {
                attachModel(model);
                const snapshot = await workflow.retryVerification(runId);
                await syncConversationForRun(runId, snapshot);
                return snapshot.status === "AWAITING_FINAL_APPROVAL"
                  ? `Đã kiểm chứng xong bản nháp v${snapshot.draft?.version ?? 1} (Báo cáo v${snapshot.report?.reportVersion ?? 1})!`
                  : `Đã cập nhật trạng thái phiên (${snapshot.status}).`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.retryVerification(runId);
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "recheck") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const sourcesFile = String(body.sourcesFile ?? "fixtures/sources-conflict.json");
          const updated = loadSourcesInputFile(sourcesFile, baseDir);
          const { workflow, model } = buildWorkflow(existing.mode, { requireSearch: false });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "recheck",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang kiểm chứng tuần tự từng cảnh trên bộ nguồn mới...",
              work: async ({ attachModel }) => {
                attachModel(model);
                const snapshot = await workflow.recheck(runId, updated);
                await syncConversationForRun(runId, snapshot);
                return `Đã hoàn tất kiểm chứng lại (Báo cáo v${snapshot.report?.reportVersion ?? 1})!`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.recheck(runId, updated);
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "approve-final") {
          const body = await readJsonBody(req);
          const decisions = z.array(ReviewDecisionSchema).parse(body.decisions ?? []);
          const { workflow } = buildWorkflow("mock", { requireModel: false, requireSearch: false });
          const snapshot = workflow.approveFinal({
            runId,
            draftVersion: Number(body.draftVersion),
            reportVersion: Number(body.reportVersion),
            decisions,
            approvedBy: String(body.approvedBy ?? "creator"),
          });
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "generate-images") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const cfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
          const useLocal = body.preferLocalMedia === true && cfg.imageProvider === "comfyui";
          const mode = parseMode(body.mode ?? (useLocal ? "live" : existing.mode));
          const { workflow } = buildWorkflow(mode, {
            requireModel: false,
            requireSearch: false,
            requireImage: mode === "live",
          });
          const outDir = getRunOutputDir(outputBaseDir, runId);
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "generate_images",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang tạo ảnh minh họa 16:9 cho từng cảnh...",
              work: async () => {
                const visuals = await workflow.generateImages(runId, outDir);
                const okCount = visuals.filter((v) => !v.error && v.filePath).length;
                if (visuals.length > 0 && okCount === 0) {
                  throw new Error(`Không tạo được ảnh nào (0/${visuals.length}). Xem chi tiết ở từng cảnh.`);
                }
                return `Đã tạo xong ${okCount}/${visuals.length} ảnh minh họa storyboard!`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const visuals = await workflow.generateImages(runId, outDir);
          sendJson(res, 200, { visuals });
          return;
        }

        if (method === "POST" && action === "export") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const mode = parseMode(body.mode ?? existing.mode);
          const withImages = Boolean(body.withImages);
          const { workflow } = buildWorkflow(mode, {
            requireModel: false,
            requireSearch: false,
            requireImage: withImages && mode === "live",
          });
          const outDir = getRunOutputDir(outputBaseDir, runId);
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "export",
              title: existing.brief.topic.slice(0, 80),
              stage: withImages
                ? "Đang tạo ảnh minh họa & xuất đủ 4 file bàn giao..."
                : "Đang xuất đủ 4 file bàn giao...",
              work: async () => {
                const { snapshot } = await workflow.export(runId, outDir, { withImages });
                await syncConversationForRun(runId, snapshot);
                return "Đã xuất đủ 4 tài liệu bàn giao (script.md, evidence.md, youtube-metadata.md, run-report.json)!";
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const { snapshot, result } = await workflow.export(runId, outDir, { withImages });
          await syncConversationForRun(runId, snapshot);
          sendJson(res, 200, {
            snapshot,
            outDir: result.outDir,
            exportedFiles: readExportedFilesIfPresent(outDir),
          });
          return;
        }

        if (method === "POST" && action === "render-video") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          assertExportEligible(existing);
          const cfg = loadConfig({ mode: "live", runsDir, envFilePath, preferFileEnv: true });
          const useLocal = body.preferLocalMedia === true && cfg.imageProvider === "comfyui" && cfg.ttsProvider === "windows";
          const mode = body.mode ? parseMode(body.mode) : useLocal ? "live" : existing.mode;
          if (mode === "live") {
            assertLiveEnvReady(cfg, {
              requireModel: false,
              requireSearch: false,
              requireImage: !options.videoRenderOverrides?.imageAdapter,
              requireTts: !options.videoRenderOverrides?.speechAdapter,
            });
          }
          const forceRegenerateMedia = Boolean(body.forceRegenerate);
          const renderOpts: RenderVideoOptions = {
            runsDir,
            outputBaseDir,
            mode,
            envFilePath,
            preferFileEnv: true,
            forceRegenerateMedia,
            ...options.videoRenderOverrides,
          };
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "render_video",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang chuẩn bị ảnh storyboard & lời đọc tiếng Việt...",
              work: async ({ setStage }) => {
                const manifest = await renderApprovedVideo(runId, {
                  ...renderOpts,
                  onProgress: (ev) => {
                    setStage(ev.stage, ev.stepIndex, ev.totalSteps);
                  },
                });
                const updatedSnapshot = store.load(runId);
                const summaryMsg = `Đã dựng xong video MP4 (${manifest.resolution}, ${manifest.totalActualDurationSec}s, ${manifest.scenes.length} cảnh) cho Bản nháp v${manifest.draftVersion} / Báo cáo v${manifest.reportVersion}. Mở tab Xuất file trong Canvas để xem trước hoặc tải video và phụ đề SRT.`;
                await syncConversationForRun(runId, updatedSnapshot, summaryMsg);
                return `Đã dựng xong video (${manifest.resolution}, ${manifest.totalActualDurationSec}s): ${manifest.files.video}`;
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const manifest = await renderApprovedVideo(runId, renderOpts);
          const snapshot = store.load(runId);
          const summaryMsg = `Đã dựng xong video MP4 (${manifest.resolution}, ${manifest.totalActualDurationSec}s, ${manifest.scenes.length} cảnh) cho Bản nháp v${manifest.draftVersion} / Báo cáo v${manifest.reportVersion}. Mở tab Xuất file trong Canvas để xem trước hoặc tải video và phụ đề SRT.`;
          await syncConversationForRun(runId, snapshot, summaryMsg);
          sendJson(res, 200, {
            snapshot,
            historyText: formatRunVersionHistory(snapshot),
            manifest,
          });
          return;
        }

        if (method === "POST" && action === "resume") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const needsModel =
            existing.status === "INITIALIZED" ||
            existing.status === "COLLECTING_SOURCES" ||
            existing.status === "GENERATING_OUTLINE" ||
            existing.status === "WRITING_DRAFT" ||
            existing.status === "DRAFT_READY_FOR_VERIFICATION" ||
            existing.status === "VERIFYING";
          const hasClubPosts = Boolean(existing.clubPosts && existing.clubPosts.length > 0);
          const { workflow, model } = buildWorkflow(existing.mode, {
            requireModel: needsModel,
            requireSearch:
              !hasClubPosts &&
              (existing.status === "COLLECTING_SOURCES" || existing.status === "INITIALIZED"),
            allowMockSearchFallback: Boolean(body.allowMockSearchFallback),
          });
          if (body.background === true) {
            const job = enqueueBackgroundJob({
              convId: findConvIdForRun(runId),
              runId,
              kind: "resume",
              title: existing.brief.topic.slice(0, 80),
              stage: "Đang tiếp tục phiên từ điểm lưu gần nhất...",
              work: async ({ attachModel }) => {
                attachModel(model);
                const snapshot = await workflow.resume(runId);
                if (
                  snapshot.status !== existing.status ||
                  snapshot.events.length !== existing.events.length
                ) {
                  await syncConversationForRun(runId, snapshot);
                }
                return "Đã cập nhật trạng thái phiên!";
              },
            });
            sendJson(res, 202, { accepted: true, job });
            return;
          }
          const snapshot = await workflow.resume(runId);
          if (
            snapshot.status !== existing.status ||
            snapshot.events.length !== existing.events.length
          ) {
            await syncConversationForRun(runId, snapshot);
          }
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }
      }

      sendJson(res, 404, { error: `Không tìm thấy endpoint: ${method} ${pathname}` });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: humanizeError(err.message) });
        return;
      }
      if (err instanceof z.ZodError) {
        const formatted = err.issues
          .map((i) => `${i.path.join(".") || "Dữ liệu"}: ${i.message}`)
          .join("; ");
        sendJson(res, 400, { error: `Dữ liệu chưa hợp lệ — ${formatted}` });
        return;
      }
      if (err instanceof VideoRenderError) {
        sendJson(res, 400, {
          error: humanizeError(err.message),
          sceneErrors: err.sceneErrors,
        });
        return;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      const status = rawMessage.includes("Không tìm thấy phiên làm việc") ? 404 : 400;
      sendJson(res, status, { error: humanizeError(rawMessage) });
    }
  });
}

export async function startHarnessWebServer(options: WebServerOptions = {}): Promise<{
  server: http.Server;
  url: string;
  port: number;
}> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.PORT ?? 3456);
  const server = createHarnessWebServer(options);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return { server, url: `http://localhost:${actualPort}`, port: actualPort };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  startHarnessWebServer()
    .then(({ url }) => {
      console.log(`YouTube Script Harness Local Web Studio đang chạy tại: ${url}`);
    })
    .catch((err) => {
      console.error("Không thể khởi động Local Web Studio:", err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
