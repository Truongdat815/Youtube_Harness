# Đặc tả Giao diện CLI & 4 Tài liệu Xuất bản giao

## 1. Quy ước chung của CLI (`src/cli.ts`)
- Exit code: `0` khi thành công, `1` khi có lỗi validation, sai trạng thái, thiếu biến môi trường live hoặc thiếu quyết định duyệt.
- Mọi lệnh hỗ trợ `--runs-dir <dir>` (mặc định `runs`) và `--json` (in JSON máy đọc được thay vì văn bản định dạng).
- Chế độ `--mode live` kiểm tra biến `.env` ngay từ đầu và báo đích danh biến thiếu (`MODEL_API_KEY`, `SEARCH_API_KEY`, `GEMINI_API_KEY`).

---

## 2. Danh mục đầy đủ 14 lệnh CLI

| Lệnh | Tham số chính | Hành vi & Kiểm soát |
|---|---|---|
| `start` | `--brief <json> [--mode mock\|live]` | Tạo phiên, kiểm tra brief -> nếu thiếu góc nhìn dừng `AWAITING_BRIEF_ANGLE`; nếu đủ -> thu thập nguồn -> lập dàn ý -> dừng `AWAITING_OUTLINE_APPROVAL`. |
| `chat` | `[--mode mock\|live] [--out brief.json] [--auto-start]` | Trò chuyện tương tác với **DeepSeek Brief Harness** cho đến khi hoàn chỉnh `CreatorBrief`, lưu file JSON và tùy chọn chạy `start` luôn. |
| `show` | `<run-id>` | In trạng thái, ngân sách, dàn ý vN, bản nháp vM, bảng bằng chứng, cảnh báo trùng lặp và lỗi kỹ thuật hiện hành. |
| `answer` | `<run-id> --angle "..."` | Bổ sung `creatorAngle` khi phiên ở `AWAITING_BRIEF_ANGLE` rồi chạy tiếp sang thu thập nguồn & lập dàn ý. |
| `approve outline` | `<run-id> outline --version <n> [--by creator]` | Kiểm tra đúng `outline.version`, mở chu kỳ ngân sách mới, chạy Writer -> checkpoint -> Verifier + Similarity. |
| `revise outline` | `<run-id> outline --note "..."` | Hủy `finalApproval`, mở chu kỳ ngân sách mới, sinh `outline` phiên bản mới và dừng ở `AWAITING_OUTLINE_APPROVAL`. |
| `revise draft` | `<run-id> draft --note "..."` | Hủy `finalApproval`, mở chu kỳ ngân sách mới, sinh `draft` phiên bản mới và chạy lại kiểm chứng. |
| `resume` | `<run-id>` | Tiếp tục từ snapshot gần nhất. Nếu đang ở `DRAFT_READY_FOR_VERIFICATION` -> chạy thẳng Verifier (Writer calls không tăng). Nếu đang ở `NEEDS_REPAIR` -> KHÔNG gọi model tự động. |
| `recheck` | `<run-id> --sources <sources.json>` | Hủy `finalApproval` NGAY LẬP TỨC, nạp nguồn mới, giữ nguyên `draftVersion`, sinh `reportVersion` mới. |
| `approve final` | `<run-id> final --draft-version <d> --report-version <r> [--decisions <json>] [--by creator]` | Từ chối nếu `NEEDS_REPAIR`, còn lỗi kỹ thuật, lệch cặp phiên bản hoặc thiếu lý do cho cảnh báo mở. |
| `export` | `<run-id> --out <dir> [--with-images] [--mode mock\|live]` | Kiểm tra toàn bộ điều kiện duyệt cuối rồi ghi nguyên tử 4 file đầu ra (và gọi Gemini/Mock sinh ảnh cảnh nếu bật `--with-images`). |
| `generate-images` | `<run-id> --out <dir> [--mode mock\|live]` | Sinh ảnh 16:9 cho từng cảnh trong bản nháp hiện tại qua Google Gemini Image API (live) hoặc SVG storyboard (mock). |
| `eval-verifier` | `[--dataset <json>] [--mode mock\|live] [--out <dir>]` | Chấm Verifier trên bộ nhãn chuẩn do người gán, lưu riêng báo cáo `.md` và `.json`. |
| `compare-baseline` | `[--brief <json>] [--mode mock\|live] [--out <dir>]` | Chạy và so sánh trực tiếp draft v1 (baseline) vs draft v2 (sau Harness + sửa). |
| `list` / `history` / `doctor` | `list`, `history <run-id>`, `doctor` | Liệt kê phiên, xem dòng sự kiện + lịch sử phiên bản, và kiểm tra sức khỏe môi trường live mà không lộ key. |

---

## 3. Đặc tả 4 Tài liệu Xuất bản giao (`src/export.ts`)

1. **`script.md` (`src/export/script-md.ts`):**
   - Tiêu đề video, thông tin phiên (`runId`, `draft vM`, `outline vN`, `report vK`, khán giả, thời lượng, góc nhìn creator).
   - Danh sách từng cảnh theo thứ tự với mốc thời gian cộng dồn (`00:00`, `00:40`, ...), lời thoại tiếng Việt, khối `> visualCue`, liên kết ảnh minh họa `![Hình minh họa cảnh S01](images/S01.png)` (nếu đã tạo ảnh) và danh sách `passageIds` gợi ý.
2. **`evidence.md` (`src/export/evidence-md.ts`):**
   - Bảng Markdown đầy đủ: Mã phát biểu, Vị trí (`Tiêu đề`, `Mô tả`, `Cảnh SXX`), Phát biểu nguyên văn, Loại (`fact`/`creator_view`), Mức bằng chứng, Cờ đặc biệt (`Có nguồn mâu thuẫn`, `Chỉ nguồn nội bộ`, `Xuất xứ chưa rõ`, `Từ brief`), Nguồn hỗ trợ (có nhãn `[internal]` nếu là nguồn nội bộ), và Quyết định của creator.
   - Danh mục chi tiết toàn bộ đoạn nguồn (cả `public` và `internal`).
   - Kết quả đối chiếu kịch bản cũ (hoặc `"Chưa có dữ liệu đối chiếu"`).
   - Tổng hợp quyết định cho mọi cảnh báo biên tập.
3. **`youtube-metadata.md` (`src/export/metadata-md.ts`):**
   - Tiêu đề cuối cùng, Mô tả video, Mốc thời gian Chapters, và **Danh sách nguồn tham khảo CÔNG KHAI** (đã gộp trùng `originId`, **TUYỆT ĐỐI loại trừ `visibility: "internal"`**).
4. **`run-report.json` (`src/export/run-report-json.ts`):**
   - Bản ghi JSON kiểm toán chứa `versions`, `outlineApproval`, `finalApproval`, `decisions`, `searchStatus`, `searchLogs`, `budget`, `summary`, `generatedVisuals`, `exportedFiles` và toàn bộ `events`.
