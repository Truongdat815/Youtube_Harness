import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_TRANSITIONS,
  ClaimSchema,
  CreatorBriefSchema,
  DraftBundleSchema,
  OutlineSchema,
  ReviewDecisionSchema,
  SourceSchema,
  assertValidTransition,
  isValidTransition,
} from "../src/contracts.ts";
