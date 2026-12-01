---
name: youtube-script-harness
description: Quy trình sản xuất kịch bản YouTube giáo dục tiếng Việt có kiểm chứng bằng chứng với 2 cổng duyệt bắt buộc (Outline Gate & Final Gate) qua các tool ysh_*.
whenToUse: Dùng khi người dùng muốn lên dàn ý, viết, kiểm chứng nguồn, sửa hoặc xuất kịch bản YouTube tiếng Việt bằng YouTube Script Harness.
keywords: [youtube, script, harness, fact-check, evidence, storyboard]
---

# Hướng dẫn vận hành YouTube Script Harness trong DeepSeek Harness

## Luồng chuẩn
1. Dùng `ysh_start` để khởi tạo phiên từ `brief` (`topic`, `audience`, `targetMinutes`, `creatorAngle`, tùy chọn `referenceFiles` và `previousScripts`).
2. Nếu trạng thái là `AWAITING_BRIEF_ANGLE`, hỏi creator góc nhìn riêng rồi gọi `ysh_answer`.
3. Khi đạt `AWAITING_OUTLINE_APPROVAL`, trình bày dàn ý và chờ creator xác nhận trước khi gọi `ysh_approve_outline` (hoặc `ysh_revise` với `target: "outline"`).
4. Khi đạt `AWAITING_FINAL_APPROVAL`, trình bày bảng bằng chứng (`2+ nguồn`, `1 nguồn`, `chưa tìm thấy nguồn`), cờ mâu thuẫn (`conflicts`) và trùng lặp kịch bản cũ. Hỏi creator sửa (`ysh_revise` target `draft`), đổi nguồn (`ysh_recheck`), hoặc duyệt cuối kèm quyết định có lý do (`ysh_approve_final`).
5. Sau khi `FINAL_APPROVED`, gọi `ysh_export` để xuất đủ 4 file: `script.md`, `evidence.md`, `youtube-metadata.md` (chỉ nguồn công khai) và `run-report.json`.

## Quy tắc không thể thương lượng
- Không bao giờ sửa tay `runs/*.json`.
- Không tự tạo quyết định duyệt cuối thay creator.
- Khi phiên ở `NEEDS_REPAIR`, dừng lại báo lý do cho creator, không chạy lặp mù quáng.
