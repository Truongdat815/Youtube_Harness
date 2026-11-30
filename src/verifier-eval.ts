import { z } from "zod";
import {
  ClaimKindSchema,
  CreatorBriefSchema,
  DraftBundleSchema,
  EvidenceVerdictSchema,
  PassageSchema,
  SourceSchema,
  VerifierModelOutputSchema,
  type VerifierModelOutput,
} from "./contracts.ts";
import type { ModelAdapter } from "./adapters/model.ts";
import { PROMPT_VERSIONS } from "./constants.ts";
import { containsNormalizedQuote, normalizeForSimilarity } from "./utils/text.ts";

export const ExpectedClaimSchema = z.object({
  expectedClaimId: z.string().min(1),
  location: z.string().min(1),
  text: z.string().min(1),
  kind: ClaimKindSchema,
});
export type ExpectedClaim = z.infer<typeof ExpectedClaimSchema>;

export const ExpectedLinkLabelSchema = z.object({
  expectedClaimId: z.string().min(1),
  passageId: z.string().min(1),
  expectedVerdict: EvidenceVerdictSchema,
});
export type ExpectedLinkLabel = z.infer<typeof ExpectedLinkLabelSchema>;
