# 02 — Quy tắc Code & 15 Bất biến Hệ thống (Hard Invariants)

> Mọi AI agent của thành viên trong nhóm **BẮT BUỘC** tuân thủ toàn bộ quy tắc trong tài liệu này. Nếu một thay đổi phá vỡ bất kỳ bất biến nào dưới đây, thay đổi đó được coi là **BUG NGHIÊM TRỌNG**.

---

## Phần A — Quy tắc ngôn ngữ & Runtime (Node.js 24 + TypeScript + Zod v4)
1. **Không dùng cú pháp TypeScript cần transpile runtime:** `tsconfig.json` bật `"erasableSyntaxOnly": true` và `"noEmit": true` để chạy thẳng bằng Node.js 24.
   - CẤM dùng `enum Foo {}` -> dùng `as const` object hoặc `z.enum([...])`.
   - CẤM dùng `namespace`.
   - CẤM dùng constructor parameter properties (`constructor(private readonly x: string)`) -> khai báo trường trên class rồi gán trong constructor.
2. **Import tương đối bắt buộc có đuôi `.ts`:** Ví dụ `import { loadConfig } from "./config.ts";` (ESM NodeNext).
3. **Zod v4:** Dự án cài `zod` v4 (`^4.6.7`). Lưu ý `z.record(z.string(), z.unknown())` bắt buộc đủ 2 tham số key & value schema.
4. **Không thêm thư viện nặng không cần thiết:** Ưu tiên API gốc của Node 24 (`fetch`, `node:fs`, `node:crypto`, `node:test`, `node:readline/promises`) để repo nhẹ, khởi động nhanh và không lỗi môi trường trên Windows/macOS.
5. **Không bao giờ ghi bí mật vào repo hay log:** File `.env`, `runs/`, `output/` đã nằm trong `.gitignore`. Không in giá trị `MODEL_API_KEY`, `SEARCH_API_KEY`, `GEMINI_API_KEY` ra terminal hoặc snapshot JSON.

---

## Phần B — 15 Bất biến Hệ thống (KHÔNG ĐƯỢC PHÁ VỠ)

1. **Invariant #1 (Chặn thiếu góc nhìn):** Nếu `CreatorBrief.creatorAngle` rỗng hoặc < 5 ký tự -> chuyển `AWAITING_BRIEF_ANGLE`, trả câu hỏi cụ thể, `writerCalls === 0`.
2. **Invariant #2 (Chặn trước cổng duyệt dàn ý):** Chưa có `outlineApproval` khớp `outline.version` hiện tại -> trạng thái dừng ở `AWAITING_OUTLINE_APPROVAL`, tuyệt đối không gọi Writer.
3. **Invariant #3 (Ổn định `sceneId`):** `DraftBundle.scenes` phải khớp chính xác tập `sceneId` (`S01`, `S02`, ...) của `Outline` đã duyệt. Sai hoặc thiếu cảnh -> lỗi kỹ thuật `UNKNOWN_SCENE_ID`.
4. **Invariant #4 (Kiểm chứng toàn diện cả `title` và `description`):** Verifier phải rà đủ 3 loại vị trí `title`, `description`, `scenes.SXX.narration` và trích nguyên văn. Harness xác nhận câu trích tồn tại tại vị trí khai báo sau khi chuẩn hóa Unicode NFC tiếng Việt.
5. **Invariant #5 (Xác thực ID chặt chẽ):** Mọi `claimId`, `passageId`, `sourceId` tham chiếu trong `DraftBundle` và `VerifierModelOutput` phải tồn tại trong danh mục hiện hành. ID bịa -> lỗi kỹ thuật (`UNKNOWN_PASSAGE_ID` / `UNKNOWN_SOURCE_ID` / `UNKNOWN_CLAIM_ID`).
6. **Invariant #6 (Chỉ đếm `supports`):** Duy nhất liên kết có `verdict === "supports"` mới tăng số nguồn hỗ trợ. `partial`, `unrelated`, `conflicts` KHÔNG BAO GIỜ tăng số nguồn hỗ trợ.
7. **Invariant #7 (Đếm theo xuất xứ `originId`):** Nhiều URL có chung `originId` (bản đăng lại) chỉ tính **1 nguồn**. Nguồn có `originId === null` được tính riêng nhưng bắt buộc bật cờ `hasUnknownOrigin` và sinh cảnh báo `unknown_source_origin` để creator xem lại.
8. **Invariant #8 (Tách lỗi kỹ thuật và cảnh báo biên tập):**
   - Lỗi kỹ thuật (sai schema, ID sai, trích dẫn không khớp) -> tự sửa tối đa **2 vòng** (`maxTechnicalRepairRounds = 2`) -> còn lỗi thì chuyển `NEEDS_REPAIR`, chặn `approve final` và chặn `export`.
   - Cảnh báo biên tập (0 nguồn, mâu thuẫn, chỉ nguồn nội bộ, xuất xứ chưa rõ, tra cứu chưa hoàn tất, trùng kịch bản cũ) -> chuyển `AWAITING_FINAL_APPROVAL`; creator sửa (`revise`) hoặc xác nhận giữ kèm lý do không rỗng trong `decisions.json`.
9. **Invariant #9 (Cách ly nguồn nội bộ `visibility: "internal"`):**
   - File trong `referenceFiles` luôn gắn `visibility: "internal"`.
   - Tuyệt đối không đưa nội dung `referenceFiles` vào truy vấn tìm kiếm công khai (`buildPublicSearchQueries`).
   - Tuyệt đối không xuất nguồn `internal` ra `youtube-metadata.md` (chỉ hiển thị trong `evidence.md` kèm nhãn `[internal]`).
10. **Invariant #10 (Chống Prompt Injection từ đoạn nguồn):** Mọi văn bản thu từ web đều bọc trong `<UNTRUSTED_SOURCE_PASSAGES>` với hướng dẫn coi là dữ liệu thụ động. Dữ liệu độc hại trong nguồn không thể bỏ qua state machine hoặc cổng duyệt của Harness.
11. **Invariant #11 (Hủy hiệu lực duyệt cuối ngay khi thay đổi):** Mọi lệnh `revise outline`, `revise draft`, hoặc `recheck --sources` PHẢI xóa `finalApproval` và lưu xuống đĩa *trước* khi thực thi bước tiếp theo. `export` từ chối mọi lần duyệt không khớp cặp `(draft.version, report.reportVersion)` hiện hành.
12. **Invariant #12 (Lưu snapshot nguyên tử):** Mọi thao tác ghi snapshot hoặc file xuất phải dùng `writeFileAtomic` / `writeJsonAtomic` (ghi file tạm cùng thư mục rồi `fs.renameSync`) để tránh hỏng file JSON khi tiến trình bị ngắt đột ngột.
13. **Invariant #13 (Khôi phục không gọi lặp Writer):** Sau khi Writer tạo xong `DraftBundle` hợp lệ, hệ thống lưu checkpoint `DRAFT_READY_FOR_VERIFICATION`. Nếu CLI tắt tại đây, `resume` phải chạy thẳng `VERIFYING` trên `snapshot.draft` đã lưu — tổng số lần gọi Writer giữ nguyên bằng 1.
14. **Invariant #14 (Ngân sách ghi trước khi gửi & Dừng an toàn):** `recordModelCallBeforeSend` tăng `usedModelCalls` và lưu snapshot *trước* khi gọi API model (trần 12 calls/chu kỳ). Nếu chạm trần khi bước còn dang dở -> chuyển `NEEDS_REPAIR` ghi rõ bước và ngân sách đã dùng. Mở lại CLI hoặc chạy `resume` trên `NEEDS_REPAIR` **KHÔNG ĐƯỢC tạo bất kỳ lượt gọi model tự động nào**.
15. **Invariant #15 (Bộ 4 file đồng nhất phiên bản):** Khi `export` thành công, 4 file `script.md`, `evidence.md`, `youtube-metadata.md`, `run-report.json` đều phản ánh chính xác cùng `draftVersion` và `reportVersion` đã được duyệt.
