# 01 — Bản đồ Công cụ AI, Model & Adapter

Tài liệu này giúp AI của các thành viên hiểu chính xác **công cụ AI nào làm việc gì**, gọi endpoint nào, parse kết quả ra sao và kiểm thử bằng cách nào.

---

## 1. DeepSeek Harness (`src/adapters/model.ts` — `DeepSeekModelAdapter`)
- **Mục đích:** Bộ não ngôn ngữ chính cho toàn bộ luồng trò chuyện lấy yêu cầu và 4 vai trò kịch bản/kiểm chứng.
- **Cấu hình `.env`:**
  - `MODEL_API_KEY` (hoặc fallback `DEEPSEEK_API_KEY`)
  - `MODEL_NAME` (mặc định: `deepseek-chat`)
  - `MODEL_BASE_URL` (mặc định: `https://api.deepseek.com/v1`)
  - `MODEL_TIMEOUT_MS` (mặc định: `45000`)
- **Giao thức HTTP:** OpenAI-compatible `POST ${MODEL_BASE_URL}/chat/completions` với `Authorization: Bearer <key>` và `response_format: { type: "json_object" }`.
- **5 vai trò (`ModelRole`) & cấu hình nhiệt độ (`temperature`):**
  1. `chat_brief` (`temp=0.4`): Trò chuyện tự nhiên tiếng Việt với creator qua lệnh `chat`, cập nhật dần JSON `CreatorBrief` cho tới khi đủ `topic`, `audience`, `targetMinutes`, `creatorAngle`.
  2. `ask_brief` (`temp=0.2`): Phân tích `CreatorBrief` thiếu góc nhìn, sinh câu hỏi tiếng Việt cụ thể.
  3. `outline` (`temp=0.3`): Lập dàn ý chia cảnh `S01..S0N` gắn `passageIds` có thật.
  4. `writer` (`temp=0.45`): Viết `DraftBundle` (`title`, `description`, `scenes[]` với `narration`, `visualCue`, `seconds`, `passageIds`), đồng thời nhận `technicalErrors` khi chạy vòng tự sửa kỹ thuật.
  5. `verifier` (`temp=0.0`): Nhiệt độ 0 để tối đa độ ổn định; đọc toàn bộ `title`, `description`, và `scenes.*.narration` để trích xuất phát biểu nguyên văn và gán nhãn `supports | partial | unrelated | conflicts`.
- **Khả năng mở rộng:** Do dùng chuẩn OpenAI Chat Completions, chỉ cần đổi `MODEL_BASE_URL` và `MODEL_NAME` trong `.env` là có thể chạy với DeepSeek, OpenAI, OpenRouter, Groq hoặc local Ollama mà không cần sửa code.

---

## 2. Google Gemini Image API (`src/adapters/gemini-image.ts` — `GeminiImageAdapter`)
- **Mục đích:** Tạo hình ảnh minh họa storyboard 16:9 cho từng cảnh (`S01`, `S02`, ...) dựa trên `DraftScene.visualCue` và ngữ cảnh chủ đề/khán giả.
- **Cấu hình `.env`:**
  - `GEMINI_API_KEY`
  - `GEMINI_IMAGE_MODEL` (mặc định: `gemini-2.5-flash-image`)
  - `GEMINI_BASE_URL` (mặc định: `https://generativelanguage.googleapis.com/v1beta`)
  - `GEMINI_TIMEOUT_MS` (mặc định: `60000`)
- **Hai nhánh endpoint tự động theo tên model:**
  - **Nhánh Gemini multimodal (mặc định, ví dụ `gemini-2.5-flash-image`, `gemini-2.0-flash-exp-image-generation`):**
    - `POST ${GEMINI_BASE_URL}/models/${model}:generateContent`
    - Header `x-goog-api-key: <GEMINI_API_KEY>`
    - Body: `generationConfig: { responseModalities: ["TEXT", "IMAGE"] }`
    - Trích xuất phần `candidates[0].content.parts[].inlineData` (base64 + `mimeType`) và ghi file ảnh `.png`/`.jpg`/`.webp` nguyên tử vào `<outDir>/images/<sceneId>.<ext>`.
  - **Nhánh Imagen (khi tên model bắt đầu bằng `imagen`, ví dụ `imagen-3.0-generate-002`):**
    - `POST ${GEMINI_BASE_URL}/models/${model}:predict`
    - Body: `instances: [{ prompt }]`, `parameters: { sampleCount: 1, aspectRatio: "16:9" }`
    - Giải mã `predictions[0].bytesBase64Encoded`.
- **Chế độ Mock (`MockImageAdapter`):** Tạo ảnh SVG 1280×720 16:9 sắc nét hiển thị mã cảnh, thời lượng, chủ đề và nội dung `visualCue` để demo/test offline hoàn toàn.
- **Lưu ý thiết kế:** Sinh ảnh tách biệt khỏi bước kiểm chứng sự thật; nếu một cảnh gọi Gemini bị lỗi, lỗi được ghi vào `GeneratedVisual.error` mà không làm hỏng bản nháp hay báo cáo đã duyệt.

---

## 3. Tavily Search API (`src/adapters/search.ts` — `TavilySearchAdapter`)
- **Mục đích:** Thu thập nguồn web công khai có tiêu đề, URL, tác giả/tổ chức và đoạn văn bản (`Passage`).
- **Cấu hình `.env`:**
  - `SEARCH_API_KEY` (hoặc fallback `TAVILY_API_KEY`)
  - `SEARCH_BASE_URL` (mặc định: `https://api.tavily.com/search`)
  - `SEARCH_TIMEOUT_MS` (mặc định: `15000`)
- **Cơ chế an toàn & giới hạn (`collectSourcesForBrief`):**
  - Tối đa **3 truy vấn** (`WORKFLOW_LIMITS.maxSearchQueries`), chỉ xây dựng từ `topic`, `researchQuestions`, `keywords` (KHÔNG BAO GIỜ đọc `referenceFiles`).
  - Tối đa **8 nguồn công khai** (`WORKFLOW_LIMITS.maxSearchSources`).
  - Khi một truy vấn bị timeout (`AbortController`) hoặc lỗi HTTP -> **thử lại đúng 1 lần**. Nếu vẫn lỗi -> ghi log vào `searchLogs` và đặt `searchStatus = "incomplete"` (tự động tạo cảnh báo biên tập `W:search_incomplete:global` cho creator biết phạm vi tra cứu chưa đầy đủ).
  - Sau khi thu thập, `deduplicateSourcesAndOrigins` chuẩn hóa URL (bỏ `utm_*`, `www.`, dấu `/` cuối, fragment `#`) và gộp `originId` cho các bài đăng lại giống nhau (exact hoặc 5-token Jaccard ≥ 0.85).

---

## 4. Cách viết Unit Test cho Live Adapter mà không tốn tiền API
Cả 3 live adapter (`DeepSeekModelAdapter`, `TavilySearchAdapter`, `GeminiImageAdapter`) đều nhận tham số tùy chọn `fetchImpl: typeof fetch = fetch` ở constructor.
- Khi cần sửa payload, header, retry hoặc error parsing, hãy viết test bằng `fakeFetch` trong [tests/adapters-live-http.test.ts](../../tests/adapters-live-http.test.ts) hoặc [tests/search-and-ingestion.test.ts](../../tests/search-and-ingestion.test.ts) trước khi thử bằng API key thật.
