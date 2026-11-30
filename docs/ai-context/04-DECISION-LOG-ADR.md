# 04 — Nhật ký Quyết định Kiến trúc (ADR — Architecture Decision Records)

Tài liệu này giải thích **TẠI SAO** hệ thống được thiết kế theo cách hiện tại (bao gồm cách xử lý 8 lỗ hổng được phát hiện từ bản kế hoạch `.docx` ban đầu) để AI của đồng đội không vô tình "refactor ngược" làm hỏng thiết kế.

---

## ADR-001: Tách 12 trạng thái tường minh & bảng `ALLOWED_TRANSITIONS`
- **Vấn đề trong kế hoạch gốc:** Chỉ nêu 3 trạng thái dừng (`AWAITING_OUTLINE_APPROVAL`, `AWAITING_FINAL_APPROVAL`, `NEEDS_REPAIR`), thiếu trạng thái chờ góc nhìn và checkpoint giữa Writer và Verifier.
- **Quyết định:** Khai báo đủ 12 trạng thái trong `RunStatusSchema` và bảng chuyển trạng thái hợp lệ `ALLOWED_TRANSITIONS`. Đặc biệt tách `DRAFT_READY_FOR_VERIFICATION` làm checkpoint bền vững ngay sau Writer.
- **Hệ quả:** `resume` sau khi CLI tắt đột ngột chạy thẳng Verifier mà không gọi lại Writer (`writerCalls === 1`); mọi nỗ lực nhảy cóc từ `NEEDS_REPAIR` sang `FINAL_APPROVED` hoặc `EXPORTED` bị chặn ngay tại tầng contract.

## ADR-002: DeepSeek làm Text Harness + Google Gemini làm Scene Visual Generator
- **Bối cảnh:** Người dùng chọn DeepSeek cho phần trò chuyện lấy yêu cầu & xử lý kịch bản/kiểm chứng, và Google Gemini API để tạo hình ảnh minh họa cho từng cảnh video.
- **Quyết định:** Tách 2 adapter độc lập (`ModelAdapter` cho DeepSeek OpenAI-compatible JSON và `ImageAdapter` cho Gemini `:generateContent` / Imagen `:predict`).
- **Hệ quả:** Sinh ảnh không tiêu tốn ngân sách 12 lượt gọi model của luồng kiểm chứng, có thể chạy riêng (`generate-images`) hoặc kèm xuất (`export --with-images`), và nếu thiếu `GEMINI_API_KEY` thì các lệnh văn bản vẫn chạy bình thường.

## ADR-003: Verifier gọi theo Batch thay vì gọi từng Claim lẻ
- **Vấn đề:** Trần ngân sách tự động là 12 lượt gọi model/chu kỳ. Nếu bản nháp có 12–15 phát biểu mà gọi model theo từng claim thì sẽ cháy ngân sách ngay vòng đầu.
- **Quyết định:** Một lượt gọi `verifier` (temperature = 0) trích xuất toàn bộ phát biểu và đối chiếu toàn bộ `claims × passages` cho cả `DraftBundle`.
- **Hệ quả:** Luồng chuẩn tốn chỉ ~3–4 lượt gọi (Outline: 1, Writer: 1, Verifier: 1; kể cả 2 vòng sửa kỹ thuật cũng chỉ ~5–7 lượt), nằm rất an toàn dưới trần 12 lượt.

## ADR-004: Chuẩn hóa Unicode NFC & Dấu câu khi xác thực Trích dẫn tiếng Việt
- **Vấn đề:** Khi LLM trích lại câu tiếng Việt từ `narration`, model thường đổi dấu ngoặc cong (`“”`) thành ngoặc thẳng (`""`), khác tổ hợp dấu NFC/NFD, hoặc bỏ dấu chấm cuối câu. Nếu so `includes()` thô sẽ gây lỗi kỹ thuật giả liên tục.
- **Quyết định:** `containsNormalizedQuote` chuẩn hóa Unicode NFC, gộp ngoặc/gạch ngang, gom khoảng trắng và có bước kiểm tra dự phòng bỏ dấu câu nhưng giữ nguyên toàn bộ chữ/số tiếng Việt có dấu.
- **Hệ quả:** Giảm mạnh false technical error trên tiếng Việt trong khi vẫn bắt chính xác 100% câu bịa không tồn tại tại vị trí khai báo.

## ADR-005: Định nghĩa rõ 6 nhóm Cảnh báo Biên tập bắt buộc có Decision
- **Vấn đề trong kế hoạch gốc:** Chưa quy định rõ `1 nguồn hỗ trợ` có chặn duyệt cuối không và `warningId` sinh như thế nào.
- **Quyết định:**
  - `two_plus_sources` và `one_source` là 2 mức bằng chứng hiển thị rõ trong bảng `evidence.md` (không chặn duyệt).
  - 6 nhóm sau sinh cảnh báo biên tập (`requiresDecision: true`) với `warningId` tất định (`W:<category>:<key>`):
    1. `unverified_claim` (0 nguồn hỗ trợ)
    2. `conflicting_evidence` (có nguồn mâu thuẫn)
    3. `internal_only_evidence` (chỉ có nguồn `internal`)
    4. `unknown_source_origin` (nguồn hỗ trợ có `originId: null`)
    5. `search_incomplete` (truy vấn tìm kiếm lỗi sau retry)
    6. `similarity_overlap` (đoạn trùng kịch bản cũ ≥ 0.60)
- **Hệ quả:** Ranh giới chặn `approve final` rõ ràng 100%, không còn tranh cãi giữa các module.

## ADR-006: Xử lý `originId === null` và Gộp Repost ở chế độ Live
- **Quyết định:**
  - Khi nguồn đã có `originId` giống nhau -> gộp tính 1 nguồn.
  - Ở chế độ live, gộp bổ sung qua URL chuẩn hóa (bỏ `utm_*`, `www.`, dấu `/`, `#`) VÀ phát hiện bài đăng lại gần giống nhau (5-token Jaccard ≥ 0.85).
  - Nếu nguồn thực sự có `originId === null`, vẫn tính là 1 key riêng (`unknown:<sourceId>`) NHƯNG bật `hasUnknownOrigin = true` để sinh cảnh báo buộc creator kiểm tra xuất xứ.

## ADR-007: Node.js 24 Native TypeScript không cần bước Build
- **Quyết định:** Chạy thẳng `.ts` bằng Node.js 24 (`node src/cli.ts`, `node --test tests/*.test.ts`) kết hợp `tsc --noEmit` để kiểm tra kiểu chặt.
- **Hệ quả:** Zero build step, khởi chạy tức thì trong demo 3–5 phút, giảm tối đa rủi ro lệch cấu hình giữa các máy Windows/macOS trong nhóm.
