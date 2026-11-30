# Hướng dẫn chạy bản Live (DeepSeek + Tavily + Google Gemini)

## 1. Chuẩn bị 3 API Key

1. **DeepSeek API Key** (`MODEL_API_KEY`): dùng cho toàn bộ vai trò hội thoại lấy yêu cầu (`chat`), chốt brief, lập dàn ý, viết kịch bản và kiểm chứng bằng chứng.
   - Endpoint mặc định: `https://api.deepseek.com/v1`
   - Model mặc định: `deepseek-chat`
2. **Tavily Search API Key** (`SEARCH_API_KEY`): dùng cho bước thu thập nguồn công khai có tiêu đề, URL và đoạn nội dung.
   - Endpoint mặc định: `https://api.tavily.com/search`
3. **Google Gemini API Key** (`GEMINI_API_KEY`): dùng để tạo ảnh minh họa storyboard 16:9 cho từng cảnh từ `visualCue`.
   - Model mặc định: `gemini-2.5-flash-image` (có thể đổi sang `imagen-3.0-generate-002` trong `.env`).

## 2. Khai báo file `.env`

Tạo file `.env` ở thư mục gốc dự án (dựa theo `.env.example`):

```env
MODEL_API_KEY=sk-...
MODEL_NAME=deepseek-chat
MODEL_BASE_URL=https://api.deepseek.com/v1
MODEL_TIMEOUT_MS=45000

SEARCH_API_KEY=tvly-...
SEARCH_BASE_URL=https://api.tavily.com/search
SEARCH_TIMEOUT_MS=15000

GEMINI_API_KEY=AIza...
GEMINI_IMAGE_MODEL=gemini-2.5-flash-image
GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta
GEMINI_TIMEOUT_MS=60000

RUNS_DIR=runs
```

> Hệ thống kiểm tra biến môi trường ngay trước khi chạy `--mode live` và báo đích danh tên biến còn thiếu nếu bạn quên cấu hình.
