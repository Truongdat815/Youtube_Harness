---
name: verify
description: Chạy bộ kiểm chứng bắt buộc (typecheck, unit/acceptance tests, doctor và kiểm tra plugin DSH) trước khi kết thúc phiên làm việc hoặc commit.
whenToUse: Dùng trước khi báo hoàn thành bất kỳ thay đổi mã nguồn, prompt, schema hoặc giao diện nào trong YouTube Script Harness.
keywords: [verify, test, typecheck, doctor, clean-state]
---

# Quy trình Kiểm chứng Chuẩn (Sensor)

KHÔNG BAO GIỜ báo "đã xong" khi chưa chạy và quan sát trực tiếp kết quả của đủ 4 cảm biến sau:

1. **Kiểm tra kiểu TypeScript (Node 24 `erasableSyntaxOnly: true`):**
   ```bash
   npm run typecheck
   ```
2. **Chạy toàn bộ bộ test tự động (100% chế độ `mock`, không cần API key):**
   ```bash
   npm test
   ```
3. **Kiểm tra gói plugin DeepSeek Harness (`dsh-plugin/`):**
   ```bash
   npm --prefix dsh-plugin test
   ```
4. **Kiểm tra sức khỏe môi trường & toàn vẹn fixtures:**
   ```bash
   npm run doctor
   ```

## Kiểm tra trạng thái sạch & an toàn bí mật
- Đảm bảo `.env` không bao giờ nằm trong Git: `git ls-files .env` phải trả về rỗng.
- Cập nhật trạng thái `passes` trong `feature_list.json` và ghi nhật ký bàn giao vào `progress.md` khi hoàn thành tính năng hoặc sửa lỗi lớn.
- Nếu chỉnh sửa `src/web/ui.html`, chạy thêm `fk_detect` để xác nhận 0 anti-patterns thiết kế.
