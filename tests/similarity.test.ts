import test from "node:test";
import assert from "node:assert/strict";
import { checkDraftAgainstPreviousScripts, compareParagraphPair } from "../src/similarity.ts";
import { loadPreviousScripts } from "../src/ingestion.ts";
import type { DraftBundle } from "../src/contracts.ts";
