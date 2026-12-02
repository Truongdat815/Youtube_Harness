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

export const BRIEF_ANGLE_QUESTIONS = [
  "Bạn muốn khán giả hiểu điều gì sau video?",
  "Bạn có ví dụ hay trải nghiệm riêng nào muốn kể?",
] as const;

export const DEFAULT_API_SETTINGS = {
  modelName: "deepseek-chat",
  modelBaseUrl: "https://api.deepseek.com/v1",
  modelTimeoutMs: 180_000,
  searchBaseUrl: "https://api.tavily.com/search",
  searchTimeoutMs: 15_000,
  imageProvider: "gemini" as const,
  geminiImageModel: "gemini-2.5-flash-image",
  geminiBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
  geminiTimeoutMs: 60_000,
  nineRouterUrl: "http://127.0.0.1:20128",
  nineRouterImageModel: "gemini-3.1-flash-image",
  nineRouterTtsModel: "edge-tts/vi-VN-HoaiMyNeural",
  nineRouterTimeoutMs: 60_000,
  ffmpegBin: "ffmpeg",
  ffprobeBin: "ffprobe",
  runsDir: "runs",
} as const;

export const PROMPT_VERSIONS = {
  brief: "brief-v1.0",
  outline: "outline-v1.0",
  writer: "writer-v1.0",
  verifier: "verifier-v1.0",
  visual: "visual-v1.0",
  chat: "chat-v1.0",
} as const;
