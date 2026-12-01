# YouTube Script Harness — Trợ lý kịch bản YouTube tiếng Việt có kiểm chứng

> 📘 **Người dùng mới?** Xem ngay **[Hướng dẫn sử dụng chi tiết (`HUONG-DAN-SU-DUNG.md`)](HUONG-DAN-SU-DUNG.md)** — hướng dẫn trọn bộ cả **3 cách chạy**: **Local Web Studio** (`npm run web`), **CLI**, và **DeepSeek Harness Desktop Plugin (`dsh-plugin/`)**.

Hệ thống local xây dựng theo kiến trúc **Agent Harness** cho quy trình sáng tạo kịch bản YouTube giáo dục tiếng Việt có kiểm chứng bằng chứng, chống trùng lặp kịch bản cũ, và sinh hình ảnh minh họa từng cảnh.

## Kiến trúc công nghệ (Live & Mock)

- **Runtime:** Node.js 24 (chạy TypeScript trực tiếp), TypeScript strict, Zod v4, `node:test`.
- **DeepSeek Harness (`MODEL_API_KEY` / `MODEL_NAME=deepseek-chat`):** Đảm nhận toàn bộ vai trò hội thoại lấy yêu cầu (`chat_brief`), hỏi chốt brief (`ask_brief`), lập dàn ý (`outline`), viết & sửa kịch bản (`writer`), và trích xuất/đối chiếu bằng chứng (`verifier`).
- **Tavily Search (`SEARCH_API_KEY`):** Thu thập nguồn công khai có kiểm soát (tối đa 3 truy vấn, 8 nguồn, thử lại 1 lần khi timeout, chuẩn hóa URL & gộp xuất xứ `originId`).
- **Google Gemini Image API (`GEMINI_API_KEY` / `GEMINI_IMAGE_MODEL=gemini-2.5-flash-image`):** Sinh hình ảnh minh họa 16:9 cho từng cảnh dựa trên `visualCue` (hỗ trợ cả `generateContent` image modality lẫn `imagen-*` `:predict`).
- **Kho phiên làm việc:** Lưu snapshot JSON nguyên tử (ghi file tạm cùng thư mục rồi đổi tên) hỗ trợ `resume` giữa bước và khóa ngân sách tối đa 12 lượt gọi model/lượt.

## Cài đặt & chạy nhanh (Không cần API key — chế độ `mock`)

```bash
npm install
npm run typecheck
npm test
node scripts/demo-mock.mjs
```

## Cấu hình chế độ Live (DeepSeek + Tavily + Gemini)

1. Sao chép file mẫu cấu hình:
   ```bash
   cp .env.example .env
   ```
2. Điền các API key thật của bạn vào `.env` (file `.env` đã nằm trong `.gitignore`):
   - `MODEL_API_KEY`: API key của DeepSeek (`MODEL_NAME=deepseek-chat`, `MODEL_BASE_URL=https://api.deepseek.com/v1`)
   - `SEARCH_API_KEY`: API key của Tavily Search
   - `GEMINI_API_KEY`: API key của Google AI Studio để tạo hình ảnh minh họa cảnh (`GEMINI_IMAGE_MODEL=gemini-2.5-flash-image`)
3. Chạy trò chuyện lấy yêu cầu với DeepSeek Harness:
   ```bash
   npm run chat -- --mode live --out my-brief.json --auto-start
   ```
4. Hoặc chạy trực tiếp từ file brief:
   ```bash
   npm run cli -- start --brief fixtures/brief.json --mode live
   ```
5. Tạo hình ảnh minh họa cảnh bằng Gemini API:
   ```bash
   npm run cli -- generate-images <run-id> --out output/live-run --mode live
   ```
6. Đánh giá Verifier bằng model thật (tách biệt với test mock):
   ```bash
   npm run eval:verifier -- --mode live --out output/verifier-eval
   ```

## Danh sách lệnh CLI (`script-harness`)

| Lệnh | Mục đích |
|---|---|
| `start --brief <file> --mode mock\|live` | Khởi tạo phiên, kiểm tra brief, thu thập nguồn và lập dàn ý |
| `chat --mode mock\|live --out <brief.json>` | Trò chuyện với DeepSeek Harness để tạo `CreatorBrief` |
| `show <run-id>` | Hiển thị dàn ý, bản nháp, bảng bằng chứng, cảnh báo và lỗi |
| `answer <run-id> --angle "..."` | Bổ sung góc nhìn creator khi phiên dừng ở `AWAITING_BRIEF_ANGLE` |
| `approve <run-id> outline --version <n>` | Duyệt dàn ý phiên bản `<n>` để chạy Writer + Verifier |
| `revise <run-id> outline\|draft --note "..."` | Yêu cầu sửa dàn ý hoặc bản nháp (hủy duyệt cuối cũ) |
| `resume <run-id>` | Tiếp tục từ snapshot hoàn tất gần nhất mà không gọi lặp Writer |
| `recheck <run-id> --sources <sources.json>` | Kiểm chứng lại bản nháp hiện tại trên bộ nguồn mới |
| `approve <run-id> final --draft-version <d> --report-version <r> --decisions <file>` | Duyệt cuối đúng cặp phiên bản và đủ quyết định cảnh báo |
| `export <run-id> --out <dir> [--with-images]` | Xuất đủ 4 file: `script.md`, `evidence.md`, `youtube-metadata.md`, `run-report.json` |
| `generate-images <run-id> --out <dir> --mode mock\|live` | Tạo ảnh storyboard cho từng cảnh bằng Gemini API |
| `eval-verifier --mode mock\|live` | Chấm Verifier trên bộ nhãn chuẩn do người gán |
| `compare-baseline --brief <file> --mode mock\|live` | So sánh viết trực tiếp vs sau Harness trên cùng brief và nguồn |
| `list` | Liệt kê tất cả các phiên đang lưu trong `runs/` |
| `history <run-id>` | Xem toàn bộ lịch sử phiên bản dàn ý/bản nháp/báo cáo và dòng sự kiện |
| `doctor` | Kiểm tra Node 24, trạng thái key DeepSeek/Tavily/Gemini và tính toàn vẹn fixtures |

## Tài liệu dự án

- [Kiến trúc hệ thống](docs/architecture.md)
- [Máy trạng thái & khôi phục sự cố](docs/state-machine.md)
- [Hướng dẫn chạy Live (DeepSeek + Tavily + Gemini)](docs/live-setup.md)
- [Kịch bản Demo 3–5 phút](docs/demo-3-5-min.md)
- [Phiếu kiểm chứng nhu cầu 3 Creator](docs/creator-validation-sheet.md)
- [Phân chia công việc nhóm 5 người](docs/team-division.md)

### Tài liệu Ngữ cảnh & Đặc tả dành cho AI của team
- **[AGENTS.md](AGENTS.md)** — Điểm vào ngữ cảnh chuẩn cho mọi AI (Antigravity, Codex, Cursor, Claude Code, Copilot)
- [Ngữ cảnh tổng thể & Lộ trình](docs/ai-context/00-PROJECT-CONTEXT.md)
- [Bản đồ Công cụ & Model AI (DeepSeek, Gemini Image, Tavily)](docs/ai-context/01-AI-TOOLS-AND-MODELS.md)
- [Quy tắc Code & 15 Bất biến Hệ thống](docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md)
- [Bản đồ Module & API Nội bộ](docs/ai-context/03-MODULE-MAP-AND-API.md)
- [Nhật ký Quyết định Kiến trúc (ADR)](docs/ai-context/04-DECISION-LOG-ADR.md)
- [Chiến lược Kiểm thử & Đánh giá Verifier](docs/ai-context/05-TESTING-AND-EVAL-GUIDE.md)
- [Bộ Prompt Mồi cho 5 Thành viên](docs/ai-context/06-TEAMMATE-AI-PROMPTS.md)
- [Đặc tả Data Contracts](docs/specs/DATA-CONTRACTS-SPEC.md)
- [Đặc tả CLI & 4 File Đầu ra](docs/specs/CLI-AND-EXPORT-SPEC.md)
- [Đặc tả Prompt & Chống Prompt Injection](docs/specs/PROMPTS-AND-SAFETY-SPEC.md)
