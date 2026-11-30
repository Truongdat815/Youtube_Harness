# Kiến trúc YouTube Script Harness

## 1. Tách biệt Harness (Code thuần) và LLM (DeepSeek / Gemini)

Hệ thống không giao quyền điều khiển quy trình cho LLM. Mọi ranh giới an toàn và tính nhất quán đều được thực thi bằng mã TypeScript kiểm tra chặt bằng Zod:

| Trách nhiệm | Bên thực thi | Kiểm soát |
|---|---|---|
| Trò chuyện lấy brief, lập dàn ý, viết lời thoại, trích claim & gán verdict | DeepSeek API (`src/adapters/model.ts`) | Prompt có rào chắn `<UNTRUSTED_SOURCE_PASSAGES>`, ép JSON |
| Sinh hình ảnh minh họa 16:9 theo từng cảnh | Google Gemini Image API (`src/adapters/gemini-image.ts`) | Tách khỏi luồng kiểm chứng sự thật |
| Tìm nguồn công khai | Tavily Search API (`src/adapters/search.ts`) | Giới hạn 3 query, 8 nguồn, retry 1 lần, không rò nguồn nội bộ |
| Kiểm schema, kiểm ID tồn tại, khớp trích dẫn tiếng Việt NFC | Harness (`src/evidence/validators.ts`) | Lỗi kỹ thuật -> tự sửa tối đa 2 vòng -> `NEEDS_REPAIR` |
| Đếm nguồn theo `originId`, chỉ tính `supports`, phát hiện mâu thuẫn & trùng lặp | Harness (`src/evidence/scoring.ts`, `src/similarity.ts`) | Hoàn toàn tất định (deterministic) |
| Chặn duyệt cũ, chặn xuất khi còn lỗi/thiếu quyết định, giữ ngân sách 12 calls | Harness (`src/workflow.ts`, `src/run-store.ts`) | Lưu snapshot nguyên tử trước/sau mỗi bước |
