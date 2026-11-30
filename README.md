# YouTube Script Harness — Trợ lý kịch bản YouTube tiếng Việt có kiểm chứng

Hệ thống CLI local xây dựng theo kiến trúc **Agent Harness** cho quy trình sáng tạo kịch bản YouTube giáo dục tiếng Việt có kiểm chứng bằng chứng, chống trùng lặp kịch bản cũ, và sinh hình ảnh minh họa từng cảnh.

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
