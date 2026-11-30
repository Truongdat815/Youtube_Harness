import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { createImageAdapter } from "../adapters/gemini-image.ts";
import { createModelAdapter } from "../adapters/model.ts";
import { createSearchAdapter } from "../adapters/search.ts";
import { DeepSeekBriefChatSession } from "../chat-brief.ts";
import { assertLiveEnvReady, loadConfig } from "../config.ts";
import {
  CreatorBriefSchema,
  ReviewDecisionSchema,
  type RunMode,
} from "../contracts.ts";
import { formatDoctorReport, runDoctorDiagnostics } from "../doctor.ts";
import { formatRunVersionHistory, listRunSummaries } from "../history.ts";
import { loadSourcesInputFile } from "../ingestion.ts";
import { RunStore } from "../run-store.ts";
import { readJsonFile } from "../utils/fs.ts";
import {
  VerifierBenchmarkDatasetSchema,
  renderVerifierEvalMarkdown,
  runVerifierBenchmark,
} from "../verifier-eval.ts";
import { ScriptHarnessWorkflow } from "../workflow.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "ui.html");

export interface WebServerOptions {
  port?: number;
  host?: string;
  runsDir?: string;
  outputBaseDir?: string;
  baseDir?: string;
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

export function createHarnessWebServer(options: WebServerOptions = {}): http.Server {
  const baseDir = options.baseDir ?? process.cwd();
  const runsDir = path.resolve(baseDir, options.runsDir ?? "runs");
  const outputBaseDir = path.resolve(
    baseDir,
    options.outputBaseDir ?? path.join("output", "web-runs"),
  );
  const store = new RunStore(runsDir);
  const chatSessions = new Map<string, DeepSeekBriefChatSession>();

  const buildWorkflow = (
    mode: RunMode,
    reqs: { requireSearch?: boolean; requireGemini?: boolean } = {},
  ) => {
    const config = loadConfig({ mode, runsDir });
    assertLiveEnvReady(config, reqs);
    const model = createModelAdapter(config);
    const search = createSearchAdapter(config);
    const imageAdapter = createImageAdapter(config);
    return {
      config,
      model,
      workflow: new ScriptHarnessWorkflow({
        store,
        model,
        search,
        imageAdapter,
        baseDir,
      }),
    };
  };

  return http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;

    try {
      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.readFileSync(UI_HTML_PATH, "utf8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (method === "GET" && pathname === "/api/doctor") {
        const report = runDoctorDiagnostics({ baseDir });
        sendJson(res, 200, { ...report, formatted: formatDoctorReport(report) });
        return;
      }

      if (method === "GET" && pathname === "/api/fixtures/demo") {
        sendJson(res, 200, readJsonFile(path.resolve(baseDir, "fixtures/brief.json")));
        return;
      }
      if (method === "GET" && pathname === "/api/fixtures/missing-angle") {
        sendJson(res, 200, readJsonFile(path.resolve(baseDir, "fixtures/brief-missing-angle.json")));
        return;
      }

      if (method === "GET" && pathname === "/api/runs") {
        sendJson(res, 200, listRunSummaries(store));
        return;
      }

      if (method === "POST" && pathname === "/api/runs") {
        const body = await readJsonBody(req);
        const mode = parseMode(body.mode);
        const brief = CreatorBriefSchema.parse(body.brief);
        const { workflow } = buildWorkflow(mode, { requireSearch: true });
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
        let session = chatSessions.get(key);
        if (!session) {
          const { model } = buildWorkflow(mode, { requireSearch: false });
          session = new DeepSeekBriefChatSession(model);
          chatSessions.set(key, session);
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
        const runId = decodeURIComponent(imgMatch[1]);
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
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: true });
          const snapshot = await workflow.answer(runId, String(body.angle ?? ""));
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
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "revise-outline") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: false });
          const snapshot = await workflow.reviseOutline(runId, String(body.note ?? ""));
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }

        if (method === "POST" && action === "revise-draft") {
          const body = await readJsonBody(req);
          const existing = store.load(runId);
          const { workflow } = buildWorkflow(existing.mode, { requireSearch: false });
          const snapshot = await workflow.reviseDraft(runId, String(body.note ?? ""));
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
          sendJson(res, 200, { snapshot, historyText: formatRunVersionHistory(snapshot) });
          return;
        }
      }

      sendJson(res, 404, { error: `Không tìm thấy endpoint: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: message });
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
