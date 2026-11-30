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
