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
