# 03 — Bản đồ Module, Luồng Dữ liệu & API Nội bộ

Tài liệu này là bản đồ tra cứu nhanh cho AI của từng thành viên để biết chính xác file nào chứa hàm nào mà không cần quét toàn bộ repo.

---

## 1. Luồng dữ liệu chính (End-to-End Pipeline)

```text
CreatorBrief (file JSON hoặc DeepSeek `chat`)
   │
   ▼ [Step 1: src/workflow/steps/brief-step.ts]
BriefCheckResult ──(thiếu angle)──▶ AWAITING_BRIEF_ANGLE ◀── `answer --angle`
   │ (đủ angle)
   ▼ [Step 2: src/workflow/steps/source-step.ts + src/adapters/search.ts + src/ingestion.ts]
Source[] + Passage[] + searchStatus + searchLogs
   │
   ▼ [Step 3: src/workflow/steps/outline-step.ts + src/adapters/model.ts(outline)]
Outline vN ──▶ AWAITING_OUTLINE_APPROVAL ◀── `revise outline` | `approve outline --version N`
   │ (đã duyệt dàn ý)
   ▼ [Step 4: src/workflow/steps/draft-step.ts + src/adapters/model.ts(writer)]
DraftBundle vM ──(lỗi schema/ID > 2 vòng)──▶ NEEDS_REPAIR
   │ (hợp lệ -> checkpoint DRAFT_READY_FOR_VERIFICATION)
   ▼ [Step 5: src/workflow/steps/verify-step.ts + src/evidence.ts + src/similarity.ts]
ReviewReport vK ──(lỗi kỹ thuật > 2 vòng)──▶ NEEDS_REPAIR
   │ (hết lỗi kỹ thuật)
   ▼
AWAITING_FINAL_APPROVAL ◀── `revise draft` | `recheck --sources` | `approve final --draft-version M --report-version K --decisions`
   │ (đã duyệt cuối)
   ▼ [Step 6: src/export.ts + optional src/workflow/steps/visual-step.ts (Gemini Image)]
output/{script.md, evidence.md, youtube-metadata.md, run-report.json, images/SXX.png}
```

---

## 2. Tra cứu nhanh từng file trong `src/`

### Cấu hình & Hằng số
- `src/constants.ts`: `WORKFLOW_LIMITS`, `SIMILARITY_DEFAULTS`, `BRIEF_ANGLE_QUESTIONS`, `DEFAULT_API_SETTINGS`, `PROMPT_VERSIONS`.
- `src/config.ts`: `parseDotEnv`, `loadDotEnvFile`, `loadConfig`, `getMissingLiveEnvVars`, `assertLiveEnvReady`.

### Contracts (Single Source of Truth)
- `src/contracts.ts`: Re-export tất cả schema/type từ `src/contracts/*` + `isValidTransition`, `assertValidTransition`.
- `src/contracts/common.ts`: `RunModeSchema`, `ModelRoleSchema`, `RunStatusSchema`, `ALLOWED_TRANSITIONS`, `SearchStatusSchema`, `VisibilitySchema`, `ClaimKindSchema`, `EvidenceVerdictSchema`, `EvidenceLevelSchema`, `WarningCategorySchema`, `DecisionActionSchema`.
- `src/contracts/brief.ts`: `CreatorBriefSchema`, `BriefQuestionSchema`, `BriefCheckResultSchema`.
- `src/contracts/source.ts`: `SourceSchema`, `PassageSchema`, `SearchQueryLogSchema`, `SourcesInputFileSchema`.
- `src/contracts/outline.ts`: `OutlineSceneSchema`, `OutlineSchema`.
- `src/contracts/draft.ts`: `DraftSceneSchema`, `DraftBundleSchema`, `GeneratedVisualSchema`.
- `src/contracts/evidence.ts`: `ClaimSchema`, `EvidenceLinkSchema`, `VerifierModelOutputSchema`, `ClaimAssessmentSchema`.
- `src/contracts/review.ts`: `SimilarityFlagSchema`, `TechnicalErrorSchema`, `EditorialWarningSchema`, `ReviewDecisionSchema`, `DecisionsFileSchema`, `ReviewReportSchema`.
- `src/contracts/run.ts`: `OutlineApprovalRecordSchema`, `FinalApprovalRecordSchema`, `BudgetStateSchema`, `RunEventSchema`, `RepairStateSchema`, `RunSnapshotSchema`.

### Tiện ích & Kho lưu phiên
- `src/utils/text.ts`: `normalizeUnicodeNfc`, `foldTypographicQuotes`, `collapseWhitespace`, `normalizeForQuoteCheck`, `normalizeForSimilarity`, `tokenizeByWhitespace`, `buildShingles`, `computeJaccardSimilarity`, `splitParagraphs`, `sha256Short`, `containsNormalizedQuote`.
- `src/utils/url.ts`: `normalizeUrl`, `extractDomain`, `deriveOriginIdFromUrl`.
- `src/utils/fs.ts`: `ensureDir`, `writeFileAtomic`, `writeJsonAtomic`, `readJsonFile`, `readTextFile`.
- `src/utils/ids.ts`: `generateRunId`, `formatSceneId`, `formatSourceId`, `formatPassageId`, `formatClaimId`, `makeWarningId`.
- `src/run-store.ts`: `RunStore` (`createRun`, `save`, `load`, `exists`, `listRunIds`, `appendEvent`, `recordModelCallBeforeSend`, `startNewBudgetCycle`).

### Thu thập nguồn & Adapters (Mock + Live)
- `src/ingestion.ts`: `chunkReferenceText`, `ingestReferenceFiles`, `loadPreviousScripts`, `deduplicateSourcesAndOrigins`, `loadSourcesInputFile`.
- `src/adapters/search.ts`: `SearchAdapter`, `buildPublicSearchQueries`, `MockSearchAdapter`, `TavilySearchAdapter`, `collectSourcesForBrief`, `createSearchAdapter`.
- `src/adapters/model.ts`: `ModelAdapter`, `MockModelAdapter`, `DeepSeekModelAdapter`, `createModelAdapter`.
- `src/adapters/gemini-image.ts`: `ImageAdapter`, `MockImageAdapter`, `GeminiImageAdapter`, `createImageAdapter`.
- `src/prompts/`: `guard.ts`, `brief.ts`, `outline.ts`, `writer.ts`, `verifier.ts`, `chat.ts`, `visual.ts`.

### Kiểm chứng, So lặp & Đánh giá
- `src/evidence.ts`: Re-export `src/evidence/location.ts`, `validators.ts`, `scoring.ts`, `warnings.ts`.
- `src/similarity.ts`: `compareParagraphPair`, `checkDraftAgainstPreviousScripts`.
- `src/verifier-eval.ts`: `VerifierBenchmarkDatasetSchema`, `scoreVerifierOutput`, `runVerifierBenchmark`, `renderVerifierEvalMarkdown`.
- `src/benchmark-compare.ts`: `summarizeReviewReport`, `evaluateDraftDirectSnapshot`, `buildBaselineComparison`, `renderBaselineComparisonMarkdown`.

### Điều phối Workflow, Hội thoại, Xuất file & CLI
- `src/workflow.ts`: `ScriptHarnessWorkflow` (`start`, `answer`, `approveOutline`, `reviseOutline`, `reviseDraft`, `recheck`, `resume`, `approveFinal`, `generateImages`, `export`, `show`).
- `src/workflow/guards.ts`: `transitionRunStatus`, `invalidateFinalApproval`, `markNeedsRepair`, `assertFinalApprovalEligible`, `assertExportEligible`.
- `src/chat-brief.ts`: `DeepSeekBriefChatSession`.
- `src/export.ts`: `exportApprovedRun` (dùng `src/export/script-md.ts`, `evidence-md.ts`, `metadata-md.ts`, `run-report-json.ts`).
- `src/doctor.ts`: `runDoctorDiagnostics`, `formatDoctorReport`, `checkFixtureIntegrity`.
- `src/history.ts`: `listRunSummaries`, `formatRunListTable`, `formatRunVersionHistory`.
- `src/cli.ts` & `src/cli/`: `parseCliArgs`, `formatRunStatusSummary`, `formatRunShowDetails`, `executeCli`.
