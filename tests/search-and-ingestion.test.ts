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
