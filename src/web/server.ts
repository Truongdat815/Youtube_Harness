import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { createImageAdapter } from "../adapters/gemini-image.ts";
import { createModelAdapter } from "../adapters/model.ts";
import { MockSearchAdapter, createSearchAdapter } from "../adapters/search.ts";
import { DeepSeekBriefChatSession } from "../chat-brief.ts";
import { assertLiveEnvReady, loadConfig, loadDotEnvFile } from "../config.ts";
import {
  CreatorBriefSchema,
  ReviewDecisionSchema,
  type CreatorBrief,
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
import { readJsonFile, writeFileAtomic } from "../utils/fs.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  runVerifierBenchmark,
} from "../verifier-eval.ts";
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
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function parseMode(raw: unknown): RunMode {
  return raw === "live" ? "live" : "mock";
}

function getRunOutputDir(outputBaseDir: string, runId: string): string {
  const safeId = runId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(outputBaseDir, safeId);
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

function writeLocalDotEnv(envFilePath: string, updates: Record<string, string>): void {
  const existing = loadDotEnvFile(envFilePath);
  const merged: Record<string, string> = { ...existing };
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) {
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
    "GEMINI_API_KEY",
    "GEMINI_IMAGE_MODEL",
    "GEMINI_BASE_URL",
    "GEMINI_TIMEOUT_MS",
    "RUNS_DIR",
  ];
  const lines: string[] = [];
  for (const k of orderedKeys) {
    if (merged[k] !== undefined) {
      lines.push(`${k}=${merged[k]}`);
    }
  }
  for (const [k, v] of Object.entries(merged)) {
    if (!orderedKeys.includes(k)) {
      lines.push(`${k}=${v}`);
    }
  }
  writeFileAtomic(envFilePath, lines.join("\n") + "\n");
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    if (endBracket < 0) return false;
    const hostPart = trimmed.slice(0, endBracket + 1);
    return LOCAL_HOSTNAMES.has(hostPart);
  }
  const hostname = trimmed.split(":")[0];
  return LOCAL_HOSTNAMES.has(hostname);
}

function isAllowedLocalUrlHeader(urlHeader: string | undefined): boolean {
  if (!urlHeader) return true;
  try {
    const parsed = new URL(urlHeader);
    return LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase());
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
  const store = new RunStore(runsDir);
  const convStore = new WebConversationStore(runsDir);
  const legacyChatSessions = new Map<string, DeepSeekBriefChatSession>();

  const buildWorkflow = (
    mode: RunMode,
    reqs: {
      requireSearch?: boolean;
      requireGemini?: boolean;
      allowMockSearchFallback?: boolean;
    } = {},
  ) => {
    const config = loadConfig({ mode, runsDir, envFilePath });
    const fallbackSearch =
      mode === "live" &&
      Boolean(reqs.allowMockSearchFallback) &&
      !isConfiguredSecret(config.searchApiKey);

    assertLiveEnvReady(config, {
      requireSearch: fallbackSearch ? false : reqs.requireSearch,
      requireGemini: reqs.requireGemini,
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
    if (conv.runId && store.exists(conv.runId)) {
      snapshot = store.load(conv.runId);
      historyText = formatRunVersionHistory(snapshot);
      exportedFiles = readExportedFilesIfPresent(getRunOutputDir(outputBaseDir, conv.runId));
    }
    return { conversation: conv, snapshot, historyText, exportedFiles };
  };

  const syncConversationForRun = (runId: string, snapshot: RunSnapshot) => {
    const linked = convStore.list().find((c) => c.runId === runId);
    if (!linked) return;
    convStore.appendMessage(linked, "assistant", describeRunMilestone(snapshot), "run_update");
  };

  return http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;

    // 1. DNS Rebinding guard: allow ONLY localhost / 127.0.0.1 / [::1] Host headers
    if (!isAllowedLocalHost(req.headers.host)) {
      sendJson(res, 403, { error: "Host header không hợp lệ (chỉ cho phép truy cập cục bộ localhost/127.0.0.1)." });
      return;
    }

    // 2. CSRF guard on state-changing requests: verify local Origin/Referer and JSON Content-Type
    if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
      if (req.headers.origin && !isAllowedLocalUrlHeader(req.headers.origin)) {
        sendJson(res, 403, { error: "Origin không được phép truy cập Local Web Studio." });
        return;
      }
      if (!req.headers.origin && req.headers.referer && !isAllowedLocalUrlHeader(req.headers.referer)) {
        sendJson(res, 403, { error: "Referer không được phép truy cập Local Web Studio." });
        return;
      }
      if (method !== "DELETE") {
        const ct = String(req.headers["content-type"] ?? "").toLowerCase();
        const hasBody =
          Number(req.headers["content-length"] ?? 0) > 0 ||
          Boolean(req.headers["transfer-encoding"]);
        if ((ct && !ct.includes("application/json")) || (hasBody && !ct.includes("application/json"))) {
          sendJson(res, 415, { error: "Yêu cầu bắt buộc Content-Type: application/json." });
          return;
        }
      }
    }

    try {
      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.readFileSync(UI_HTML_PATH, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      // Doctor diagnostics
      if (method === "GET" && pathname === "/api/doctor") {
        const report = runDoctorDiagnostics({ baseDir, envFilePath });
        sendJson(res, 200, { ...report, formatted: formatDoctorReport(report) });
        return;
      }

      // Settings (strictly masked, never returns raw secret values!)
      if (method === "GET" && pathname === "/api/settings") {
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath });
        const doctor = runDoctorDiagnostics({ baseDir, envFilePath });
        sendJson(res, 200, {
          modelName: cfg.modelName,
          modelBaseUrl: cfg.modelBaseUrl,
          modelKeyStatus: maskSecretStatus(cfg.modelApiKey),
          hasModelKey: isConfiguredSecret(cfg.modelApiKey),
          searchBaseUrl: cfg.searchBaseUrl,
          searchKeyStatus: maskSecretStatus(cfg.searchApiKey),
          hasSearchKey: isConfiguredSecret(cfg.searchApiKey),
          geminiImageModel: cfg.geminiImageModel,
          geminiBaseUrl: cfg.geminiBaseUrl,
          geminiKeyStatus: maskSecretStatus(cfg.geminiApiKey),
          hasGeminiKey: isConfiguredSecret(cfg.geminiApiKey),
          doctor: { ...doctor, formatted: formatDoctorReport(doctor) },
        });
        return;
      }

      if (method === "POST" && pathname === "/api/settings") {
        const body = await readJsonBody(req);
        const updates: Record<string, string> = {};
        const allowList = [
          "MODEL_API_KEY",
          "MODEL_NAME",
          "MODEL_BASE_URL",
          "SEARCH_API_KEY",
          "SEARCH_BASE_URL",
          "GEMINI_API_KEY",
          "GEMINI_IMAGE_MODEL",
          "GEMINI_BASE_URL",
        ];
        for (const key of allowList) {
          const val = body[key];
          if (typeof val === "string" && val.trim().length > 0) {
            updates[key] = val.trim();
          }
        }
        writeLocalDotEnv(envFilePath, updates);
        const doctor = runDoctorDiagnostics({ baseDir, envFilePath });
        sendJson(res, 200, {
          saved: true,
          message: "Đã lưu cấu hình vào file .env cục bộ (được .gitignore bảo vệ, không đẩy lên GitHub).",
          doctor: { ...doctor, formatted: formatDoctorReport(doctor) },
        });
        return;
      }

      if (method === "GET" && pathname === "/api/settings/models") {
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath });
        assertLiveEnvReady(cfg, { requireSearch: false });
        const resp = await fetch(`${cfg.modelBaseUrl}/models`, {
          headers: { Authorization: `Bearer ${cfg.modelApiKey}` },
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => "");
          throw new Error(`Không lấy được danh sách model (HTTP ${resp.status}): ${text.slice(0, 180)}`);
        }
        const data = (await resp.json()) as { data?: Array<{ id?: string }> };
        const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => Boolean(id));
        sendJson(res, 200, { models });
        return;
      }

      if (method === "POST" && pathname === "/api/settings/test-deepseek") {
        const cfg = loadConfig({ mode: "live", runsDir, envFilePath });
        assertLiveEnvReady(cfg, { requireSearch: false });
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

      // =================================================================
      // Conversation Management API (ChatGPT / Gemini Web experience)
      // =================================================================
      if (method === "GET" && pathname === "/api/conversations") {
        const list = convStore.list().map((c) => {
          const snap = c.runId && store.exists(c.runId) ? store.load(c.runId) : null;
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
        const conv = convStore.create({ mode, title });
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
          let conv = convStore.get(convId);
          if (!conv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          if (typeof body.title === "string") {
            conv = convStore.rename(convId, body.title);
          }
          if (typeof body.pinned === "boolean") {
            conv = convStore.setPinned(convId, body.pinned);
          }
          if (body.bump === true) {
            conv = convStore.bumpToTop(convId);
          }
          if (body.mode === "mock" || body.mode === "live") {
            conv.mode = body.mode;
            conv = convStore.save(conv);
          }
          sendJson(res, 200, buildConversationPayload(conv));
          return;
        }

        if (method === "DELETE" && !action) {
          const deleted = convStore.delete(convId);
          if (!deleted) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện để xóa." });
            return;
          }
          sendJson(res, 200, { deleted: true, id: convId });
          return;
        }

        if (method === "POST" && action === "messages") {
          const body = await readJsonBody(req);
          let conv = convStore.get(convId);
          if (!conv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          const content = String(body.content ?? "").trim();
          if (!content) {
            sendJson(res, 400, { error: "Nội dung tin nhắn không được để trống." });
            return;
          }
          const mode = parseMode(body.mode ?? conv.mode);
          conv.mode = mode;

          // Record user message & bump to top
          conv = convStore.appendMessage(conv, "user", content);
          if (conv.title === "Cuộc trò chuyện mới") {
            conv = convStore.rename(conv.id, content.slice(0, 64));
          }

          const { model } = buildWorkflow(mode, { requireSearch: false });
          const session = new DeepSeekBriefChatSession(
            model,
            conv.draftBrief as Partial<CreatorBrief>,
          );
          // Replay prior user/assistant turns into session state
          const stateRef = session.getState();
          void stateRef;
          const historyForModel = conv.messages
            .filter((m) => m.role === "user" || m.role === "assistant")
            .filter((m) => !m.cardType)
            .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

          const rawReply = await model.generate("chat_brief", {
            history: historyForModel,
            currentDraftBrief: conv.draftBrief,
          });
          const parsedReply = z
            .object({
              reply: z.string().min(1),
              ready: z.boolean(),
              brief: z.record(z.string(), z.unknown()),
            })
            .parse(rawReply);

          const mergedBrief = { ...conv.draftBrief, ...parsedReply.brief };
          const briefCheck = CreatorBriefSchema.safeParse(mergedBrief);
          const hasAngle = Boolean(
            briefCheck.success &&
              briefCheck.data.creatorAngle &&
              briefCheck.data.creatorAngle.trim().length >= 5,
          );
          const isReady = parsedReply.ready && briefCheck.success && hasAngle;

          conv = convStore.updateBriefState(
            conv,
            mergedBrief as Partial<CreatorBrief>,
            isReady,
            isReady && briefCheck.success ? briefCheck.data : undefined,
          );
          conv = convStore.appendMessage(
            conv,
            "assistant",
            parsedReply.reply,
            isReady ? "brief_ready" : undefined,
          );

          sendJson(res, 200, buildConversationPayload(conv));
          return;
        }

        if (method === "POST" && action === "start-run") {
          const body = await readJsonBody(req);
          let conv = convStore.get(convId);
          if (!conv) {
            sendJson(res, 404, { error: "Không tìm thấy cuộc trò chuyện." });
            return;
          }
          const mode = parseMode(body.mode ?? conv.mode);
          const allowMockSearchFallback = Boolean(body.allowMockSearchFallback);
          const brief = CreatorBriefSchema.parse(body.brief ?? conv.finalBrief ?? conv.draftBrief);

          const { workflow, usedMockSearchFallback } = buildWorkflow(mode, {
            requireSearch: true,
            allowMockSearchFallback,
          });

          conv.mode = mode;
          conv.title = brief.topic.slice(0, 80);
          conv = convStore.save(conv);

          const snapshot = await workflow.start({ brief, mode });
          conv.runId = snapshot.runId;
          conv = convStore.updateBriefState(conv, brief, true, brief);

          const fallbackNote = usedMockSearchFallback
            ? "\n*(Đang sử dụng bộ nguồn tham khảo cục bộ kết hợp với DeepSeek Live)*"
            : "";
          conv = convStore.appendMessage(
            conv,
            "assistant",
            `${describeRunMilestone(snapshot)}${fallbackNote}`,
            "run_update",
          );

          sendJson(res, 201, buildConversationPayload(conv));
          return;
        }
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
        const brief = CreatorBriefSchema.parse(body.brief);
        const { workflow } = buildWorkflow(mode, {
          requireSearch: true,
          allowMockSearchFallback: Boolean(body.allowMockSearchFallback),
        });
        const snapshot = await workflow.start({ brief, mode });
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
        const fileName = path.basename(decodeURIComponent(imgMatch[2]));
        const filePath = path.join(getRunOutputDir(outputBaseDir, runId), "images", fileName);
        if (!fs.existsSync(filePath)) {
          sendJson(res, 404, { error: "Không tìm thấy ảnh cảnh." });
          return;
        }
        const bytes = fs.readFileSync(filePath);
        res.writeHead(200, { "Content-Type": contentTypeForImage(fileName) });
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
          });
          return;
        }

        if (method === "POST" && action === "answer") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, {
            requireSearch: true,
            allowMockSearchFallback: Boolean(body.allowMockSearchFallback),
          });
          const snapshot = await workflow.answer(runId, String(body.angle ?? ""));
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "approve-outline") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: false });
          const snapshot = await workflow.approveOutline(
            runId,
            Number(body.version),
            String(body.approvedBy ?? "creator"),
          );
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "revise-outline") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: false });
          const snapshot = await workflow.reviseOutline(runId, String(body.note ?? ""));
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "revise-draft") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: false });
          const snapshot = await workflow.reviseDraft(runId, String(body.note ?? ""));
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "recheck") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const sourcesFile = String(body.sourcesFile ?? "fixtures/sources-conflict.json");
          const updated = loadSourcesInputFile(sourcesFile, baseDir);
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: false });
          const snapshot = await workflow.recheck(runId, updated);
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "approve-final") {
          const body = await readJsonBody(req);
          const decisions = z.array(ReviewDecisionSchema).parse(body.decisions ?? []);
          const { workflow } = buildWorkflow("mock", { requireSearch: false });
          const snapshot = workflow.approveFinal({
            runId,
            draftVersion: Number(body.draftVersion),
            reportVersion: Number(body.reportVersion),
            decisions,
            approvedBy: String(body.approvedBy ?? "creator"),
          });
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "generate-images") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const mode = parseMode(body.mode ?? existing.mode);
          const { workflow } = buildWorkflow(mode, {
            requireSearch: false,
            requireGemini: mode === "live",
          });
          const outDir = getRunOutputDir(outputBaseDir, runId);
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
            requireSearch: false,
            requireGemini: withImages && mode === "live",
          });
          const outDir = getRunOutputDir(outputBaseDir, runId);
          const { snapshot, result } = await workflow.export(runId, outDir, { withImages });
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, {
            snapshot,
            outDir: result.outDir,
            exportedFiles: readExportedFilesIfPresent(outDir),
          });
          return;
        }

        if (method === "POST" && action === "resume") {
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, {
            requireSearch:
              existing.status === "COLLECTING_SOURCES" || existing.status === "INITIALIZED",
          });
          const snapshot = await workflow.resume(runId);
          syncConversationForRun(runId, snapshot);
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }
      }

      sendJson(res, 404, { error: `Không tìm thấy endpoint: ${method} ${pathname}` });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: humanizeError(rawMessage) });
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
  startHarnessWebServer().then(({ url }) => {
    console.log(`YouTube Script Harness Local Web Studio đang chạy tại: ${url}`);
  });
}
