# AGENTS.md — Hướng dẫn ngữ cảnh chuẩn cho mọi AI Coding Agent

> **Đọc file này đầu tiên** trước khi phân tích, chỉnh sửa, thêm tính năng hoặc tối ưu bất kỳ phần nào của kho mã nguồn **YouTube Script Harness**.

---

## 1. Bản chất & Mục tiêu dự án
**YouTube Script Harness** là một hệ thống **Agent Harness** chạy local qua CLI (Node.js 24 + TypeScript + Zod + `node:test`) dùng để sản xuất **kịch bản YouTube giáo dục tiếng Việt có kiểm chứng bằng chứng**.

Mục tiêu cốt lõi:
- Từ `CreatorBrief` (chủ đề, khán giả, thời lượng, **góc nhìn riêng của creator**, tài liệu nội bộ `.txt`/`.md`, kịch bản cũ `.txt`/`.md`), hệ thống tạo:
  1. Kịch bản chia cảnh tiếng Việt (`script.md`) kèm gợi ý hình ảnh (`visualCue`) và ảnh minh họa storyboard sinh bởi **Google Gemini Image API**.
  2. Bảng mức độ bằng chứng kiểm chứng (`evidence.md`) phân loại 3 mức (`2+ nguồn`, `1 nguồn`, `chưa tìm thấy nguồn`) + cờ mâu thuẫn (`conflicts`) + đối chiếu lặp kịch bản cũ.
  3. Tiêu đề & mô tả YouTube kèm **duy nhất nguồn công khai** (`youtube-metadata.md`).
  4. Báo cáo kiểm toán máy đọc được (`run-report.json`).
- **Creator giữ quyền kiểm soát tuyệt đối** ở 2 cổng duyệt bắt buộc: duyệt dàn ý (`approve outline`) và duyệt cuối (`approve final`) theo đúng cặp phiên bản (`draftVersion` / `reportVersion`) cùng quyết định có lý do (`decisions.json`) cho từng cảnh báo biên tập còn mở.

---

## 2. Phân vai Công cụ & Model AI trong hệ thống
- **DeepSeek API (`src/adapters/model.ts`, `MODEL_API_KEY`, `MODEL_NAME=deepseek-chat`):**
  - Đảm nhận 5 vai trò suy luận/ngôn ngữ: `chat_brief` (trò chuyện lấy yêu cầu), `ask_brief` (hỏi bổ sung góc nhìn), `outline` (lập dàn ý), `writer` (viết & sửa kịch bản), `verifier` (trích xuất phát biểu và đối chiếu bằng chứng ở `temperature=0`).
- **Google Gemini Image API (`src/adapters/gemini-image.ts`, `GEMINI_API_KEY`, `GEMINI_IMAGE_MODEL=gemini-2.5-flash-image`):**
  - Sinh ảnh storyboard 16:9 cho từng cảnh từ `visualCue` (hỗ trợ cả `:generateContent` image modality lẫn `imagen-* :predict`).
- **Tavily Search API (`src/adapters/search.ts`, `SEARCH_API_KEY`):**
  - Tìm nguồn web công khai (tối đa 3 truy vấn công khai, 8 nguồn, thử lại 1 lần khi timeout).
- **Harness thuần TypeScript (Code quyết định 100% quy tắc):**
  - Kiểm tra Zod schema, xác thực ID nguồn & trích dẫn khớp văn bản tiếng Việt NFC, đếm nguồn theo `originId`, so lặp 5-token Jaccard ≥ 0.60, khóa chuyển trạng thái, khóa ngân sách 12 calls/chu kỳ và chặn xuất bản nếu vi phạm.

---

## 3. Quy tắc kỹ thuật bắt buộc (KHÔNG ĐƯỢC VI PHẠM)
1. **Runtime Node 24 native TypeScript (`erasableSyntaxOnly: true`):**
   - KHÔNG dùng TypeScript `enum`, `namespace`, hoặc constructor parameter properties (`constructor(private x: number)`).
   - Mọi import nội bộ PHẢI có đuôi `.ts` (ví dụ: `import { RunStore } from "./run-store.ts";`).
2. **Tách bạch Mock vs Live:**
   - `npm test` PHẢI chạy 100% ở chế độ `mock` không cần API key và không gọi mạng thật.
   - Chế độ `live` phải kiểm tra biến môi trường (`assertLiveEnvReady`) và báo đích danh tên biến thiếu trước khi gọi API.
   - Không bao giờ commit file `.env` hay in giá trị API key ra stdout/stderr/log.
3. **15 Bất biến (Hard Invariants) không được phá vỡ:** Xem chi tiết tại [docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md](docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md).
   - Thiếu `creatorAngle` -> dừng `AWAITING_BRIEF_ANGLE`, chưa gọi Writer.
   - Chưa duyệt dàn ý -> dừng `AWAITING_OUTLINE_APPROVAL`, chưa gọi Writer.
   - Chỉ `verdict === "supports"` mới tăng số nguồn hỗ trợ; `partial`, `unrelated`, `conflicts` không tăng số nguồn.
   - Hai URL cùng `originId` chỉ tính **1 nguồn**.
   - Nguồn `visibility: "internal"` chỉ hiện trong `evidence.md`, TUYỆT ĐỐI KHÔNG rò rỉ vào `youtube-metadata.md` hoặc search query.
   - Mọi thay đổi bản nháp (`revise`) hoặc tập nguồn (`recheck`) PHẢI hủy hiệu lực `finalApproval` ngay lập tức trước khi chạy tiếp.
   - Ghi nhận lượt gọi model (`recordModelCallBeforeSend`) và lưu snapshot nguyên tử *trước* khi gửi request.
   - Phiên ở trạng thái `NEEDS_REPAIR` không bao giờ tự gọi model khi mở lại CLI hoặc gọi `resume`.
   - `resume` sau checkpoint Writer (`DRAFT_READY_FOR_VERIFICATION`) phải chạy thẳng Verifier, KHÔNG gọi lại Writer.

---

## 4. Lệnh kiểm tra bắt buộc sau mọi thay đổi
Trước khi hoàn tất công việc hoặc commit, AI PHẢI chạy đủ 3 lệnh sau và đảm bảo đều pass:
```bash
npm run typecheck
npm test
npm run doctor
```

---

## 5. Bản đồ tài liệu đọc sâu cho AI
Đọc đúng tài liệu theo nhiệm vụ bạn đang làm:
- **Ngữ cảnh tổng thể & tầm nhìn:** [docs/ai-context/00-PROJECT-CONTEXT.md](docs/ai-context/00-PROJECT-CONTEXT.md)
- **Công cụ AI (DeepSeek, Gemini Image, Tavily):** [docs/ai-context/01-AI-TOOLS-AND-MODELS.md](docs/ai-context/01-AI-TOOLS-AND-MODELS.md)
- **Quy tắc code & 15 Bất biến hệ thống:** [docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md](docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md)
- **Bản đồ module & chữ ký hàm:** [docs/ai-context/03-MODULE-MAP-AND-API.md](docs/ai-context/03-MODULE-MAP-AND-API.md)
- **Quyết định thiết kế (ADR):** [docs/ai-context/04-DECISION-LOG-ADR.md](docs/ai-context/04-DECISION-LOG-ADR.md)
- **Chiến lược test & đánh giá Verifier:** [docs/ai-context/05-TESTING-AND-EVAL-GUIDE.md](docs/ai-context/05-TESTING-AND-EVAL-GUIDE.md)
- **Prompt mồi giao việc cho AI theo 5 thành viên:** [docs/ai-context/06-TEAMMATE-AI-PROMPTS.md](docs/ai-context/06-TEAMMATE-AI-PROMPTS.md)
- **Đặc tả Schema dữ liệu:** [docs/specs/DATA-CONTRACTS-SPEC.md](docs/specs/DATA-CONTRACTS-SPEC.md)
- **Đặc tả CLI & 4 file đầu ra:** [docs/specs/CLI-AND-EXPORT-SPEC.md](docs/specs/CLI-AND-EXPORT-SPEC.md)
- **Đặc tả Prompt & An toàn Prompt Injection:** [docs/specs/PROMPTS-AND-SAFETY-SPEC.md](docs/specs/PROMPTS-AND-SAFETY-SPEC.md)
- **Kiến trúc & Máy trạng thái:** [docs/architecture.md](docs/architecture.md), [docs/state-machine.md](docs/state-machine.md)
