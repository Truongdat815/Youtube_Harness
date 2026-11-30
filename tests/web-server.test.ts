import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
