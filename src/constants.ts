export const WORKFLOW_LIMITS = {
  maxSearchQueries: 3,
  maxSearchSources: 8,
  maxSearchRetries: 1,
  maxTechnicalRepairRounds: 2,
  maxModelCallsPerCycle: 12,
} as const;

export const SIMILARITY_DEFAULTS = {
  shingleSize: 5,
  minTokens: 12,
  jaccardThreshold: 0.6,
  repostDuplicateThreshold: 0.85,
} as const;
