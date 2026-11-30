# CLAUDE.md

Dự án này sử dụng [AGENTS.md](AGENTS.md) làm nguồn ngữ cảnh chuẩn duy nhất cho mọi AI coding agent.

Hãy đọc đầy đủ [AGENTS.md](AGENTS.md) trước khi chỉnh sửa mã nguồn. Các quy tắc tối quan trọng khi làm việc với repo này:
1. Runtime: **Node.js 24 native TypeScript** (`erasableSyntaxOnly: true`) — cấm TS `enum`/`namespace`, bắt buộc import nội bộ có đuôi `.ts`.
2. Stack Live: **DeepSeek API** (chat lấy brief + 4 vai trò harness), **Tavily Search API** (thu thập nguồn công khai), **Google Gemini Image API** (tạo ảnh minh họa từng cảnh).
3. Không bao giờ phá vỡ 15 bất biến hệ thống tại [docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md](docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md).
4. Luôn chạy `npm run typecheck` và `npm test` sau khi chỉnh sửa — mọi test phải pass 100% ở chế độ mock không cần API key.
