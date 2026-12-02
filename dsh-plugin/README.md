# YouTube Script Harness — DeepSeek Harness (DSH) Native Bundle

Gói plugin native theo chuẩn **Cordis Bundle** của **DeepSeek Harness Desktop (`dsh`)** (tương thích cùng chuẩn kiến trúc với `ThinhTP204/harness-skills-plugin`).

## Thành phần đóng gói
- **1 Agent Preset riêng:** `YouTube Script Harness` (hiện ngay trong menu chọn mode của DeepSeek Harness Desktop; cấu hình đọc-chỉ trên file hệ thống để mọi thao tác buộc phải đi qua máy trạng thái của Harness, mặc định chạy `live` bằng chính model đang chọn trong phiên DSH qua `ctx.llm`).
- **16 Native DSH Tools:**
  - `ysh_news_sources` *(bí danh: `ysh_clubs`)* — Quản lý danh sách Nguồn tin trong `news-sources.json` (`tavily`, `github_releases`, `github_trending`).
  - `ysh_scan_news` *(bí danh: `ysh_scan_clubs`)* — Quét trực tiếp GitHub Releases, GitHub Trending + README, và website qua Tavily Search + Extract.
  - `ysh_news` *(bí danh: `ysh_club_news`)* — Đọc kho Bản tin công nghệ theo tuần kèm `postId`, loại tin, mốc thời gian và trạng thái `selectable`.
  - `ysh_start` — Khởi tạo phiên từ `brief`/`briefFile` và `newsSelection`/`newsItems`/`newsFile` (hỗ trợ cả `clubNewsSelection`/`clubPosts`/`clubNewsFile`).
  - `ysh_answer` — Bổ sung `creatorAngle` khi phiên dừng ở Cổng 0 (`AWAITING_BRIEF_ANGLE`).
  - `ysh_approve_outline` — Duyệt dàn ý (Cổng 1) để gọi Writer + Verifier.
  - `ysh_revise` — Sửa dàn ý (`outline`) hoặc sửa bản nháp (`draft`) theo góp ý creator.
  - `ysh_recheck` — Kiểm chứng lại trên bộ nguồn mới.
  - `ysh_approve_final` — Duyệt cuối (Cổng 2) kèm quyết định có lý do.
  - `ysh_export` — Xuất đủ 4 file bàn giao (`script.md`, `evidence.md` có link gốc, `youtube-metadata.md`, `run-report.json`).
  - `ysh_render_video` — Dựng `video.mp4` (1920×1080 30fps), giọng đọc tiếng Việt qua 9Router TTS và `subtitles.srt` cho phiên đã duyệt cuối.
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
