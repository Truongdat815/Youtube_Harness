# Hướng dẫn chạy bản Live (DeepSeek + Tavily + Google Gemini)

## 1. Chuẩn bị 3 API Key

1. **DeepSeek API Key** (`MODEL_API_KEY`): dùng cho toàn bộ vai trò hội thoại lấy yêu cầu (`chat`), chốt brief, lập dàn ý, viết kịch bản và kiểm chứng bằng chứng.
   - Endpoint mặc định: `https://api.deepseek.com/v1`
   - Model mặc định: `deepseek-chat`
2. **Tavily Search API Key** (`SEARCH_API_KEY`): dùng cho bước thu thập nguồn công khai có tiêu đề, URL và đoạn nội dung.
   - Endpoint mặc định: `https://api.tavily.com/search`
3. **Google Gemini API Key** (`GEMINI_API_KEY`): dùng để tạo ảnh minh họa storyboard 16:9 cho từng cảnh từ `visualCue`.
   - Model mặc định: `gemini-2.5-flash-image` (có thể đổi sang `imagen-3.0-generate-002` trong `.env`).
