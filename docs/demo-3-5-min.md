# Kịch bản Demo 3–5 phút (Chủ đề: Vì sao bầu trời có màu xanh?)

## Mục tiêu trình chiếu
Chứng minh trong 3–5 phút toàn bộ giá trị của Harness:
1. Dừng đúng cổng duyệt dàn ý trước khi viết.
2. Tự động bắt **số liệu thiếu nguồn nằm riêng ở tiêu đề** (`title`) và **đoạn trùng lặp kịch bản cũ** (`old-light-scattering.md`).
3. Gộp trùng xuất xứ `originId` (NASA Science + bản đăng lại chỉ tính 1 nguồn; cộng NOAA GML = 2 nguồn; đoạn blog chụp ảnh `unrelated` không làm tăng số nguồn).
4. Sửa theo phản hồi creator, duyệt đúng cặp phiên bản và xuất đủ 4 file + ảnh minh họa cảnh.

## Các bước thao tác trực tiếp trên terminal

Chạy nhanh tự động toàn bộ luồng:
```bash
node scripts/demo-mock.mjs
```

Hoặc chạy từng lệnh để giải thích cho giảng viên/hội đồng:
```bash
# Phút 0:00 - 0:45: Khởi tạo phiên & xem dàn ý v1
npm run cli -- start --brief fixtures/brief.json --mode mock
npm run cli -- show <run-id>

# Phút 0:45 - 1:45: Duyệt dàn ý -> xem cảnh báo tiêu đề 92% thiếu nguồn & cảnh S02 trùng kịch bản cũ
npm run cli -- approve <run-id> outline --version 1
npm run cli -- show <run-id>

# Phút 1:45 - 2:45: Thử duyệt thiếu quyết định (bị chặn!) -> sửa draft v2 theo phản hồi
npm run cli -- approve <run-id> final --draft-version 1 --report-version 1 --decisions fixtures/decisions-partial.json
npm run cli -- revise <run-id> draft --note "Bỏ số liệu thiếu nguồn ở tiêu đề và viết lại đoạn trùng kịch bản cũ"

# Phút 2:45 - 3:45: Duyệt cuối draft v2 / report v2 -> xuất 4 file + ảnh cảnh
npm run cli -- approve <run-id> final --draft-version 2 --report-version 2 --decisions fixtures/decisions-empty.json
npm run cli -- export <run-id> --out output/demo --with-images

# Phút 3:45 - 4:30: Chiếu bảng so sánh Viết trực tiếp vs Harness & báo cáo chấm Verifier
npm run cli -- compare-baseline --brief fixtures/brief.json --mode mock
npm run eval:verifier -- --mode mock
```
