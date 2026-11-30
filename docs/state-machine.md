# Máy trạng thái (State Machine) & Khôi phục sự cố

## 1. Sơ đồ chuyển trạng thái

```mermaid
stateDiagram-v2
    [*] --> INITIALIZED
    INITIALIZED --> AWAITING_BRIEF_ANGLE: Thiếu creatorAngle
    INITIALIZED --> COLLECTING_SOURCES: Đủ creatorAngle
    AWAITING_BRIEF_ANGLE --> COLLECTING_SOURCES: Lệnh answer --angle
    COLLECTING_SOURCES --> GENERATING_OUTLINE
    GENERATING_OUTLINE --> AWAITING_OUTLINE_APPROVAL
    AWAITING_OUTLINE_APPROVAL --> GENERATING_OUTLINE: revise outline
    AWAITING_OUTLINE_APPROVAL --> WRITING_DRAFT: approve outline --version N
    WRITING_DRAFT --> DRAFT_READY_FOR_VERIFICATION: Đạt schema & ID nguồn
    WRITING_DRAFT --> NEEDS_REPAIR: Hết 2 vòng sửa hoặc hết 12 calls
    DRAFT_READY_FOR_VERIFICATION --> VERIFYING: Tự chạy hoặc resume
    VERIFYING --> AWAITING_FINAL_APPROVAL: Hết lỗi kỹ thuật
    VERIFYING --> NEEDS_REPAIR: Lỗi kỹ thuật > 2 vòng hoặc hết 12 calls
    NEEDS_REPAIR --> WRITING_DRAFT: Creator chạy revise draft
    NEEDS_REPAIR --> VERIFYING: Creator chạy recheck --sources
    AWAITING_FINAL_APPROVAL --> FINAL_APPROVED: approve final đúng cặp version & đủ decisions
    AWAITING_FINAL_APPROVAL --> WRITING_DRAFT: revise draft
    AWAITING_FINAL_APPROVAL --> VERIFYING: recheck --sources
    FINAL_APPROVED --> EXPORTED: export --out
    FINAL_APPROVED --> WRITING_DRAFT: revise draft (hủy duyệt cũ)
    FINAL_APPROVED --> VERIFYING: recheck --sources (hủy duyệt cũ)
```

## 2. Cơ chế chống mất trạng thái & kiểm soát ngân sách

1. **Atomic Snapshot:** Mọi lần lưu phiên đều ghi ra file tạm `.run-<id>.<pid>-<ts>.tmp` trong cùng thư mục `runs/` rồi gọi `fs.renameSync`.
2. **Checkpoint sau Writer:** Ngay khi Writer sinh xong `DraftBundle` hợp lệ, hệ thống lưu trạng thái `DRAFT_READY_FOR_VERIFICATION` trước khi gọi Verifier. Nếu CLI bị tắt đột ngột tại đây, lệnh `resume <run-id>` sẽ đọc lại đúng bản nháp đã lưu và chạy thẳng bước `VERIFYING` — tổng số lần gọi Writer không bao giờ bị lặp lại.
3. **Ghi nhận bộ đếm trước khi gửi:** `recordModelCallBeforeSend` tăng `usedModelCalls` và lưu snapshot xuống đĩa *trước* khi gửi HTTP request ra DeepSeek.
4. **Dừng an toàn tại `NEEDS_REPAIR`:** Khi chạm trần 12 lượt gọi/lượt xử lý hoặc còn lỗi kỹ thuật sau 2 vòng sửa, phiên lưu `NEEDS_REPAIR` kèm tên bước và lý do. Mở lại CLI hoặc chạy `resume` sẽ **không tạo thêm bất kỳ lượt gọi model tự động nào**. Creator phải chủ động chạy `revise` hoặc `recheck` để mở chu kỳ ngân sách mới.
