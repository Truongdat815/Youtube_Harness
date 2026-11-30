# 06 — Bộ Prompt Mồi cho AI của từng Thành viên (Copy-Paste Ready)

Mỗi thành viên trong nhóm 5 người có thể copy đúng đoạn prompt dưới đây dán vào đầu phiên trò chuyện với AI của mình (Cursor / Claude Code / Codex / Antigravity / Copilot) để AI nắm ngay bối cảnh và không sửa sai sang phần của người khác.

---

## Prompt mồi chung (Dán đầu mọi phiên mới)
```text
Hãy đọc AGENTS.md và docs/ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md trước khi làm bất cứ việc gì.
Đây là dự án YouTube Script Harness chạy Node.js 24 native TypeScript (erasableSyntaxOnly: true, bắt buộc đuôi .ts khi import, dùng Zod v4 và node:test).
Stack live gồm: DeepSeek API (chat lấy brief + 4 vai trò harness), Tavily Search API (tìm nguồn công khai), Google Gemini Image API (sinh ảnh minh họa từng cảnh).
Sau khi sửa code, luôn chạy `npm run typecheck` và `npm test` để xác nhận pass 100%.
```

---

## Prompt cho Người 1 (Contract, Workflow, RunStore, Điểm duyệt)
```text
Đọc AGENTS.md, docs/state-machine.md, docs/specs/DATA-CONTRACTS-SPEC.md và src/workflow.ts.
Phạm vi của tôi là src/contracts/*, src/run-store.ts, src/workflow.ts và src/workflow/*.
Nhiệm vụ cần làm: <mô tả yêu cầu cụ thể>.
Đảm bảo không phá vỡ bất biến checkpoint sau Writer (DRAFT_READY_FOR_VERIFICATION), hủy duyệt cuối khi revise/recheck, và không tự gọi model khi NEEDS_REPAIR. Chạy `npm run typecheck && npm test` sau khi xong.
```

## Prompt cho Người 2 (Tavily Search, Ingestion, Gộp xuất xứ originId)
```text
Đọc AGENTS.md, docs/ai-context/01-AI-TOOLS-AND-MODELS.md, src/adapters/search.ts và src/ingestion.ts.
Phạm vi của tôi là src/adapters/search.ts, src/ingestion.ts và src/utils/url.ts.
Nhiệm vụ cần làm: <mô tả yêu cầu cụ thể>.
Giữ nghiêm quy tắc: tối đa 3 truy vấn công khai (không đọc referenceFiles), tối đa 8 nguồn công khai, retry 1 lần khi timeout -> searchStatus="incomplete", chuẩn hóa URL và gộp xuất xứ originId. Kiểm chứng bằng `npm run typecheck && npm test`.
```

## Prompt cho Người 3 (DeepSeek Model Adapter, Gemini Image Adapter, Chat Brief, Prompts, Writer)
```text
Đọc AGENTS.md, docs/ai-context/01-AI-TOOLS-AND-MODELS.md, docs/specs/PROMPTS-AND-SAFETY-SPEC.md, src/adapters/model.ts và src/adapters/gemini-image.ts.
Phạm vi của tôi là src/adapters/model.ts, src/adapters/gemini-image.ts, src/chat-brief.ts và src/prompts/*.
Nhiệm vụ cần làm: <mô tả yêu cầu cụ thể>.
Giữ nghiêm thẻ <UNTRUSTED_SOURCE_PASSAGES> chống prompt injection, giữ temperature=0 cho verifier, giữ MockModelAdapter và MockImageAdapter tất định cho test offline. Chạy `npm run typecheck && npm test` sau khi xong.
```

## Prompt cho Người 4 (Verifier, Evidence Scoring, Similarity, Bộ chấm Verifier Live)
```text
Đọc AGENTS.md, docs/ai-context/05-TESTING-AND-EVAL-GUIDE.md, src/evidence.ts, src/similarity.ts và src/verifier-eval.ts.
Phạm vi của tôi là src/evidence/*, src/similarity.ts, src/verifier-eval.ts và fixtures/verifier-benchmark/*.
Nhiệm vụ cần làm: <mô tả yêu cầu cụ thể>.
Giữ nghiêm quy tắc: chỉ đếm verdict="supports", gộp theo originId, kiểm trích dẫn tiếng Việt NFC ở cả title/description/scenes, ngưỡng Jaccard 5-token >= 0.60 cho đoạn >= 12 token. Kiểm chứng bằng `npm run typecheck && npm test` và `npm run eval:verifier -- --mode live` khi có key.
```

## Prompt cho Người 5 (CLI, Export 4 file, Baseline Compare, Demo & E2E)
```text
Đọc AGENTS.md, docs/specs/CLI-AND-EXPORT-SPEC.md, src/cli/commands.ts và src/export.ts.
Phạm vi của tôi là src/cli/*, src/export/*, src/benchmark-compare.ts, src/doctor.ts, src/history.ts và scripts/demo-mock.mjs.
Nhiệm vụ cần làm: <mô tả yêu cầu cụ thể>.
Đảm bảo youtube-metadata.md KHÔNG BAO GIỜ chứa nguồn visibility="internal", export chặn mọi trạng thái chưa FINAL_APPROVED hoặc lệch cặp phiên bản. Chạy `npm run typecheck && npm test && npm run demo` sau khi xong.
```
