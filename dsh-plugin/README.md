# YouTube Script Harness — DeepSeek Harness (DSH) Native Bundle

Gói plugin native theo chuẩn **Cordis Bundle** của **DeepSeek Harness Desktop (`dsh`)** (tương thích cùng chuẩn kiến trúc với `ThinhTP204/harness-skills-plugin`).

## Thành phần đóng gói
- **1 Agent Preset riêng:** `YouTube Script Harness` (hiện ngay trong menu chọn mode của DeepSeek Harness Desktop; cấu hình đọc-chỉ trên file hệ thống để mọi thao tác buộc phải đi qua máy trạng thái của Harness, mặc định chạy `live` bằng chính model đang chọn trong phiên DSH qua `ctx.llm`).
- **12 Native DSH Tools:**
  - `ysh_clubs` — Quản lý danh sách CLB trong `clubs.json` (xem, thêm, sửa từ khóa/domain Tavily, bật/tắt, xóa CLB) ngay trong chat.
  - `ysh_scan_clubs` — Quét web tự động qua Tavily (cần `SEARCH_API_KEY` trong `.env`) cho toàn bộ CLB đang bật hoặc `clubIds` chỉ định (`latest`, `week`, `from`–`to`), tự lưu vào `runs/_club-news/`.
  - `ysh_club_news` — Đọc kho tin CLB theo tuần (`current` / `previous` hoặc `from`–`to`) kèm mã bài `postId`, link gốc và trạng thái ngày (hỗ trợ `refresh: true` / `latest` để quét Tavily trực tiếp).
  - `ysh_start` — Khởi tạo phiên từ `brief` / `briefFile` và tùy chọn `clubNewsSelection` / `clubPosts` / `clubNewsFile` (`live` mặc định dùng model phiên DSH, hoặc `mock`).
  - `ysh_answer` — Bổ sung `creatorAngle` khi phiên dừng ở Cổng 0 (`AWAITING_BRIEF_ANGLE`).
  - `ysh_approve_outline` — Duyệt dàn ý (Cổng 1) để gọi Writer + Verifier.
  - `ysh_revise` — Sửa dàn ý (`outline`) hoặc sửa bản nháp (`draft`) theo góp ý creator.
  - `ysh_recheck` — Kiểm chứng lại trên bộ nguồn mới.
  - `ysh_approve_final` — Duyệt cuối (Cổng 2) kèm quyết định có lý do.
  - `ysh_export` — Xuất đủ 4 file bàn giao (`script.md`, `evidence.md` có link gốc, `youtube-metadata.md`, `run-report.json`).
  - `ysh_show` & `ysh_list` — Xem chi tiết và liệt kê phiên.
- **Guardrails (`tools/pre-execute`):** Chặn đọc/lộ `.env`, chặn agent sửa tay `runs/*.json` hoặc `runs/_club-news/**`, và bắt buộc xác nhận người dùng tại `ysh_approve_outline` và `ysh_approve_final`.
- **Skill tích hợp (`skills/youtube-script-harness/SKILL.md`):** Nạp hướng dẫn quy trình theo nhu cầu.

## Cách import vào DeepSeek Harness Desktop (`dsh`)
1. Mở app **DeepSeek Harness Desktop**.
2. Vào **Settings → Plugins → Add / Import local plugin** và trỏ tới thư mục:
   ```
   d:\01_Du_an_nhom\Youtube_Harness\dsh-plugin
   ```
3. Bật plugin **YouTube Script Harness**, sau đó chọn mode **YouTube Script Harness** ngay trong menu mode ở khung chat.

## Kiểm thử plugin cục bộ
```bash
npm --prefix dsh-plugin test
```
