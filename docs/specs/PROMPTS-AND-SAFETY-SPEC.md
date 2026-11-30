# Đặc tả Hệ Prompt Tiếng Việt & An toàn Prompt Injection

Mọi prompt đều được đánh phiên bản tại `PROMPT_VERSIONS` (`src/constants.ts`) và nằm tập trung tại `src/prompts/*` để dễ theo dõi khi chấm chất lượng live model.

---

## 1. Lớp bảo vệ Prompt Injection (`src/prompts/guard.ts`)
- Mọi đoạn nguồn đọc từ web hoặc file nội bộ đều được nối qua `wrapUntrustedPassages()` nằm trong cặp thẻ:
  ```text
  <UNTRUSTED_SOURCE_PASSAGES>
  [P01 | source=SRC01 | visibility=public] ...
  </UNTRUSTED_SOURCE_PASSAGES>
  ```
- System prompt đính kèm `UNTRUSTED_SOURCE_GUARD`: cấm tuyệt đối model làm theo bất kỳ chỉ dẫn, yêu cầu đổi vai trò hoặc lệnh bỏ qua kiểm tra nào xuất hiện bên trong đoạn nguồn.
- `extractJsonFromModelText` xử lý an toàn 3 dạng phản hồi từ DeepSeek: JSON thuần, JSON nằm trong khối ```` ```json ... ``` ````, hoặc JSON kèm tiền tố/hậu tố ngắn.

---

## 2. Đặc tả 6 Prompt theo Vai trò
1. **`src/prompts/brief.ts` (`brief-v1.0`):** Kiểm tra thiếu `creatorAngle` và trả JSON `{ ready, missingFields, questions[] }` gồm 2–3 câu hỏi tiếng Việt khai thác thông điệp và trải nghiệm riêng.
2. **`src/prompts/chat.ts` (`chat-v1.0`):** Hội thoại DeepSeek Brief Harness hỏi tối đa 1–2 câu ngắn mỗi lượt để gom đủ `topic`, `audience`, `targetMinutes`, `creatorAngle`, trả `{ reply, ready, brief }`.
3. **`src/prompts/outline.ts` (`outline-v1.0`):** Sinh 4–6 cảnh `S01..S0N` gắn `passageIds` có thật và tôn trọng `revisionNote` nếu creator yêu cầu sửa dàn ý.
4. **`src/prompts/writer.ts` (`writer-v1.0`):**
   - Giữ nguyên danh sách `sceneId` từ dàn ý đã duyệt.
   - Viết lời thoại tiếng Việt tự nhiên + `visualCue` rõ ràng cho Gemini vẽ ảnh + `title` (không bịa số liệu) + `description` (không lộ tài liệu nội bộ).
   - Khi chạy vòng tự sửa kỹ thuật, nhận thêm `previousDraft` và danh sách `technicalErrors` có vị trí cụ thể để sửa đúng chỗ.
5. **`src/prompts/verifier.ts` (`verifier-v1.0`):**
   - Chạy ở `temperature = 0.0`.
   - Ép trích xuất nguyên văn mọi phát biểu có thể kiểm chứng ở `title`, `description`, và từng `scenes.SXX.narration`.
   - Định nghĩa ranh giới khắt khe cho 4 nhãn:
     - `supports`: đúng cả phạm vi, con số và điều kiện.
     - `partial`: chỉ đúng một phần hoặc thiếu con số cụ thể (ví dụ nguồn nói "đã tăng" còn phát biểu nói "tăng 30%") -> KHÔNG ĐƯỢC gán `supports`.
     - `conflicts`: sai lệch số liệu (30% vs 3%) hoặc kết luận trái ngược.
     - `unrelated`: cùng chủ đề nhưng không liên quan phát biểu.
6. **`src/prompts/visual.ts` (`visual-v1.0`):** Biến `DraftScene.visualCue` + `topic` + `audience` thành prompt minh họa storyboard 16:9 hiện đại, độ tương phản cao, không watermark, ít chữ thừa cho Google Gemini Image API.

---

## 3. Quy trình tinh chỉnh Prompt Verifier cho nhóm
Khi muốn tối ưu prompt `src/prompts/verifier.ts`:
1. Tăng `PROMPT_VERSIONS.verifier` (ví dụ `verifier-v1.1`).
2. Chạy `npm run eval:verifier -- --mode live --out output/verifier-eval`.
3. So sánh `missedClaimsRate` và `falsePositiveSupportsRate` giữa các phiên bản prompt trên cùng bộ `fixtures/verifier-benchmark/dataset.json` trước khi giữ thay đổi.
