import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startHarnessWebServer } from "../src/web/server.ts";

test("Local Web Studio serves UI, doctor, chat, and full mock workflow API", async () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-runs-"));
  const outputBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-out-"));
  const { server, url } = await startHarnessWebServer({
    port: 0,
    runsDir,
    outputBaseDir,
    baseDir: process.cwd(),
  });

  try {
    // 1. UI HTML
    const uiRes = await fetch(`${url}/`);
    assert.equal(uiRes.status, 200);
    const html = await uiRes.text();
    assert.ok(html.includes("YouTube Script Harness Studio"));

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

    // 8. Chat endpoint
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
