# Bộ dữ liệu chấm Verifier (Human-Labeled Benchmark)

Bộ dữ liệu `dataset.json` được thiết kế theo Mục 3 của kế hoạch triển khai:
- Có ít nhất 1 phát biểu số liệu **chỉ xuất hiện ở `title`** ("Tỷ lệ hoàn thành tăng 30% trong nhóm A") để đo đồng thời bước trích xuất phát biểu.
- Bao gồm đủ 4 nhãn chuẩn cho từng cặp phát biểu–đoạn nguồn:
  - `supports`: đúng con số và phạm vi (30% vs 30%)
  - `conflicts`: sai lệch số liệu (30% vs 3%)
  - `partial`: chỉ nói tăng chung chung, không đủ con số 30%
  - `unrelated`: cùng nhắc nhóm A nhưng nói về buổi giới thiệu chương trình

## Cách chạy đánh giá với model thật (DeepSeek live)
```bash
npm run eval:verifier -- --mode live --out output/verifier-eval
```
Kết quả được lưu riêng tại `output/verifier-eval/verifier-eval-live.md` và `.json` (tách biệt hoàn toàn với bộ test `mock`).
