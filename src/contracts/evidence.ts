import { z } from "zod";
import { ClaimKindSchema, EvidenceLevelSchema, EvidenceVerdictSchema } from "./common.ts";

export const ClaimLocationRegex = /^(title|description|scenes\.S\d{2,}\.narration)$/;

const optionalNullishString = z.preprocess(
  (v) => (v === null ? undefined : v),
  z.string().optional(),
);

export const ClaimSchema = z.object({
  claimId: z.string().trim().min(1),
  location: z.string().regex(
    ClaimLocationRegex,
    "location phải là title, description, hoặc scenes.SXX.narration",
  ),
  text: z.string().trim().min(1),
  kind: ClaimKindSchema,
  briefAttribution: optionalNullishString,
});
export type Claim = z.infer<typeof ClaimSchema>;

export const EvidenceLinkSchema = z.object({
  claimId: z.string().trim().min(1),
  passageId: z.string().trim().min(1),
  verdict: EvidenceVerdictSchema,
  rationale: optionalNullishString,
});
export type EvidenceLink = z.infer<typeof EvidenceLinkSchema>;

export const VerifierModelOutputSchema = z.object({
  claims: z.array(ClaimSchema),
  evidenceLinks: z.array(EvidenceLinkSchema),
});
export type VerifierModelOutput = z.infer<typeof VerifierModelOutputSchema>;

export const ClaimAssessmentSchema = z.object({
  claimId: z.string().min(1),
  location: z.string().min(1),
  text: z.string().min(1),
  kind: ClaimKindSchema,
  evidenceLevel: EvidenceLevelSchema,
  evidenceLabel: z.string().min(1),
  supportingOriginCount: z.number().int().min(0),
  supportingOriginIds: z.array(z.string()),
  supportingPassageIds: z.array(z.string()),
  supportingSourceIds: z.array(z.string()),
  conflictingPassageIds: z.array(z.string()),
  hasConflict: z.boolean(),
  internalOnly: z.boolean(),
  hasUnknownOrigin: z.boolean(),
  briefAttribution: z.string().optional(),
});
export type ClaimAssessment = z.infer<typeof ClaimAssessmentSchema>;
