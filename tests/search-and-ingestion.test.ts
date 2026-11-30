import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MockSearchAdapter,
  TavilySearchAdapter,
  buildPublicSearchQueries,
  collectSourcesForBrief,
} from "../src/adapters/search.ts";
import {
  chunkReferenceText,
  deduplicateSourcesAndOrigins,
  ingestReferenceFiles,
  loadPreviousScripts,
  loadSourcesInputFile,
} from "../src/ingestion.ts";
import { CreatorBriefSchema } from "../src/contracts.ts";

test("buildPublicSearchQueries builds max 3 queries strictly from public brief fields", () => {
  const brief = CreatorBriefSchema.parse({
    topic: "Vì sao bầu trời có màu xanh?",
    audience: "Học sinh",
    targetMinutes: 5,
    creatorAngle: "Trực quan",
    referenceFiles: ["fixtures/reference-notes/creator-physics-note.md"],
    researchQuestions: ["Q1 tán xạ", "Q2 mắt người", "Q3 hoàng hôn", "Q4 thừa"],
  });
  const queries = buildPublicSearchQueries(brief);
  assert.equal(queries.length, 3);
  assert.equal(queries.some((q) => q.includes("creator-physics-note")), false);
});

test("chunkReferenceText splits paragraphs and overly long blocks", () => {
  const longText = "Đoạn 1 ngắn.\n\n" + "a".repeat(1200);
  const chunks = chunkReferenceText(longText, 500);
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0], "Đoạn 1 ngắn.");
});

test("ingestReferenceFiles loads .md file as internal source with passages", () => {
  const { sources, passages } = ingestReferenceFiles([
    "fixtures/reference-notes/creator-physics-note.md",
  ]);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].visibility, "internal");
  assert.ok(passages.length >= 2);
});

test("ingestReferenceFiles rejects non-.txt/.md extensions", () => {
  assert.throws(
    () => ingestReferenceFiles(["notes.pdf"]),
    /định dạng \.txt hoặc \.md/,
  );
});

test("loadPreviousScripts reads demo .md and .txt scripts into paragraphs", () => {
  const loaded = loadPreviousScripts([
    "fixtures/previous-scripts/old-light-scattering.md",
    "fixtures/previous-scripts/old-weather-myths.txt",
  ]);
  assert.equal(loaded.length, 2);
  assert.ok(loaded[0].paragraphs.length >= 3);
  assert.ok(loaded[1].paragraphs.length >= 3);
});

test("deduplicateSourcesAndOrigins merges originId for near-identical reposts", () => {
  const { sources } = deduplicateSourcesAndOrigins(
    [
      {
        sourceId: "S1",
        title: "Original",
        url: "https://origin.example.org/article",
        originId: "origin:orig",
        visibility: "public",
      },
      {
        sourceId: "S2",
        title: "Repost",
        url: "https://repost.example.net/copy",
        originId: null,
        visibility: "public",
      },
    ],
    [
      {
        passageId: "P1",
        sourceId: "S1",
        text: "Các phân tử khí nitơ và oxy trong khí quyển tán xạ ánh sáng xanh bước sóng ngắn hiệu quả hơn ánh sáng đỏ.",
      },
      {
        passageId: "P2",
        sourceId: "S2",
        text: "Các phân tử khí nitơ và oxy trong khí quyển tán xạ ánh sáng xanh bước sóng ngắn hiệu quả hơn ánh sáng đỏ.",
      },
    ],
  );
  assert.equal(sources[1].originId, "origin:orig");
});

test("collectSourcesForBrief retries once on transient timeout and marks complete", async () => {
  const brief = CreatorBriefSchema.parse({
    topic: "Vì sao bầu trời có màu xanh?",
    audience: "Học sinh",
    targetMinutes: 5,
    creatorAngle: "Trực quan",
    researchQuestions: ["Cơ chế tán xạ Rayleigh"],
  });
  const adapter = new MockSearchAdapter({
    failOnceQueries: ["Vì sao bầu trời có màu xanh?"],
  });
  const out = await collectSourcesForBrief({ brief, searchAdapter: adapter });
  assert.equal(out.searchStatus, "complete");
  assert.equal(out.searchLogs[0].attempts, 2);
  assert.equal(out.searchLogs[0].succeeded, true);
});

test("collectSourcesForBrief marks searchStatus=incomplete after retry fails", async () => {
  const brief = CreatorBriefSchema.parse({
    topic: "Vì sao bầu trời có màu xanh?",
    audience: "Học sinh",
    targetMinutes: 5,
    creatorAngle: "Trực quan",
  });
  const adapter = new MockSearchAdapter({
    alwaysFailQueries: ["Vì sao bầu trời có màu xanh?"],
  });
  const out = await collectSourcesForBrief({ brief, searchAdapter: adapter });
  assert.equal(out.searchStatus, "incomplete");
  assert.equal(out.searchLogs[0].attempts, 2);
  assert.equal(out.searchLogs[0].succeeded, false);
  assert.ok(out.searchLogs[0].errorMessage?.includes("timeout"));
});

test("collectSourcesForBrief enforces max 8 public sources", async () => {
  const manyHits = Array.from({ length: 12 }, (_, idx) => ({
    title: `Source ${idx + 1}`,
    url: `https://example.org/doc-${idx + 1}`,
    originId: `origin:doc-${idx + 1}`,
    passageText: `Đoạn nội dung độc lập số ${idx + 1} về tán xạ ánh sáng trong tự nhiên.`,
  }));
  const brief = CreatorBriefSchema.parse({
    topic: "Tán xạ",
    audience: "Phổ thông",
    targetMinutes: 5,
    creatorAngle: "Góc nhìn",
  });
  const out = await collectSourcesForBrief({
    brief,
    searchAdapter: new MockSearchAdapter({ fixtureHits: manyHits }),
  });
  assert.equal(out.sources.filter((s) => s.visibility === "public").length, 8);
});

test("TavilySearchAdapter sends valid POST request and normalizes results", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};
  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        results: [
          {
            title: "NASA Science",
            url: "https://www.science.nasa.gov/ems/03_behaviors/?utm_source=test",
            content: "Rayleigh scattering scatters shorter blue wavelengths.",
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const adapter = new TavilySearchAdapter(
    { searchApiKey: "tvly-key", searchBaseUrl: "https://api.tavily.com/search", searchTimeoutMs: 5000 },
    fakeFetch,
  );
  const hits = await adapter.search("rayleigh scattering", { maxResults: 3 });
  assert.equal(capturedUrl, "https://api.tavily.com/search");
  assert.equal(capturedBody.api_key, "tvly-key");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, "https://science.nasa.gov/ems/03_behaviors");
});

test("TavilySearchAdapter surfaces HTTP 401 and AbortError timeouts clearly", async () => {
  const errFetch: typeof fetch = async () => new Response("Unauthorized", { status: 401 });
  const adapter = new TavilySearchAdapter(
    { searchApiKey: "bad", searchBaseUrl: "https://api.tavily.com/search", searchTimeoutMs: 5000 },
    errFetch,
  );
  await assert.rejects(() => adapter.search("test"), /HTTP 401/);

  const slowFetch: typeof fetch = async (_u, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const e = new Error("aborted");
        e.name = "AbortError";
        reject(e);
      });
    });
  const timeoutAdapter = new TavilySearchAdapter(
    { searchApiKey: "ok", searchBaseUrl: "https://api.tavily.com/search", searchTimeoutMs: 25 },
    slowFetch,
  );
  await assert.rejects(() => timeoutAdapter.search("slow"), /vượt quá thời gian chờ/);
});

test("loadSourcesInputFile validates and deduplicates fixtures/sources-conflict.json", () => {
  const loaded = loadSourcesInputFile("fixtures/sources-conflict.json");
  assert.ok(loaded.sources.length >= 6);
  assert.ok(loaded.passages.some((p) => p.passageId === "P07"));
});
