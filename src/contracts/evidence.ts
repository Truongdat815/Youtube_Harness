import { z } from "zod";
import { ClaimKindSchema, EvidenceLevelSchema, EvidenceVerdictSchema } from "./common.ts";

export const ClaimLocationRegex = /^(title|description|scenes\.S\d{2,}\.narration)$/;

export const ClaimSchema = z.object({
  claimId: z.string().min(1),
  location: z.string().regex(
    ClaimLocationRegex,
    "location phải là title, description, hoặc scenes.SXX.narration",
  ),
  text: z.string().min(1),
  kind: ClaimKindSchema,
  briefAttribution: z.string().optional(),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const EvidenceLinkSchema = z.object({
  claimId: z.string().min(1),
  passageId: z.string().min(1),
  verdict: EvidenceVerdictSchema,
  rationale: z.string().optional(),
});
export type EvidenceLink = z.infer<typeof EvidenceLinkSchema>;

export const VerifierModelOutputSchema = z.object({
  claims: z.array(ClaimSchema),
  evidenceLinks: z.array(EvidenceLinkSchema),
});
export type VerifierModelOutput = z.infer<typeof VerifierModelOutputSchema>;
