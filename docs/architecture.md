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

## 2. Quy tắc bảo mật & nguồn nội bộ (`visibility`)

1. Tài liệu riêng creator cung cấp (`.txt`/`.md` trong `referenceFiles`) luôn được gắn `visibility: "internal"` và `originId: "internal:<filename>"`.
2. Truy vấn gửi sang Tavily Search chỉ được tạo từ `topic`, `researchQuestions`, và `keywords` công khai — **không bao giờ** đọc nội dung `referenceFiles`.
3. Khi xuất bản giao:
   - `evidence.md` hiển thị đầy đủ cả nguồn `public` và `internal` (kèm nhãn `[internal]`) để creator kiểm tra nội bộ.
   - `youtube-metadata.md` **chỉ xuất nguồn `public`** đã gộp trùng `originId`, tuyệt đối không làm lộ tài liệu nội bộ.
4. Mọi đoạn văn bản thu từ web đều được bọc trong thẻ `<UNTRUSTED_SOURCE_PASSAGES>` kèm chỉ thị cấm thực thi câu lệnh ẩn (chống prompt injection).

## 3. Cấu trúc mã nguồn

```text
src/
  cli.ts                   Điểm vào CLI thực thi
  cli/                     Parser tham số, formatter hiển thị, điều phối lệnh
  config.ts                Đọc .env, mặc định DeepSeek/Tavily/Gemini, kiểm tra biến live
  constants.ts             Giới hạn 3 query, 8 nguồn, 2 vòng sửa, 12 calls, ngưỡng 0.60
  contracts.ts             Re-export tập trung toàn bộ Zod schema và guard chuyển trạng thái
  contracts/               Schema tách theo miền (brief, source, outline, draft, evidence, review, run)
  run-store.ts             Lưu snapshot JSON nguyên tử và đếm ngân sách trước khi gửi
  ingestion.ts             Đọc .txt/.md, chunk đoạn, chuẩn hóa URL và gộp trùng xuất xứ
  adapters/model.ts        DeepSeekModelAdapter (live) & MockModelAdapter (mock)
  adapters/search.ts       TavilySearchAdapter (live) & MockSearchAdapter (mock)
  adapters/gemini-image.ts GeminiImageAdapter (live) & MockImageAdapter (mock)
  prompts/                 Bộ prompt tiếng Việt cho 5 vai trò DeepSeek + Gemini visual
  evidence.ts              Xác thực trích dẫn, đếm nguồn, phân 3 mức và sinh cảnh báo
  similarity.ts            So lặp cấp đoạn tiếng Việt (exact + 5-token Jaccard >= 0.60)
  workflow.ts              Điều phối 6 bước, 2 cổng duyệt, resume, recheck, revise
  chat-brief.ts            Phiên trò chuyện lấy yêu cầu DeepSeek Brief Harness
  export.ts                Xuất 4 tài liệu bàn giao + nhúng ảnh cảnh
  verifier-eval.ts         Chấm chất lượng Verifier trên bộ nhãn chuẩn do người gán
  benchmark-compare.ts     So sánh viết trực tiếp vs sau Harness
```
