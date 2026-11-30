# 00 — Ngữ cảnh Tổng thể, Mục đích & Hướng đi Dự án

## 1. Bài toán thực tế cần giải quyết
Khi creator YouTube làm video giáo dục bằng AI trực tiếp (chỉ nhắn một prompt vào ChatGPT/DeepSeek để viết kịch bản), có 5 lỗi nghiêm trọng lặp đi lặp lại:
1. **Bịa số liệu & giật tít thiếu nguồn:** AI rất hay chèn các con số không có căn cứ (đặc biệt ở `title`, ví dụ *"92% người xem hiểu sai..."*) dù phần thân bài không hề có bằng chứng.
2. **Ảo giác trích dẫn & nguồn lặp:** AI tự bịa link/ID nguồn hoặc đếm 2 bài báo sao chép y hệt nhau thành "2 nguồn độc lập".
3. **Mất chất riêng của creator:** Nếu thiếu góc nhìn cá nhân (`creatorAngle`), kịch bản biến thành bài đọc Wikipedia khô khan.
4. **Lặp lại kịch bản cũ:** Creator làm cùng một chủ đề nhiều tập dễ vô tình viết lặp đoạn giải thích đã dùng ở video trước.
5. **Lộ tài liệu nội bộ & mất kiểm soát phiên bản:** Tài liệu ghi chú riêng vô tình bị đưa ra phần mô tả công khai, hoặc sửa kịch bản sau khi duyệt nhưng lại xuất nhầm bản báo cáo kiểm chứng cũ.

## 2. Giải pháp: Kiến trúc "Agent Harness"
Dự án xây dựng một **lớp khung kiểm soát tất định (Harness)** bọc quanh các model AI:
- **Model AI (DeepSeek + Gemini)** làm phần sinh sáng tạo, trò chuyện lấy brief, viết kịch bản, đánh giá ngữ nghĩa từng cặp phát biểu–đoạn nguồn, và vẽ hình ảnh minh họa cảnh.
- **Harness (TypeScript + Zod)** kiểm soát 100% quy trình: hỏi chốt brief, giới hạn tra cứu, dừng đúng 2 cổng duyệt của creator, xác thực ID nguồn & câu trích dẫn, đếm số xuất xứ (`originId`), so lặp kịch bản cũ, tự sửa lỗi kỹ thuật tối đa 2 vòng, kiểm soát ngân sách 12 lượt gọi/chu kỳ và chặn xuất file nếu không hợp lệ.

## 3. Phân biệt Ranh giới MVP hiện tại vs Hướng đi mở rộng

### Đã hoàn thiện trong MVP hiện tại (bản nộp bài)
- CLI local hoàn chỉnh (`script-harness`) với 14 lệnh (`start`, `chat`, `show`, `answer`, `approve`, `revise`, `resume`, `recheck`, `export`, `generate-images`, `eval-verifier`, `compare-baseline`, `list`, `history`, `doctor`).
- Chạy song song 2 chế độ `--mode mock` (tất định 100%, không cần key) và `--mode live` (**DeepSeek** + **Tavily** + **Google Gemini Image**).
- Kho phiên làm việc JSON nguyên tử (`runs/<runId>.json`) hỗ trợ khôi phục giữa bước (`resume`).
- Bộ dữ liệu demo chủ đề *"Vì sao bầu trời có màu xanh?"* + bộ benchmark Verifier có nhãn do người gán độc lập + 145 test tự động.

### Hướng phát triển giai đoạn tiếp theo (Post-MVP Roadmap)
Nếu nhóm muốn phát triển tiếp sau khi nộp bài:
1. **Giao diện Web / Desktop Dashboard:** Dựng UI đọc trực tiếp các snapshot từ `RunStore` (không cần viết lại `workflow.ts` hay `evidence.ts`) để creator bấm duyệt/giữ cảnh báo trực quan hơn thay vì chỉnh `decisions.json`.
2. **Semantic Similarity tiếng Việt:** Bổ sung embedding similarity bên cạnh 5-token Jaccard hiện tại để phát hiện trùng ý khi viết lại khác từ (paraphrase).
3. **Batch Video Storyboard & TTS Timing:** Từ `script.md` + `images/SXX.png`, nối thêm bước ước lượng tốc độ đọc tiếng Việt (từ/phút) và xuất file phụ đề `.srt` hoặc timeline dựng video (Premiere/CapCut XML).
4. **Hỗ trợ đọc PDF / YouTube Transcript:** Mở rộng `src/ingestion.ts` ngoài `.txt`/`.md` hiện tại.
5. **Multi-provider Model Routing:** Thêm adapter cho Claude/OpenAI/Gemini Text vào `src/adapters/model.ts` theo cùng interface `ModelAdapter` để so sánh chất lượng Verifier giữa nhiều model trên cùng `fixtures/verifier-benchmark/dataset.json`.

## 4. Ràng buộc không được phá vỡ khi mở rộng
- Luôn giữ `src/workflow.ts`, `src/evidence.ts`, `src/similarity.ts`, `src/export.ts` độc lập với UI và độc lập với SDK bên ngoài (chỉ phụ thuộc qua interface `ModelAdapter`, `SearchAdapter`, `ImageAdapter`).
- Mọi tính năng mới phải có chế độ `mock` tất định và test tương ứng trong `tests/`.
