# Bản đồ phân chia công việc 5 thành viên & điểm nghiệm thu

| Thành viên | Phạm vi sở hữu | File chính | Test nghiệm thu chính |
|---|---|---|---|
| Người 1 | Contract, state machine, lưu phiên nguyên tử & hai điểm duyệt | `src/contracts.ts`, `src/contracts/*`, `src/run-store.ts`, `src/workflow.ts`, `src/workflow/*` | `tests/contracts.test.ts`, `tests/run-store.test.ts`, `tests/acceptance.test.ts` (Case 2, 10, 11, 12, 13) |
| Người 2 | Adapter tìm nguồn Tavily/Mock, đọc file `.txt`/`.md`, gộp xuất xứ `originId` | `src/adapters/search.ts`, `src/ingestion.ts`, `src/utils/url.ts` | `tests/search-and-ingestion.test.ts`, `tests/acceptance.test.ts` (Case 3, 5) |
| Người 3 | DeepSeek Model Adapter, Gemini Image Adapter, Brief, Chat, Outline & Writer | `src/adapters/model.ts`, `src/adapters/gemini-image.ts`, `src/chat-brief.ts`, `src/prompts/*` | `tests/adapters-live-http.test.ts`, `tests/prompts.test.ts`, `tests/chat-and-visuals.test.ts`, `tests/acceptance.test.ts` (Case 1, 8) |
| Người 4 | Kiểm chứng phát biểu, so lặp kịch bản cũ, bộ nhãn chuẩn & chấm Verifier live | `src/evidence.ts`, `src/evidence/*`, `src/similarity.ts`, `src/verifier-eval.ts`, `fixtures/verifier-benchmark/*` | `tests/evidence.test.ts`, `tests/similarity.test.ts`, `tests/verifier-eval.test.ts`, `tests/acceptance.test.ts` (Case 4, 6, 7) |
| Người 5 | CLI, xuất 4 file bàn giao, so sánh baseline, demo script & E2E | `src/cli.ts`, `src/cli/*`, `src/export.ts`, `src/export/*`, `src/benchmark-compare.ts`, `scripts/demo-mock.mjs` | `tests/export.test.ts`, `tests/cli-e2e.test.ts`, `tests/baseline-compare.test.ts`, `tests/acceptance.test.ts` (Case 9, 14) |
