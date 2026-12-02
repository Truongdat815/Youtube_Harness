# Hướng Dẫn Sử Dụng — YouTube Script Harness

> Tài liệu hướng dẫn chi tiết cách cài đặt, cấu hình và vận hành **YouTube Script Harness** theo cả **3 kênh**: **Local Web Studio**, **CLI**, và **Plugin native trong DeepSeek Harness Desktop (`dsh`)**.

---

## Mục lục

1. [Tổng quan & 3 cách chạy hệ thống](#1-tổng-quan--3-cách-chạy-hệ-thống)
2. [Yêu cầu hệ thống & Cài đặt nhanh](#2-yêu-cầu-hệ-thống--cài-đặt-nhanh)
3. [Cấu hình chế độ Mock vs Live (`.env`)](#3-cấu-hình-chế-độ-mock-vs-live-env)
4. [Cách 1: Dùng qua Local Web Studio (`npm run web`)](#4-cách-1-dùng-qua-local-web-studio-npm-run-web)
5. [Cách 2: Dùng qua Dòng lệnh CLI (`npm run cli`)](#5-cách-2-dùng-qua-dòng-lệnh-cli-npm-run-cli)
6. [Cách 3: Dùng trong App DeepSeek Harness Desktop (`dsh-plugin`)](#6-cách-3-dùng-trong-app-deepseek-harness-desktop-dsh-plugin)
7. [Quy trình 2 Cổng duyệt, 4 File đầu ra & Kiểm chứng bằng chứng](#7-quy-trình-2-cổng-duyệt-4-file-đầu-ra--kiểm-chứng-bằng-chứng)
8. [Khôi phục phiên (`resume`, `NEEDS_REPAIR`) & Xử lý lỗi thường gặp](#8-khôi-phục-phiên-resume-needs_repair--xử-lý-lỗi-thường-gặp)
9. [Bộ công cụ Harness dành cho thành viên nhóm & AI Agent](#9-bộ-công-cụ-harness-dành-cho-thành-viên-nhóm--ai-agent)

---

## 1. Tổng quan & 3 cách chạy hệ thống

**YouTube Script Harness** biến ý tưởng của creator (`CreatorBrief`) thành bộ kịch bản YouTube giáo dục tiếng Việt đã được kiểm chứng bằng chứng, chống lặp nội dung với kịch bản cũ, và kèm ảnh minh họa storyboard 16:9 cho từng cảnh.

Hệ thống thiết kế theo nguyên lý **Channel-Agnostic** — mọi giao diện đều đi qua **cùng 1 lõi máy trạng thái & 15 bất biến** (`src/workflow.ts`):

| Kênh sử dụng | Phù hợp với | Lệnh / Đường dẫn mở |
|---|---|---|
| **1. Local Web Studio** | Creator thao tác trực quan: chat lấy brief, xem dàn ý/kịch bản/bằng chứng trên Canvas, tải ảnh & 4 file | `npm run web` → `http://localhost:3456` |
| **2. Dòng lệnh CLI** | Demo nhanh, chạy script tự động, chấm điểm Verifier (`eval-verifier`), so sánh baseline | `npm run cli -- <lệnh>` |
| **3. DeepSeek Harness Desktop (`dsh`)** | Vận hành bằng ngôn ngữ tự nhiên ngay trong app DeepSeek Harness dưới mode riêng **`YouTube Script Harness`** | Import thư mục `dsh-plugin/` vào app `dsh` |

---

## 2. Yêu cầu hệ thống & Cài đặt nhanh

### Yêu cầu
- **Node.js `>= 24.0.0`** (hệ thống chạy trực tiếp TypeScript native của Node 24, không cần bước build).
- Kiểm tra phiên bản Node hiện tại:
  ```bash
  node -v
  ```

### Cài đặt & kiểm tra môi trường
```bash
# 1. Cài đặt dependency
npm install

# 2. Kiểm tra toàn bộ hệ thống (typecheck + 174 test mock + test dsh-plugin + doctor)
bash init.sh
```

Nếu dùng PowerShell trên Windows mà không chạy `bash`, bạn có thể chạy từng lệnh:
```powershell
npm run typecheck
npm test
npm --prefix dsh-plugin test
npm run doctor
```

> **Mẹo thử ngay không cần API key:** Chạy trọn luồng mẫu ở chế độ `mock`:
> ```bash
> npm run demo
> ```
> Kết quả 4 file mẫu + ảnh storyboard sẽ xuất ra thư mục `output/demo-mock/`.

---

## 3. Cấu hình chế độ Mock vs Live (`.env`)

- **Chế độ `mock`:** Không cần bất kỳ API key nào, không gọi mạng thật. Dùng để học quy trình, demo hoặc chạy bộ test tự động (`npm test`).
- **Chế độ `live`:** Kết nối API thật (DeepSeek / OpenAI-compatible + Tavily Search + Google Gemini Image).

### Bước cấu hình `.env`
1. Sao chép file mẫu:
   ```bash
   cp .env.example .env
   ```
2. Mở `.env` và điền thông tin:

| Biến môi trường | Bắt buộc khi chạy Live? | Mô tả & giá trị mẫu |
|---|---|---|
| `MODEL_API_KEY` | **Có** | API key của DeepSeek hoặc nhà cung cấp tương thích OpenAI (ví dụ TokenRouter) |
| `MODEL_BASE_URL` | **Có** | Endpoint API, mặc định `https://api.deepseek.com/v1` (hoặc ví dụ `https://api.tokenrouter.com/v1`) |
| `MODEL_NAME` | **Có** | Tên model, mặc định `deepseek-chat` (hoặc model tương ứng trên router của bạn) |
| `MODEL_TIMEOUT_MS` | Tùy chọn | Thời gian chờ tối đa mỗi lần gọi LLM (mặc định `180000` ms = 3 phút) |
| `SEARCH_API_KEY` | Khuyên dùng | API key của **Tavily Search** để tìm nguồn web công khai (nếu bỏ trống, hệ thống sẽ báo nguồn web tạm không có hoặc dùng tài liệu nội bộ) |
| `SEARCH_BASE_URL` | Tùy chọn | Mặc định `https://api.tavily.com/search` |
| `GEMINI_API_KEY` | Khi sinh ảnh thật | API key của **Google AI Studio** để tạo ảnh storyboard 16:9 |
| `GEMINI_IMAGE_MODEL` | Tùy chọn | Mặc định `gemini-2.5-flash-image` (cũng hỗ trợ các model `imagen-*`) |
| `RUNS_DIR` | Tùy chọn | Thư mục lưu snapshot phiên làm việc, mặc định `runs` |

3. Kiểm tra xem biến môi trường đã hợp lệ chưa:
   ```bash
   npm run doctor
   ```

> **Lưu ý bảo mật quan trọng:**
> - File `.env` đã có trong `.gitignore` — **tuyệt đối không** `git add -f .env` hoặc chia sẻ giá trị API key lên chat/repo.
> - Nếu chạy trên Local Web Studio, bạn cũng có thể cấu hình `.env` trực tiếp bằng nút **Cài đặt ⚙️** mà không cần sửa file tay.

---

## 4. Cách 1: Dùng qua Local Web Studio (`npm run web`)

### Bước 1: Khởi động Web Studio
```bash
npm run web
```
Mở trình duyệt tại **`http://localhost:3456`** (mặc định lắng nghe trên `127.0.0.1:3456`, đổi cổng bằng biến `PORT`).

### Bước 2: Thiết lập chế độ & API ngay trên giao diện
- Ở thanh trên cùng, chọn chế độ **`Mock`** (chạy thử miễn phí) hoặc **`Live`** (gọi AI thật).
- Bấm nút **Cài đặt (⚙️)** để nhập hoặc cập nhật `MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_NAME`, `SEARCH_API_KEY`, `GEMINI_API_KEY`:
  - Có thể bấm **Quét danh sách model** để tự lấy danh sách model đang hỗ trợ từ endpoint của bạn.
  - Bấm **Kiểm tra kết nối** để xác nhận key hoạt động trước khi tạo kịch bản.

### Bước 3: Khởi tạo phiên theo 1 trong 2 cách
- **Cách A — Chat tự nhiên lấy Brief:** Nhắn ý tưởng video vào khung chat chính (ví dụ: *"Làm video 7 phút giải thích vì sao bầu trời màu xanh cho học sinh cấp 3, góc nhìn thí nghiệm dễ hiểu"*). DeepSeek sẽ trò chuyện, trích xuất đủ trường `CreatorBrief` và bấm **Khởi tạo phiên** khi đủ thông tin.
- **Cách B — Nhập Form Brief trực tiếp:** Mở khung **Tạo Brief**, điền chủ đề, khán giả mục tiêu, thời lượng, **góc nhìn riêng của creator (`creatorAngle`)**, và đính kèm:
  - **Tài liệu nội bộ (`.txt` / `.md`):** Ghi chú riêng, số liệu nội bộ (chỉ dùng kiểm chứng trong `evidence.md`, **không bao giờ** rò ra mô tả YouTube).
  - **Kịch bản cũ (`.txt` / `.md`):** Để Harness phát hiện các đoạn bị lặp ý với video trước đây của kênh.

### Bước 4: Làm việc trên Canvas bên phải (5 Tab)
1. **Tab Dàn ý (`Outline`):**
   - Nếu thiếu góc nhìn riêng, hệ thống dừng ở **Cổng 0 (`AWAITING_BRIEF_ANGLE`)** và yêu cầu bạn bổ sung `creatorAngle`.
   - Sau khi có dàn ý v1, hệ thống dừng ở **Cổng 1 (`AWAITING_OUTLINE_APPROVAL`)**. Bạn có thể **Yêu cầu sửa dàn ý** bao nhiêu vòng tùy ý, hoặc bấm **Duyệt dàn ý** để gọi Writer + Verifier.
2. **Tab Kịch bản & Ảnh (`Script & Storyboard`):**
   - Đọc kịch bản chia từng cảnh kèm `visualCue` và ảnh storyboard 16:9.
   - Bấm trực tiếp vào ảnh để xem phóng to (Lightbox), hoặc bấm **Sinh ảnh storyboard** bằng Gemini API.
   - Có thể gửi ghi chú **Sửa bản nháp (`revise draft`)** để cải thiện lời thoại, bỏ số liệu thiếu nguồn hoặc viết lại đoạn trùng kịch bản cũ.
3. **Tab Bằng chứng (`Evidence`):**
   - Xem từng phát biểu được kiểm chứng gắn nhãn rõ ràng: `2+ nguồn`, `1 nguồn`, `chưa tìm thấy nguồn`, cờ `conflicts` (mâu thuẫn), và cảnh báo trùng kịch bản cũ.
   - Có thể bấm **Kiểm chứng lại (`recheck`)** khi bổ sung bộ nguồn mới.
   - Nhập **quyết định có lý do** (`keep` / `revise` / `dismiss`) cho mọi cảnh báo biên tập còn mở.
4. **Tab Xuất bản (`Export`):**
   - Khi mọi cảnh báo đã có quyết định và đúng phiên bản `(draftVersion, reportVersion)`, bấm **Duyệt cuối (Cổng 2)**.
   - Bấm **Xuất 4 file** để tạo trọn bộ `script.md`, `evidence.md`, `youtube-metadata.md`, `run-report.json` (và ảnh minh họa nếu chọn).
5. **Tab Lịch sử (`History`):**
   - Theo dõi toàn bộ chuỗi phiên bản dàn ý/bản nháp/báo cáo, số lượt gọi model trong ngân sách 12 calls/chu kỳ, và nhật ký sự kiện.

### Bước 5: Quản lý danh sách hội thoại ở Sidebar trái
- Tìm kiếm nhanh theo tiêu đề/chủ đề, **ghim phiên lên đầu**, **đổi tên**, hoặc **xóa phiên** cũ.

---

## 5. Cách 2: Dùng qua Dòng lệnh CLI (`npm run cli`)

Tất cả lệnh chạy qua `npm run cli -- <lệnh> [tùy chọn]`.

### Luồng sản xuất 1 kịch bản đầy đủ (E2E)

```bash
# 1. Khởi tạo phiên mới (thay mock -> live khi chạy API thật)
npm run cli -- start --brief fixtures/brief.json --mode mock

# 2. Xem trạng thái phiên, dàn ý v1 và các nguồn đã thu thập
npm run cli -- show <run-id>

# (Nếu phiên dừng ở AWAITING_BRIEF_ANGLE do thiếu góc nhìn creator)
npm run cli -- answer <run-id> --angle "Giải thích bằng thí nghiệm ánh sáng đơn giản, bỏ công thức nặng"

# 3. Cổng 1: Duyệt dàn ý phiên bản 1 -> chạy Writer + Verifier
npm run cli -- approve <run-id> outline --version 1

# 4. Xem kịch bản v1 + bảng bằng chứng + các cảnh báo cần xử lý
npm run cli -- show <run-id>

# 5. (Tùy chọn) Yêu cầu sửa bản nháp theo phản hồi creator
npm run cli -- revise <run-id> draft --note "Bỏ số liệu thiếu nguồn ở tiêu đề và viết lại đoạn trùng kịch bản cũ"

# 6. (Tùy chọn) Kiểm chứng lại trên bộ nguồn JSON mới
npm run cli -- recheck <run-id> --sources fixtures/extra-sources.json

# 7. Cổng 2: Duyệt cuối khớp đúng draft-version & report-version kèm file quyết định
npm run cli -- approve <run-id> final --draft-version 2 --report-version 2 --decisions fixtures/decisions-empty.json

# 8. Xuất đủ 4 tài liệu bàn giao (thêm --with-images nếu muốn xuất kèm ảnh storyboard)
npm run cli -- export <run-id> --out output/my-video --with-images
```

### Trò chuyện lấy Brief tương tác bằng DeepSeek
```bash
npm run chat -- --mode live --out my-brief.json --auto-start
```

### Sinh ảnh storyboard riêng cho từng cảnh (Gemini Image API)
```bash
npm run cli -- generate-images <run-id> --out output/my-video --mode live
```

### Các lệnh tiện ích & đánh giá chất lượng
| Lệnh | Mục đích |
|---|---|
| `npm run cli -- list` | Liệt kê tất cả các phiên trong thư mục `runs/` |
| `npm run cli -- history <run-id>` | Xem lịch sử phiên bản dàn ý, bản nháp, báo cáo và sự kiện |
| `npm run cli -- resume <run-id>` | Tiếp tục phiên đang dở từ snapshot gần nhất (không gọi lại Writer nếu đã qua bước viết) |
| `npm run eval:verifier -- --mode mock` | Đánh giá độ chính xác của Verifier trên bộ nhãn chuẩn (đổi `mock` → `live` để chấm model thật) |
| `npm run cli -- compare-baseline --brief fixtures/brief.json --mode mock` | So sánh kịch bản viết trực tiếp vs kịch bản qua Harness trên cùng brief và nguồn |
| `npm run doctor` | Kiểm tra Node 24, trạng thái key DeepSeek/Tavily/Gemini và tính toàn vẹn fixtures |

> Thêm cờ `--json` vào hầu hết các lệnh CLI nếu bạn muốn nhận đầu ra JSON máy đọc được để tích hợp script.

---

## 6. Cách 3: Dùng trong App DeepSeek Harness Desktop (`dsh-plugin`)

Thư mục [`dsh-plugin/`](dsh-plugin/) là gói **Cordis Native Bundle** thiết kế riêng cho **DeepSeek Harness Desktop (`dsh`)**, tương thích hoàn toàn với hệ sinh thái plugin như `ThinhTP204/harness-skills-plugin`.

### Bước 1: Import plugin vào DeepSeek Harness Desktop
1. Mở ứng dụng **DeepSeek Harness Desktop**.
2. Vào **Settings → Plugins → Add / Import local plugin**.
3. Trỏ tới đường dẫn thư mục:
   ```
   d:\01_Du_an_nhom\Youtube_Harness\dsh-plugin
   ```
4. Bật plugin **YouTube Script Harness**.

### Bước 2: Chọn Mode riêng trong khung chat
- Bấm vào menu chọn **Mode** ngay trong khung chat (cùng chỗ với `Standard mode`, `Harness planner`, `Harness implementer`…).
- Chọn mode **`YouTube Script Harness`**.
- Mở workspace là thư mục dự án `Youtube_Harness` (hoặc truyền `workspaceDir` khi chạy tool).

### Bước 3: Sử dụng bằng hội thoại tự nhiên
Khi ở mode **`YouTube Script Harness`**, agent sẽ tự điều phối **9 tool native** thay bạn mà vẫn ép chặt 2 cổng duyệt và 15 bất biến:

| Tên Tool | Chức năng |
|---|---|
| `ysh_start` | Khởi tạo phiên mới từ `brief` hoặc `briefFile` (`mock` / `live`) |
| `ysh_answer` | Bổ sung `creatorAngle` khi dừng ở Cổng 0 (`AWAITING_BRIEF_ANGLE`) |
| `ysh_approve_outline` | Duyệt dàn ý (Cổng 1) để chạy Writer + Verifier |
| `ysh_revise` | Sửa dàn ý (`outline`) hoặc sửa bản nháp (`draft`) |
| `ysh_recheck` | Kiểm chứng lại trên bộ nguồn mới |
| `ysh_approve_final` | Duyệt cuối (Cổng 2) kèm quyết định cảnh báo |
| `ysh_export` | Xuất 4 file bàn giao vào thư mục đích |
| `ysh_show` | Xem chi tiết dàn ý, bản nháp, bằng chứng, cảnh báo |
| `ysh_list` | Liệt kê các phiên hiện có trong `runs/` |

### Cơ chế bảo vệ tích hợp sẵn (Guardrails)
- Preset **`YouTube Script Harness`** chạy ở quyền **read-only** trên file hệ thống — agent không thể tự ý ghi đè code hoặc bỏ qua workflow.
- Hook `tools/pre-execute` **chặn cứng** mọi hành vi đọc `.env` (tránh lộ API key vào ngữ cảnh hội thoại) và **chặn cứng** việc agent tự sửa tay file snapshot `runs/*.json`.
- Kết hợp tự nhiên với `ThinhTP204/harness-skills-plugin` qua file cấu hình [`.hs.json`](.hs.json) (tiếng Việt, chặn đọc file bí mật, hỗ trợ `fk_detect` kiểm tra UI) và 2 skill dự án trong [`.dsh/skills/`](.dsh/skills/).

---

## 7. Quy trình 2 Cổng duyệt, 4 File đầu ra & Kiểm chứng bằng chứng

### Quy trình kiểm soát bởi Creator
```
CreatorBrief
   │
   ▼
[Cổng 0: creatorAngle] ── thiếu góc nhìn ──▶ AWAITING_BRIEF_ANGLE (chưa gọi Writer)
   │ đủ góc nhìn
   ▼
Thu thập nguồn (Tavily + tài liệu nội bộ) + Lập Dàn ý v1
   │
   ▼
[Cổng 1: Duyệt Dàn ý] ──▶ AWAITING_OUTLINE_APPROVAL (có thể revise outline nhiều vòng)
   │ approve outline
   ▼
Writer viết bản nháp ──(checkpoint DRAFT_READY_FOR_VERIFICATION)──▶ Verifier kiểm chứng
   │
   ▼
Bảng bằng chứng + Cảnh báo biên tập (có thể revise draft / recheck nguồn mới)
   │
   ▼
[Cổng 2: Duyệt Cuối] ── đúng cặp (draftVersion, reportVersion) + đủ decisions.json
   │ approve final
   ▼
Xuất 4 file bàn giao (+ ảnh storyboard 16:9)
```

> **Lưu ý quan trọng:** Bất cứ khi nào bạn gọi `revise` hoặc `recheck`, quyền duyệt cuối cũ (`finalApproval`) sẽ **tự động bị hủy hiệu lực ngay lập tức** để bảo đảm bạn luôn duyệt đúng phiên bản mới nhất.

### Ý nghĩa 4 file đầu ra khi `export`
| File | Nội dung |
|---|---|
| `script.md` | Kịch bản chia cảnh tiếng Việt hoàn chỉnh, kèm lời thoại, `visualCue` và liên kết ảnh minh họa |
| `evidence.md` | Bảng phân loại bằng chứng cho từng phát biểu (`2+ nguồn`, `1 nguồn`, `chưa tìm thấy nguồn`), cờ mâu thuẫn (`conflicts`), đối chiếu lặp kịch bản cũ, và có cả nguồn `internal` |
| `youtube-metadata.md` | Tiêu đề, mô tả YouTube, mốc thời gian và **duy nhất các nguồn công khai** (`visibility: "public"`) — nguồn `internal` tuyệt đối không xuất hiện ở đây |
| `run-report.json` | Báo cáo kiểm toán máy đọc được: lịch sử phiên bản, lượt gọi model, quyết định biên tập (`decisions`), dấu vết duyệt |

### Cách hệ thống chấm mức bằng chứng (Code kiểm soát 100%)
- Chỉ kết quả Verifier có `verdict === "supports"` **và** trích dẫn khớp văn bản tiếng Việt NFC của nguồn thật mới được tính là 1 nguồn hỗ trợ (`partial`, `unrelated`, `conflicts` **không** tăng số nguồn).
- Hai đường link cùng xuất xứ gốc (`originId`) chỉ tính là **1 nguồn** (chống thổi phồng nguồn trùng).
- So lặp với kịch bản cũ dùng thuật toán **5-token Jaccard ≥ 0.60** để gắn cờ cảnh báo biên tập.

---

## 8. Khôi phục phiên (`resume`, `NEEDS_REPAIR`) & Xử lý lỗi thường gặp

### Khôi phục khi rớt mạng / hết timeout giữa chừng (`resume`)
- Mọi bước đều lưu snapshot JSON nguyên tử vào `runs/<run-id>.json` **trước và sau** mỗi lần gọi model (ngân sách tối đa **12 lượt gọi/chu kỳ**).
- Nếu Writer đã viết xong nhưng Verifier bị lỗi mạng/timeout, phiên dừng ở checkpoint `DRAFT_READY_FOR_VERIFICATION`. Khi bạn chạy:
  ```bash
  npm run cli -- resume <run-id>
  ```
  hệ thống sẽ **chạy thẳng Verifier**, **không gọi lại Writer** (tiết kiệm token và giữ nguyên bản nháp).

### Trạng thái `NEEDS_REPAIR` là gì?
- Khi phát hiện dữ liệu lỗi cấu trúc, hỏng snapshot hoặc quá giới hạn thử lại, Harness chuyển phiên sang `NEEDS_REPAIR`.
- Để bảo vệ ngân sách API, phiên ở trạng thái `NEEDS_REPAIR` **không bao giờ tự gọi model** khi mở lại Web Studio hay gọi `resume`. Hãy chạy `npm run cli -- show <run-id>` để xem lý do cụ thể rồi tạo phiên mới hoặc khắc phục đầu vào theo hướng dẫn lỗi.

### Bảng xử lý lỗi thường gặp khi chạy Live
| Triệu chứng / Lỗi | Nguyên nhân phổ biến | Cách khắc phục |
|---|---|---|
| `Missing required environment variables: MODEL_API_KEY...` | Chưa tạo `.env` hoặc bỏ trống biến bắt buộc | Sao chép `.env.example` → `.env`, điền key và chạy `npm run doctor` |
| `HTTP 401` / `HTTP 403` khi gọi LLM | Sai `MODEL_API_KEY` hoặc tên `MODEL_NAME` không nằm trong gói được phép của endpoint | Vào **Cài đặt ⚙️** trên Web Studio → bấm **Quét danh sách model** để chọn đúng `MODEL_NAME` |
| `HTTP 429` (Rate limit) | Gọi quá nhanh trên gói miễn phí | Đợi vài chục giây rồi chạy `resume <run-id>` (không mất dữ liệu đã làm) |
| `Timeout` khi Writer/Verifier chạy | Model phản hồi chậm hơn ngưỡng timeout | Tăng `MODEL_TIMEOUT_MS` trong `.env` (ví dụ `240000`) rồi chạy `resume <run-id>` |
| Thiếu nguồn web công khai | Chưa điền `SEARCH_API_KEY` (Tavily) hoặc hết quota tìm kiếm | Điền `SEARCH_API_KEY` vào `.env`, hoặc cung cấp tài liệu nội bộ `.txt`/`.md` trong brief rồi `recheck` |
| Không sinh được ảnh thật | Chưa điền `GEMINI_API_KEY` hoặc chọn sai `GEMINI_IMAGE_MODEL` | Kiểm tra `GEMINI_API_KEY` và để `GEMINI_IMAGE_MODEL=gemini-2.5-flash-image` |

---

## 9. Bộ công cụ Harness dành cho thành viên nhóm & AI Agent

Nếu bạn là thành viên nhóm phát triển hoặc dùng AI Coding Agent (Antigravity, Codex, Cursor, DeepSeek Harness, Claude Code…) để mở rộng dự án, hãy đọc theo thứ tự sau:

1. **[`AGENTS.md`](AGENTS.md)** — Quy tắc bắt buộc (Node 24 `erasableSyntaxOnly: true`, import đuôi `.ts`, 15 bất biến hệ thống).
2. **[`feature_list.json`](feature_list.json)** — Danh sách 18 tính năng / tiêu chí nghiệm thu (`AC-01`..`AC-14`, `SEC-01`, `SEC-02`, `WEB-01`, `DSH-01`) dùng để kiểm chứng tiến độ.
3. **[`progress.md`](progress.md)** — Nhật ký bàn giao giữa các phiên làm việc và bảng chấm chất lượng (Rubric Evaluator).
4. **[`init.sh`](init.sh)** — Script khởi tạo & kiểm tra 1 lệnh.
5. **[`docs/ai-context/`](docs/ai-context/)** & **[`docs/specs/`](docs/specs/)** — Tài liệu kiến trúc chi tiết, ADR và đặc tả schema/prompt.

### 4 lệnh bắt buộc phải pass trước khi commit
```bash
npm run typecheck
npm test
npm --prefix dsh-plugin test
npm run doctor
```

---

## 10. Bản tin CLB (Cóc Sài Gòn & nguồn Facebook/Website)

### A. Chạy trên Web Studio
1. Mở Web Studio (`npm run web`) và bấm nút **Bản tin CLB** ở thanh nhập liệu.
2. Chọn **Tuần hiện tại** hoặc **Tuần trước** để tải tin đã quét từ `runs/_club-news/`, nhập file JSON quét thủ công, hoặc dán **link bài Facebook + caption gốc** vào form.
3. Đánh dấu từ **1 đến 5 tin** (bài thiếu caption hoặc chỉ có link sẽ bị gắn nhãn chờ bổ sung và không đưa vào phiên viết), điền chủ đề/góc nhìn rồi bấm **Tạo dàn ý**.
4. Quy trình 2 cổng duyệt và xuất 4 file (`script.md`, `evidence.md`, `youtube-metadata.md`, `run-report.json`) giữ nguyên như luồng chuẩn; link gốc hiển thị ngay trong tab **Bằng chứng** và trong `evidence.md`.

### B. Chạy qua CLI
```bash
# Quét tin tuần hiện tại (thứ Hai–Chủ nhật theo Asia/Ho_Chi_Minh) vào runs/_club-news/<YYYY-Www>/
npm run cli -- scan-clubs --week current --out-dir runs/_club-news

# Hoặc quét khoảng ngày cụ thể ra một file JSON
npm run cli -- scan-clubs --from 2026-11-30 --to 2026-12-06 --out output/club-scan.json

# Khởi tạo phiên bản tin CLB từ danh sách bài đã chọn (không cần SEARCH_API_KEY)
npm run cli -- start --brief fixtures/brief.json --club-news fixtures/club-news/selected-posts.json --mode mock
```

### C. Hẹn lịch quét hằng ngày trên Windows (Task Scheduler)
Để tự động cập nhật danh sách tin mỗi ngày (tự tính tuần hiện tại theo `Asia/Ho_Chi_Minh` và bỏ qua lượt chạy chồng):

```powershell
$action = New-ScheduledTaskAction -Execute "node.exe" `
  -Argument "src/cli.ts scan-clubs --week current --out-dir runs/_club-news" `
  -WorkingDirectory "C:\path\to\Youtube_Harness"
$trigger = New-ScheduledTaskTrigger -Daily -At 07:30AM
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "YouTubeHarness-ClubNewsScan" `
  -Action $action -Trigger $trigger -Settings $settings -Description "Quet tin CLB hang ngay"
```
