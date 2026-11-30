# Kiến trúc YouTube Script Harness

## 1. Tách biệt Harness (Code thuần) và LLM (DeepSeek / Gemini)

Hệ thống không giao quyền điều khiển quy trình cho LLM. Mọi ranh giới an toàn và tính nhất quán đều được thực thi bằng mã TypeScript kiểm tra chặt bằng Zod:
