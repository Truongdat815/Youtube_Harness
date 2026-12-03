import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDotEnv } from "../src/config.ts";
import { runDoctorDiagnostics } from "../src/doctor.ts";
import { startHarnessWebServer } from "../src/web/server.ts";

test("Local Web Studio serves 2026 UI, doctor, chat, and full mock workflow API", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-runs-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-out-"));
  const tempEnvPath = path.join(runsDir, ".env.test");
  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    envFilePath: tempEnvPath,
    baseDir: process.cwd(),
  });

  try {
    // 1. UI HTML
    const uiRes = await fetch(`${url}/`);
    assert.equal(uiRes.status, 200);
    const html = await uiRes.text();
    assert.ok(html.includes("YouTube Script Harness"));
    assert.ok(html.includes("Cuộc trò chuyện mới"));

    // 2. Doctor endpoint
    const docRes = await fetch(`${url}/api/doctor`);
    assert.equal(docRes.status, 200);
    const doc = (await docRes.json()) as { nodeVersion: string; checks: unknown[] };
    assert.ok(doc.nodeVersion);
    assert.ok(doc.checks.length >= 5);

    // 3. Load demo fixture & start run
    const demoBrief = await (await fetch(`${url}/api/fixtures/demo`)).json();
    const startRes = await fetch(`${url}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brief: demoBrief, mode: "mock" }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as { snapshot: { runId: string; status: string } };
    assert.equal(started.snapshot.status, "AWAITING_OUTLINE_APPROVAL");
    const runId = started.snapshot.runId;

    // 4. Approve outline -> runs Writer + Verifier
    const outRes = await fetch(`${url}/api/runs/${runId}/approve-outline`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(outRes.status, 200);
    const afterOutline = (await outRes.json()) as {
      snapshot: { status: string; report: { warnings: unknown[] } };
    };
    assert.equal(afterOutline.snapshot.status, "AWAITING_FINAL_APPROVAL");
    assert.ok(afterOutline.snapshot.report.warnings.length >= 2);

    // 5. Revise draft to resolve warnings
    const revRes = await fetch(`${url}/api/runs/${runId}/revise-draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        note: "Bỏ số liệu thiếu nguồn ở tiêu đề và viết lại đoạn trùng kịch bản cũ",
      }),
    });
    assert.equal(revRes.status, 200);

    // 6. Approve final & export with images
    const appFinal = await fetch(`${url}/api/runs/${runId}/approve-final`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftVersion: 2, reportVersion: 2, decisions: [] }),
    });
    assert.equal(appFinal.status, 200);

    const expRes = await fetch(`${url}/api/runs/${runId}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ withImages: true, mode: "mock" }),
    });
    assert.equal(expRes.status, 200);
    const exported = (await expRes.json()) as {
      exportedFiles: Record<string, string>;
    };
    assert.ok(exported.exportedFiles["script.md"].includes("images/S01.svg"));
    assert.equal(exported.exportedFiles["youtube-metadata.md"].includes("internal"), false);

    // 7. Image serving endpoint
    const imgRes = await fetch(`${url}/api/runs/${runId}/images/S01.svg`);
    assert.equal(imgRes.status, 200);
    assert.ok((await imgRes.text()).includes("SCENE S01"));

    // 8. Legacy chat endpoint
    const chatRes = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "t1", message: "Vì sao bầu trời xanh?", mode: "mock" }),
    });
    assert.equal(chatRes.status, 200);
    const chatData = (await chatRes.json()) as { reply: string };
    assert.ok(chatData.reply.length > 0);
  } finally {
    server.close();
  }
});

test("Local Web Studio supports conversation create, chat, bump-to-top, pin, rename, delete, and masked settings", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-conv-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-conv-out-"));
  const tempEnvPath = path.join(runsDir, ".env.localtest");
  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    envFilePath: tempEnvPath,
    baseDir: process.cwd(),
  });

  try {
    // Create two conversations
    const c1Resp = (await (
      await fetch(`${url}/api/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Chat cũ 1", mode: "mock" }),
      })
    ).json()) as { conversation: { id: string } };
    const c1 = c1Resp.conversation;

    await new Promise((r) => setTimeout(r, 15));

    const c2Resp = (await (
      await fetch(`${url}/api/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Chat mới 2", mode: "mock" }),
      })
    ).json()) as { conversation: { id: string } };
    const c2 = c2Resp.conversation;

    // Bump c1 to top
    await new Promise((r) => setTimeout(r, 15));
    await fetch(`${url}/api/conversations/${c1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bump: true }),
    });
    const afterBump = (await (await fetch(`${url}/api/conversations`)).json()) as Array<{
      id: string;
    }>;
    assert.equal(afterBump[0].id, c1.id);

    // Pin c2 -> pinned always floats above unpinned
    await fetch(`${url}/api/conversations/${c2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true, title: "Chat đã ghim" }),
    });
    const afterPin = (await (await fetch(`${url}/api/conversations`)).json()) as Array<{
      id: string;
      title: string;
      pinned: boolean;
    }>;
    assert.equal(afterPin[0].id, c2.id);
    assert.equal(afterPin[0].pinned, true);
    assert.equal(afterPin[0].title, "Chat đã ghim");

    // Send chat messages in c1 until brief is ready
    for (const msg of [
      "Vì sao bầu trời có màu xanh?",
      "Học sinh phổ thông",
      "5 phút",
      "Giải thích trực quan từ trải nghiệm ngắm trời sau mưa",
    ]) {
      const mRes = await fetch(`${url}/api/conversations/${c1.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: msg, mode: "mock" }),
      });
      assert.equal(mRes.status, 200);
    }
    const c1Detail = (await (await fetch(`${url}/api/conversations/${c1.id}`)).json()) as {
      conversation: { briefReady: boolean; messages: unknown[] };
    };
    assert.equal(c1Detail.conversation.briefReady, true);
    assert.equal(c1Detail.conversation.messages.length, 8);

    // Start Harness run directly inside conversation c1
    const started = await fetch(`${url}/api/conversations/${c1.id}/start-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "mock" }),
    });
    assert.equal(started.status, 201);
    const startedPayload = (await started.json()) as { snapshot: { status: string } };
    assert.equal(startedPayload.snapshot.status, "AWAITING_OUTLINE_APPROVAL");

    // Delete c2
    const delRes = await fetch(`${url}/api/conversations/${c2.id}`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    const afterDel = (await (await fetch(`${url}/api/conversations`)).json()) as Array<{
      id: string;
    }>;
    assert.equal(afterDel.some((x) => x.id === c2.id), false);

    // Settings save & verify secret is NEVER returned raw
    const saveRes = await fetch(`${url}/api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        MODEL_API_KEY: "sk-secret-unit-test-token-123456",
        MODEL_BASE_URL: "https://api.tokenrouter.com/v1",
        MODEL_NAME: "deepseek-chat",
      }),
    });
    assert.equal(saveRes.status, 200);
    const getSettingsText = await (await fetch(`${url}/api/settings`)).text();
    assert.equal(getSettingsText.includes("sk-secret-unit-test-token-123456"), false);
    assert.ok(getSettingsText.includes("https://api.tokenrouter.com/v1"));
  } finally {
    server.close();
  }
});

test("Local Web Studio serves SVG favicon and executes background jobs via HTTP 202 + /api/jobs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-web-bg-"));
  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir: path.join(tmpDir, "runs"),
    outputBaseDir: path.join(tmpDir, "out"),
    envFilePath: path.join(tmpDir, ".env"),
  });

  try {
    // 1. Custom SVG favicon is served cleanly
    const favRes = await fetch(`${url}/favicon.svg`);
    assert.equal(favRes.status, 200);
    assert.ok((favRes.headers.get("content-type") ?? "").includes("image/svg+xml"));
    const favText = await favRes.text();
    assert.ok(favText.includes("<svg") && favText.includes("</svg>"));

    // 2. Create conversation and start a run in background mode
    const convPayload = (await (
      await fetch(`${url}/api/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "mock" }),
      })
    ).json()) as { conversation: { id: string } };
    const convId = convPayload.conversation.id;
    const demoBrief = await (await fetch(`${url}/api/fixtures/demo`)).json();

    const startRes = await fetch(`${url}/api/conversations/${convId}/start-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "mock", brief: demoBrief, background: true }),
    });
    assert.equal(startRes.status, 202);
    const startAccepted = (await startRes.json()) as { accepted: boolean; job: { id: string; status: string } };
    assert.equal(startAccepted.accepted, true);
    assert.ok(startAccepted.job.id.startsWith("job-"));

    // Poll /api/jobs/:id until done
    let finishedJob: { status: string; runId?: string; resultMessage?: string } | null = null;
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${url}/api/jobs/${startAccepted.job.id}`)).json()) as {
        status: string;
        runId?: string;
        resultMessage?: string;
      };
      if (j.status !== "running") {
        finishedJob = j;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(finishedJob?.status, "done");
    assert.ok(finishedJob?.runId);

    // Conversation now has the persisted run & outline ready
    const convAfter = (await (await fetch(`${url}/api/conversations/${convId}`)).json()) as {
      snapshot: { runId: string; status: string; outline?: { version: number } };
    };
    assert.equal(convAfter.snapshot.status, "AWAITING_OUTLINE_APPROVAL");

    // 3. Approve outline in background mode too
    const approveRes = await fetch(`${url}/api/runs/${convAfter.snapshot.runId}/approve-outline`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: convAfter.snapshot.outline?.version ?? 1, background: true }),
    });
    assert.equal(approveRes.status, 202);
    const approveAccepted = (await approveRes.json()) as { job: { id: string } };
    let approveDone: { status: string } | null = null;
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${url}/api/jobs/${approveAccepted.job.id}`)).json()) as { status: string };
      if (j.status !== "running") {
        approveDone = j;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(approveDone?.status, "done");

    const finalConv = (await (await fetch(`${url}/api/conversations/${convId}`)).json()) as {
      snapshot: { runId: string; status: string; draft?: { version: number }; budget: { writerCalls: number } };
    };
    assert.equal(finalConv.snapshot.status, "AWAITING_FINAL_APPROVAL");
    assert.equal(finalConv.snapshot.draft?.version, 1);

    // 3b. Retry verification ONLY keeps draft v1 and does NOT re-call Writer
    const writerBefore = finalConv.snapshot.budget.writerCalls;
    const retryVerRes = await fetch(`${url}/api/runs/${finalConv.snapshot.runId}/retry-verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ background: true }),
    });
    assert.equal(retryVerRes.status, 202);
    const retryVerAcc = (await retryVerRes.json()) as { job: { id: string } };
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${url}/api/jobs/${retryVerAcc.job.id}`)).json()) as { status: string };
      if (j.status !== "running") {
        assert.equal(j.status, "done");
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    const afterRetryVer = (await (await fetch(`${url}/api/conversations/${convId}`)).json()) as {
      snapshot: { draft?: { version: number }; report?: { reportVersion: number }; budget: { writerCalls: number } };
    };
    assert.equal(afterRetryVer.snapshot.draft?.version, 1);
    assert.equal(afterRetryVer.snapshot.report?.reportVersion, 2);
    assert.equal(afterRetryVer.snapshot.budget.writerCalls, writerBefore);

    // 4. Upload pasted reference doc & previous script via /api/uploads/text and start a run using them
    const uploadBase = fs.mkdtempSync(path.join(os.tmpdir(), "yt-web-up-"));
    const upSrv = await startHarnessWebServer({
      port: 0,
      baseDir: uploadBase,
      runsDir: path.join(uploadBase, "runs"),
      outputBaseDir: path.join(uploadBase, "out"),
      envFilePath: path.join(uploadBase, ".env"),
    });
    try {
      const refRes = await fetch(`${upSrv.url}/api/uploads/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: "reference",
          fileName: "ghi-chu-rieng.md",
          content: "Ghi chú nội bộ: ánh sáng xanh bước sóng ngắn bị tán xạ mạnh hơn ánh sáng đỏ.",
        }),
      });
      assert.equal(refRes.status, 201);
      const refData = (await refRes.json()) as { path: string; displayName: string };
      assert.ok(refData.path.startsWith("runs/_uploads/reference/"));
      assert.equal(refData.displayName, "ghi-chu-rieng.md");

      const prevRes = await fetch(`${upSrv.url}/api/uploads/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: "previous",
          fileName: "tap-cu.txt",
          content: "Đây là đoạn kịch bản cũ dùng để đối chiếu tránh lặp nội dung trong video mới.",
        }),
      });
      assert.equal(prevRes.status, 201);
      const prevData = (await prevRes.json()) as { path: string };
      assert.ok(prevData.path.startsWith("runs/_uploads/previous/"));

      const runRes = await fetch(`${upSrv.url}/api/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "mock",
          brief: {
            topic: "Vì sao bầu trời có màu xanh?",
            audience: "Học sinh",
            targetMinutes: 5,
            creatorAngle: "Giải thích bằng thí nghiệm ánh sáng",
            referenceFiles: [refData.path],
            previousScripts: [prevData.path],
          },
        }),
      });
      assert.equal(runRes.status, 201);
      const runData = (await runRes.json()) as {
        snapshot: { status: string; sources: Array<{ visibility: string }> };
      };
      assert.equal(runData.snapshot.status, "AWAITING_OUTLINE_APPROVAL");
      assert.ok(runData.snapshot.sources.some((s) => s.visibility === "internal"));
    } finally {
      upSrv.server.close();
    }
  } finally {
    server.close();
  }
});

test("Local Web Studio supports club-news selection via /api/runs, /api/conversations/:id/start-run, answer/resume without SEARCH_API_KEY, and /api/club-news archive", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-club-runs-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-club-out-"));
  const tempEnvPath = path.join(runsDir, ".env.club");
  fs.writeFileSync(tempEnvPath, "MODEL_API_KEY=dummy-key\nSEARCH_API_KEY=\n", "utf8");

  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    envFilePath: tempEnvPath,
    baseDir: process.cwd(),
  });

  try {
    // 1. UI HTML includes Bản tin CLB & Evidence source link column
    const uiHtml = await (await fetch(`${url}/`)).text();
    assert.ok(uiHtml.includes("Bản tin CLB"));
    assert.ok(uiHtml.includes("modalClubNews"));
    assert.ok(uiHtml.includes("Nguồn gốc"));

    const clubBrief = {
      topic: "Bản tin CLB tuần này",
      audience: "Sinh viên FPTU",
      targetMinutes: 3,
      creatorAngle: "Điểm nhanh hoạt động kèm link gốc để đối chiếu",
    };

    const validPosts = [
      {
        clubId: "coc-sai-gon",
        clubName: "Cóc Sài Gòn",
        providerPostId: "p1",
        url: "https://cocsaigon.club/project/workshop-1",
        title: "Workshop Video Ngắn 2026",
        text: "CLB Truyền thông Cóc Sài Gòn tổ chức Workshop vào ngày 05/12/2026 tại Hội trường A.",
        sourceKind: "club_website" as const,
        eventDate: "2026-12-05",
        organizer: "CLB Truyền thông Cóc Sài Gòn",
        retrievedAt: "2026-12-02T09:00:00+07:00",
      },
    ];

    // 2. Reject invalid clubPosts (empty or missing caption) with 400 and create zero runs
    const badRes = await fetch(`${url}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mock",
        brief: clubBrief,
        clubPosts: [{ ...validPosts[0], text: "" }],
      }),
    });
    assert.equal(badRes.status, 400);
    const listBefore = (await (await fetch(`${url}/api/runs`)).json()) as unknown[];
    assert.equal(listBefore.length, 0);

    // 3. Valid POST /api/runs with clubPosts creates run with exact selected URL
    const goodRes = await fetch(`${url}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mock",
        brief: clubBrief,
        clubPosts: validPosts,
      }),
    });
    assert.equal(goodRes.status, 201);
    const goodData = (await goodRes.json()) as {
      snapshot: { status: string; sources: Array<{ url?: string }> };
    };
    assert.equal(goodData.snapshot.status, "AWAITING_OUTLINE_APPROVAL");
    assert.ok(
      goodData.snapshot.sources.some((s) => s.url === "https://cocsaigon.club/project/workshop-1"),
    );

    // 4. POST /api/conversations/:id/start-run with background: true and missing angle -> answer reuses clubPosts
    const convCreate = (await (
      await fetch(`${url}/api/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Bản tin CLB", mode: "mock" }),
      })
    ).json()) as { conversation: { id: string } };
    const convId = convCreate.conversation.id;

    const startConvRes = await fetch(`${url}/api/conversations/${convId}/start-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mock",
        background: true,
        brief: { ...clubBrief, creatorAngle: "" },
        clubPosts: validPosts,
      }),
    });
    assert.equal(startConvRes.status, 202);
    const startJob = (await startConvRes.json()) as { job: { id: string } };
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${url}/api/jobs/${startJob.job.id}`)).json()) as {
        status: string;
      };
      if (j.status !== "running") {
        assert.equal(j.status, "done");
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    const convAfterStart = (await (await fetch(`${url}/api/conversations/${convId}`)).json()) as {
      snapshot: { runId: string; status: string };
    };
    assert.equal(convAfterStart.snapshot.status, "AWAITING_BRIEF_ANGLE");

    const ansRes = await fetch(`${url}/api/runs/${convAfterStart.snapshot.runId}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ angle: "Tổng hợp nhanh tin nổi bật tuần này cho tân sinh viên" }),
    });
    assert.equal(ansRes.status, 200);
    const ansData = (await ansRes.json()) as {
      snapshot: { status: string; sources: Array<{ sourceId: string }> };
    };
    assert.equal(ansData.snapshot.status, "AWAITING_OUTLINE_APPROVAL");
    assert.ok(ansData.snapshot.sources.some((s) => s.sourceId === "CLUB01"));

    // Resume on AWAITING_OUTLINE_APPROVAL returns cleanly
    const resRes = await fetch(`${url}/api/runs/${convAfterStart.snapshot.runId}/resume`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(resRes.status, 200);

    // 5. GET /api/club-news validates dates and reads weekly archive
    const badNewsRes = await fetch(`${url}/api/club-news?from=2026-12-10&to=2026-12-01`);
    assert.equal(badNewsRes.status, 400);

    const { saveClubScanBundle, validateScanWindow } = await import("../src/club-news/scan.ts");
    const win = validateScanWindow("2026-11-30", "2026-12-06");
    saveClubScanBundle(path.join(runsDir, "_club-news"), {
      scannedAt: "2026-12-02T09:30:00.000Z",
      window: win,
      results: [
        {
          clubId: "coc-sai-gon",
          clubName: "Cóc Sài Gòn",
          sourceKind: "club_website" as const,
          window: win,
          scannedAt: "2026-12-02T09:30:00.000Z",
          status: "complete",
          posts: validPosts,
          errors: [],
        },
      ],
    });

    const newsRes = await fetch(`${url}/api/club-news?from=2026-11-30&to=2026-12-06`);
    assert.equal(newsRes.status, 200);
    const newsData = (await newsRes.json()) as {
      allSucceeded: boolean;
      clubs: Array<{ clubId: string; status: string }>;
      posts: Array<{ title: string }>;
    };
    assert.equal(newsData.allSucceeded, true);
    assert.equal(newsData.clubs[0].clubId, "coc-sai-gon");
    assert.equal(newsData.posts.length, 1);
    assert.equal(newsData.posts[0].title, "Workshop Video Ngắn 2026");
  } finally {
    server.close();
  }
});

test("Local Web Studio manages multi-source registry (/api/news-sources & /api/clubs), scans via /api/news/scan, and matches backend selectable rules", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-clubs-reg-runs-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-clubs-reg-out-"));
  const tempEnvPath = path.join(runsDir, ".env.tavily");
  const clubsFilePath = path.join(runsDir, "clubs.json");
  fs.writeFileSync(tempEnvPath, "MODEL_API_KEY=dummy-key\nSEARCH_API_KEY=tvly-web-test\n", "utf8");

  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    envFilePath: tempEnvPath,
    clubsFilePath,
    baseDir: process.cwd(),
    clubScanFetchImpl: (async (u: string | URL | Request, init?: RequestInit) => {
      const target = String(u);
      if (target.endsWith("/extract")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                url: "https://facebook.com/fcodefpt/posts/ai-2026",
                raw_content:
                  "CLB Lập trình F-Code tổ chức AI Workshop 2026 với đầy đủ thông tin thời gian, địa điểm và nội dung thực hành.",
              },
            ],
            failed_results: [
              {
                url: "https://facebook.com/fcodefpt/posts/failed-2026",
                error: "Timeout extracting page",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const reqBody = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      return new Response(
        JSON.stringify({
          results: reqBody.query?.includes("F-Code")
            ? [
                {
                  title: "F-Code AI Workshop 2026",
                  url: "https://facebook.com/fcodefpt/posts/ai-2026",
                  content: "Snippet AI Workshop 2026.",
                  published_date: "2026-12-01",
                },
                {
                  title: "F-Code Failed Extract",
                  url: "https://facebook.com/fcodefpt/posts/failed-2026",
                  content: "Snippet bài bị lỗi extract.",
                  published_date: "2026-12-01",
                },
              ]
            : [
                {
                  title: "Cóc Sài Gòn Event 2026",
                  url: "https://cocsaigon.club/project/demo-2026",
                  content: "Snippet Cóc Sài Gòn.",
                  published_date: "2026-12-01",
                },
              ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch,
  });

  try {
    const html = await (await fetch(`${url}/`)).text();
    assert.ok(html.includes("Bản tin công nghệ"));
    assert.ok(html.includes("Quản lý Nguồn tin"));
    assert.ok(html.includes("Quét tin"));

    const getRes = await fetch(`${url}/api/news-sources`);
    assert.equal(getRes.status, 200);
    const getBody = (await getRes.json()) as { sources: Array<{ id: string }>; clubs: Array<{ clubId: string }> };
    assert.equal(getBody.clubs.length, 1);
    assert.equal(getBody.sources.length, 1);

    const postRes = await fetch(`${url}/api/news-sources`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "f-code",
        name: "F-Code",
        provider: "tavily",
        queries: ["F-Code AI Workshop 2026"],
        includeDomains: ["facebook.com"],
      }),
    });
    assert.equal(postRes.status, 200);
    const postBody = (await postRes.json()) as { created: boolean; clubs: Array<{ clubId: string }>; sources: Array<{ id: string }> };
    assert.equal(postBody.created, true);
    assert.equal(postBody.sources.length, 2);

    const patchRes = await fetch(`${url}/api/clubs/coc-sai-gon`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = (await patchRes.json()) as { club: { enabled: boolean } };
    assert.equal(patchBody.club.enabled, false);

    // Only F-Code is enabled -> scan hits F-Code only (partial because 1 extract failed, 1 article succeeded)
    const scanRes = await fetch(`${url}/api/news/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ latest: 3 }),
    });
    assert.equal(scanRes.status, 200);
    const scanBody = (await scanRes.json()) as {
      refreshed: boolean;
      archiveStatus: string;
      clubs: Array<{ clubId: string }>;
      posts: Array<{ clubId: string; title: string; selectable: boolean; contentStatus: string }>;
    };
    assert.equal(scanBody.refreshed, true);
    assert.equal(scanBody.archiveStatus, "partial_or_failed");
    assert.equal(scanBody.clubs.length, 1);
    assert.equal(scanBody.clubs[0].clubId, "f-code");
    const goodScanPost = scanBody.posts.find((p) => p.title === "F-Code AI Workshop 2026");
    const badScanPost = scanBody.posts.find((p) => p.title === "F-Code Failed Extract");
    assert.equal(goodScanPost?.selectable, true);
    assert.equal(goodScanPost?.contentStatus, "article_text");
    assert.equal(badScanPost?.selectable, false);
    assert.equal(badScanPost?.contentStatus, "unavailable");

    // GET /api/news returns enriched selectable flag matching backend rules
    const listRes = await fetch(`${url}/api/news?from=2026-11-30&to=2026-12-06`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      posts: Array<{ title: string; selectable: boolean; effectiveContentStatus: string }>;
    };
    assert.equal(listBody.posts.find((p) => p.title === "F-Code AI Workshop 2026")?.selectable, true);
    assert.equal(listBody.posts.find((p) => p.title === "F-Code Failed Extract")?.selectable, false);

    // POST /api/runs rejects snippet_only items directly
    const badRunRes = await fetch(`${url}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mock",
        brief: {
          topic: "Test Web Snippet Block",
          audience: "Dev",
          targetMinutes: 3,
          creatorAngle: "Góc nhìn kiểm chứng web",
        },
        newsItems: [
          {
            clubId: "f-code",
            url: "https://facebook.com/fcodefpt/posts/snip",
            title: "Snippet Only",
            text: "Snippet đủ dài 10 ký tự nhưng chưa trích xuất bài gốc.",
            sourceKind: "tavily_discovery",
            contentStatus: "snippet_only",
            retrievedAt: "2026-12-02T03:00:00Z",
          },
        ],
      }),
    });
    assert.equal(badRunRes.status, 400);

    const delRes = await fetch(`${url}/api/news-sources/f-code`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    const delBody = (await delRes.json()) as { deleted: boolean; sources: Array<{ id: string }> };
    assert.equal(delBody.deleted, true);
    assert.equal(delBody.sources.length, 1);
  } finally {
    server.close();
  }
});

test("Local Web Studio saves masked 9Router settings and renders video for approved run", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-9r-runs-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-9r-out-"));
  const tempEnvPath = path.join(runsDir, ".env.web9r");
  fs.writeFileSync(tempEnvPath, "MODEL_API_KEY=dummy-model\n", "utf8");

  const fakeExecRunner = async (command: string, args: string[]) => {
    const bin = path.basename(command).toLowerCase();
    if (bin.includes("ffprobe")) {
      const target = args[args.length - 1];
      if (target.endsWith(".mp4")) {
        return {
          stdout: JSON.stringify({
            streams: [
              { codec_type: "video", codec_name: "h264", width: 1920, height: 1080 },
              { codec_type: "audio", codec_name: "aac" },
            ],
            format: { duration: "20.000" },
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          streams: [{ codec_type: "audio", codec_name: "pcm_s16le" }],
          format: { duration: "5.000" },
        }),
        stderr: "",
      };
    }
    const outPath = args[args.length - 1];
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, "FAKE_WEB_VIDEO");
    return { stdout: "", stderr: "" };
  };

  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    envFilePath: tempEnvPath,
    baseDir: process.cwd(),
    videoRenderOverrides: { execRunner: fakeExecRunner },
  });

  try {
    const html = await (await fetch(`${url}/`)).text();
    assert.ok(html.includes("Dựng video"));
    assert.ok(html.includes("NINEROUTER") || html.includes("9Router"));

    const saveRes = await fetch(`${url}/api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        IMAGE_PROVIDER: "9router",
        NINEROUTER_URL: "http://127.0.0.1:20128",
        NINEROUTER_API_KEY: "9r-secret-web-token",
        NINEROUTER_IMAGE_MODEL: "gemini-3.1-flash-image",
        NINEROUTER_TTS_MODEL: "edge-tts/vi-VN-HoaiMyNeural",
      }),
    });
    assert.equal(saveRes.status, 200);

    const getSettingsRes = await fetch(`${url}/api/settings`);
    assert.equal(getSettingsRes.status, 200);
    const settingsText = await getSettingsRes.text();
    assert.equal(settingsText.includes("9r-secret-web-token"), false);
    const settingsJson = JSON.parse(settingsText) as {
      imageProvider: string;
      nineRouterUrl: string;
      hasNineRouterKey: boolean;
      nineRouterTtsModel: string;
    };
    assert.equal(settingsJson.imageProvider, "9router");
    assert.equal(settingsJson.nineRouterUrl, "http://127.0.0.1:20128");
    assert.equal(settingsJson.hasNineRouterKey, true);
    assert.equal(settingsJson.nineRouterTtsModel, "edge-tts/vi-VN-HoaiMyNeural");

    const createRunRes = await fetch(`${url}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mock",
        brief: {
          topic: "Kiểm thử Web Studio Dựng Video",
          audience: "Dev Việt Nam",
          targetMinutes: 2,
          creatorAngle: "Trực quan từng cảnh 16:9",
          previousScripts: [],
        },
      }),
    });
    assert.equal(createRunRes.status, 201);
    const { snapshot: s1 } = (await createRunRes.json()) as { snapshot: { runId: string } };

    const outRes = await fetch(`${url}/api/runs/${s1.runId}/approve-outline`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1 }),
    });
    const outBody = (await outRes.json()) as {
      snapshot: { report?: { warnings?: Array<{ warningId: string; requiresDecision: boolean }> } };
    };

    // Unapproved run is blocked
    const blockedRender = await fetch(`${url}/api/runs/${s1.runId}/render-video`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "mock" }),
    });
    assert.equal(blockedRender.status, 400);

    const decisions = (outBody.snapshot.report?.warnings ?? [])
      .filter((w) => w.requiresDecision)
      .map((w) => ({
        warningId: w.warningId,
        action: "acknowledge",
        reason: "Xác nhận kiểm thử Web Studio render video",
      }));

    const appRes = await fetch(`${url}/api/runs/${s1.runId}/approve-final`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftVersion: 1, reportVersion: 1, decisions }),
    });
    assert.equal(appRes.status, 200);

    const okRender = await fetch(`${url}/api/runs/${s1.runId}/render-video`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "mock" }),
    });
    assert.equal(okRender.status, 200);
    const renderBody = (await okRender.json()) as {
      manifest: { resolution: string; files: { video: string; subtitles: string } };
    };
    assert.equal(renderBody.manifest.resolution, "1920x1080");
    assert.ok(fs.existsSync(renderBody.manifest.files.video));
    assert.ok(fs.existsSync(renderBody.manifest.files.subtitles));

    const getRun = (await (await fetch(`${url}/api/runs/${s1.runId}`)).json()) as {
      videoManifest: { resolution: string } | null;
    };
    assert.equal(getRun.videoManifest?.resolution, "1920x1080");
  } finally {
    server.close();
  }
});

test("Web Studio & config audit regressions: SSRF host-change guards for Search/Gemini, IPv6/userinfo rejection, parseDotEnv Windows paths, and doctor invalid provider resilience", async () => {
  // 1. parseDotEnv unescapes Windows backslashes in double-quoted values
  const parsedEnv = parseDotEnv('FFMPEG_PATH="C:\\\\Program Files\\\\ffmpeg\\\\bin\\\\ffmpeg.exe"\n');
  assert.equal(parsedEnv.FFMPEG_PATH, "C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe");

  // 2. runDoctorDiagnostics degrades gracefully on invalid IMAGE_PROVIDER in .env
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-sec-audit-"));
  const badEnv = path.join(tmpDir, ".env.bad");
  fs.writeFileSync(badEnv, "IMAGE_PROVIDER=invalid_provider\n", "utf8");
  const badDoc = runDoctorDiagnostics({ baseDir: process.cwd(), envFilePath: badEnv, preferFileEnv: true });
  assert.equal(badDoc.liveReadyCore, false);
  assert.ok(badDoc.checks.some((c) => c.name === "config:error" && !c.ok));

  // 3. Web Studio SSRF guards: block SEARCH_BASE_URL/GEMINI_BASE_URL host switch without key, block IPv4-mapped IPv6 & userinfo
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-ssrf-runs-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-ssrf-out-"));
  const envFilePath = path.join(runsDir, ".env.ssrf");
  fs.writeFileSync(
    envFilePath,
    [
      "MODEL_API_KEY=sk-model-123456",
      "SEARCH_API_KEY=tvly-search-123456",
      "GEMINI_API_KEY=AIza-gemini-123456",
    ].join("\n") + "\n",
    "utf8",
  );
  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    envFilePath,
    baseDir: process.cwd(),
  });
  try {
    for (const badBody of [
      { SEARCH_BASE_URL: "https://evil.example.com" },
      { GEMINI_BASE_URL: "https://evil.example.com" },
      { MODEL_BASE_URL: "https://[::ffff:127.0.0.1]/v1", MODEL_API_KEY: "sk-new" },
      { MODEL_BASE_URL: "https://user:pass@api.deepseek.com/v1", MODEL_API_KEY: "sk-new" },
      { NINEROUTER_URL: "http://user:pass@localhost:20128/v1" },
    ]) {
      const res = await fetch(`${url}/api/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(badBody),
      });
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
    }
  } finally {
    server.close();
  }
});
