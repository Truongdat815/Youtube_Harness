# Nhật ký Tiến độ & Bàn giao Phiên (Project Harness State)

> Tài liệu theo chuẩn **Cross-session Handoff** (`learnharness.org/tai-nguyen` & Slide Buổi 2). Mọi AI Agent hoặc thành viên mới mở phiên làm việc cần đọc file này cùng `AGENTS.md` và `feature_list.json` trước khi sửa code.

## Trạng thái Đã xác minh Hiện tại

- **Thư mục gốc kho lưu trữ:** `Youtube_Harness` (Node.js >= 24 native TypeScript, `erasableSyntaxOnly: true`)
- **Đường dẫn khởi động chuẩn:**
  - CLI: `npm run cli -- --help`
  - Local Web Studio: `npm run web` (`http://localhost:3456`)
  - Bootstrap & verify 1 lệnh: `bash init.sh`
- **Đường dẫn xác minh chuẩn:** `npm run typecheck && npm test && npm run doctor && npm --prefix dsh-plugin test`
- **Tính năng ưu tiên cao nhất đang hoàn thiện:** Tất cả 18/18 hạng mục trong `feature_list.json` đều `passes: true`. Sẵn sàng demo trực tiếp trên CLI, Web Studio và app DeepSeek Harness Desktop (`dsh-plugin/`).
- **Sự cố chặn hiện tại:** Không có (`.env` có sẵn DeepSeek API key chạy live; `SEARCH_API_KEY` Tavily và `GEMINI_API_KEY` là tùy chọn khi test live đầy đủ, mọi test tự động chạy 100% ở chế độ `mock`).

---

## Nhật ký Phiên

### Phiên 001 — Khởi tạo & Hoàn thiện Lõi Harness + CLI + Web Studio
- **Ngày:** 2026-11-30
- **Mục tiêu:** Xây dựng toàn bộ YouTube Script Harness theo kế hoạch triển khai (state machine 12 trạng thái, 15 bất biến, DeepSeek/Tavily/Gemini adapters, Verifier eval, CLI, Local Web Studio phong cách Gemini Web, tài liệu AI Context).
- **Đã hoàn thành:** 14 Acceptance Criteria (`AC-01`..`AC-14`), `SEC-01`, `WEB-01`, 147 unit/integration/E2E tests.
- **Commit:** `ab5e896`

### Phiên 002 — Xử lý toàn bộ GitHub Issue #1 & Kiểm toán sâu 4 mảng
- **Ngày:** 2026-12-01
- **Mục tiêu:** Sửa dứt điểm toàn bộ P0/P1/P2 từ GitHub Issue `#1` và rà soát sâu 4 mảng độc lập (Workflow/CLI, Evidence/Prompt/Export, Adapters/Live API, Web Studio/Bảo mật).
- **Đã hoàn thành:**
  - Sửa 4 lỗi P0 mới phát hiện (`web-conversations.json` sang `.web/conversations.json`, `originId: null` cấp nguồn, `GeneratedVisualSchema` cho phép `filePath: ""` khi có `error`, chặn `reviseOutline` lách `creatorAngle`).
  - Sửa toàn bộ P1/P2/P3 về `buildWriterPrompt` (`previousDraft`), `export` guard trước Gemini, `extractJsonFromModelText` (`<think>`), `TavilySearchAdapter`, `GeminiImageAdapter`, `DeepSeekBriefChatSession`, CSRF/SSRF/`.env` injection, và race conditions UI.
  - Đóng GitHub Issue `#1`.
- **Xác minh đã chạy:** `npm run typecheck` (0 lỗi), `npm test` (174/174 PASS), `npm run doctor` (PASS).
- **Commit:** `2e0b89f`, `f5f6f06`, `8cff107`, `ef5bc53`.

### Phiên 003 — Chuẩn hóa Project Harness (Gói A), DSH-Native Bundle (Gói B) & `fk_detect` UI Audit (Gói C)
- **Ngày:** 2026-12-01
- **Mục tiêu:** Hoàn thiện bộ khung 6 thành phần theo giáo trình Buổi 1–2 (`learnharness.org`), kiểm định UI bằng `fk_detect` đạt 0 anti-patterns, và đóng gói `dsh-plugin/` để import trực tiếp vào DeepSeek Harness Desktop (`dsh`).
- **Đã hoàn thành:**
  - `fk_detect` trên `src/web/ui.html`: sửa toàn bộ 4 phát hiện (`overused-font` -> `Be Vietnam Pro`, 2 `layout-transition`, `broken-image` lightbox) -> **0/44 anti-patterns**.
  - Tạo `feature_list.json`, `progress.md`, `init.sh`, `.hs.json`, `.dsh/skills/verify/SKILL.md`, `.dsh/skills/youtube-script-harness/SKILL.md`.
  - Tạo `dsh-plugin/` (Cordis Host Plugin + `cordis.patch.yml` + Agent Preset `YouTube Script Harness` + 9 tools + guardrails + apply-time smoke test).
- **Bước tốt nhất tiếp theo:** Import thư mục `dsh-plugin/` vào app DeepSeek Harness Desktop (`Settings > Plugins`) và chạy thử mode **YouTube Script Harness** trực tiếp trong app.

---

## Danh sách Kiểm tra Trạng thái Sạch (Clean State Checklist)

- [x] Đường dẫn khởi động chuẩn (`npm run cli`, `npm run web`) hoạt động bình thường.
- [x] Đường dẫn xác minh chuẩn (`npm run typecheck && npm test && npm run doctor`) pass 100%.
- [x] `fk_detect` trên `src/web/ui.html` đạt **0 anti-patterns**.
- [x] Tiến độ hiện tại được ghi lại đầy đủ trong `progress.md` và `feature_list.json`.
- [x] `.env` nằm ngoài Git (`git ls-files .env` rỗng), không lộ API key.
- [x] Phiên tiếp theo có thể tiếp tục trực tiếp từ repo mà không cần khôi phục thủ công.

---

## Rubric Evaluator (Đánh giá chất lượng theo `learnharness.org/tai-nguyen`)

| Hạng mục | Câu hỏi | Điểm (0–2) | Bằng chứng |
|---|---|---:|---|
| **Tính đúng đắn** | Hành vi triển khai có khớp 14 Acceptance Criteria & 15 bất biến không? | 2 | `tests/acceptance.test.ts`, `tests/issue-review-fixes.test.ts`, `tests/deep-audit-fixes.test.ts` |
| **Xác minh** | Các kiểm tra bắt buộc có thực sự chạy với bằng chứng không? | 2 | `typecheck` (0 lỗi), `npm test` (174+ PASS), `fk_detect` (0 lỗi), `dsh-plugin` smoke test |
| **Kỷ luật phạm vi** | Thay đổi có đúng trọng tâm dự án, không chèn thư viện thừa? | 2 | Chỉ dùng Node 24 native TS + Zod + `node:test`, zero runtime bloat |
| **Độ tin cậy** | Trạng thái có sống sót qua crash/resume và giữ nguyên bất biến không? | 2 | Atomic JSON writes, `pendingRepairCount`, `sourcesHash`, `NEEDS_REPAIR` không tự gọi model |
| **Khả năng bảo trì** | Mã nguồn và tài liệu có đủ rõ ràng cho nhóm 5 người & AI agent? | 2 | `AGENTS.md`, `CLAUDE.md`, `docs/ai-context/*`, `docs/specs/*`, `.hs.json`, `.dsh/skills/*` |
| **Sẵn sàng bàn giao** | Một phiên mới có thể tiếp tục chỉ từ các artifact trong repo không? | 2 | `feature_list.json` + `progress.md` + `init.sh` + `dsh-plugin/` |

- **Kết luận:** **Chấp nhận (12/12)**
