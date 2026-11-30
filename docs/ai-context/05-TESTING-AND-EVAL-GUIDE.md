# 05 — Chiến lược Kiểm thử & Đánh giá Verifier

Hệ thống có **3 lớp kiểm thử độc lập**. AI của các thành viên cần biết rõ mục đích từng lớp để chạy đúng lệnh và không trộn lẫn kết quả mock với live.

---

## Lớp 1: Unit Test & Mock HTTP Adapter Tests (`npm test`)
- Chạy bằng `node --test tests/*.test.ts` (hiện có **145 test**, thời gian chạy ~1.4 giây, 0 gọi mạng thật).
- Các file test chính:
  - `tests/config.test.ts`: `.env` parser, defaults DeepSeek/Tavily/Gemini, báo tên biến thiếu chế độ live.
  - `tests/contracts.test.ts`: Zod schema validation + bảng chuyển trạng thái `ALLOWED_TRANSITIONS`.
  - `tests/utils.test.ts`: chuẩn hóa NFC tiếng Việt, URL canonicalizer, atomic file write, shingle/Jaccard.
  - `tests/run-store.test.ts`: tạo/đọc/ghi snapshot, trừ ngân sách trước khi gửi, chu kỳ ngân sách.
  - `tests/search-and-ingestion.test.ts`: public-only query, retry 1 lần khi timeout, cap 8 nguồn, đọc `.txt`/`.md`, Tavily HTTP mock.
  - `tests/adapters-live-http.test.ts`: DeepSeek Chat Completions HTTP mock, Gemini `:generateContent` & Imagen `:predict` HTTP mock.
  - `tests/prompts.test.ts`: kiểm tra nội dung prompt cho cả 6 vai trò và thẻ `<UNTRUSTED_SOURCE_PASSAGES>`.
  - `tests/evidence.test.ts`: kiểm chứng trích dẫn, gộp `originId`, chỉ đếm `supports`, `conflicts`, `internalOnly`, `unknownOrigin`, `validateEditorialDecisions`.
  - `tests/similarity.test.ts`: khớp chính xác, 5-token Jaccard ≥ 0.60, bỏ qua đoạn < 12 token, trường hợp chưa có kịch bản cũ.
  - `tests/export.test.ts`: 4 renderer xuất file, lọc bỏ nguồn nội bộ khỏi `youtube-metadata.md`, escape dấu `|` trong bảng Markdown.
  - `tests/doctor-and-history.test.ts` & `tests/cli-edge-cases.test.ts`: kiểm tra không rò key, tham số CLI lỗi, `list`, `history`.

## Lớp 2: 14 Ca Nghiệm thu Mục 6 & E2E CLI (`tests/acceptance.test.ts`, `tests/cli-e2e.test.ts`)
- `tests/acceptance.test.ts` ánh xạ **1-đối-1** với bảng 14 ca kiểm thử trong tài liệu kế hoạch `.docx` (từ Acceptance 01 đến Acceptance 14) cộng thêm:
  - Security Invariant (không rò nguồn `internal` sang `youtube-metadata.md`)
  - Repair Loop (tự sửa thành công ở vòng 1)
  - Outline Revision (sửa dàn ý bắt buộc duyệt lại)
  - Prompt Injection trong đoạn nguồn (`tests/workflow-edge-cases.test.ts`)

## Lớp 3: Đánh giá Verifier bằng Model Thật & So sánh Baseline (Tách riêng khỏi Test Mock)
1. **Chấm Verifier trên bộ nhãn do người gán độc lập (`fixtures/verifier-benchmark/dataset.json`):**
   ```bash
   npm run eval:verifier -- --mode live --out output/verifier-eval
   ```
   - Đo 2 chỉ số bắt buộc theo Mục 3:
     - `missedClaimsRate` = số phát biểu bị bỏ sót / tổng số phát biểu chuẩn (có câu chỉ nằm ở `title`).
     - `falsePositiveSupportsRate` = số cặp bị gắn nhầm `supports` / tổng số cặp có nhãn chuẩn khác `supports` (`conflicts`, `partial`, `unrelated`).
   - Liệt kê từng ca sai kèm `modelName` và `promptVersion` tại `output/verifier-eval/verifier-eval-live.md`.
2. **So sánh Viết trực tiếp (v1) vs Sau Harness (v2):**
   ```bash
   npm run cli -- compare-baseline --brief fixtures/brief.json --mode live --out output/comparison
   ```
   - Dùng cùng `brief`, cùng `model`, cùng tập đoạn nguồn để đo chênh lệch số phát biểu có nguồn, số phát biểu thiếu nguồn, và số cảnh báo lặp.
