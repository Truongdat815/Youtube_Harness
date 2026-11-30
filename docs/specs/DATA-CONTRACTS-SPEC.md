# Đặc tả Hợp đồng Dữ liệu (Data Contracts Spec)

Mọi kiểu dữ liệu dưới đây được định nghĩa bằng Zod v4 tại `src/contracts/*` và export tập trung qua `src/contracts.ts`.

---

## 1. `CreatorBrief` (`src/contracts/brief.ts`)
```json
{
  "topic": "Vì sao bầu trời có màu xanh?",
  "audience": "Học sinh, sinh viên và người xem phổ thông",
  "targetMinutes": 5,
  "creatorAngle": "Giải thích bằng hình ảnh trực quan không dùng công thức toán phức tạp",
  "creatorExperiences": ["Trải nghiệm ngắm bầu trời sau cơn mưa lúc nhỏ"],
  "referenceFiles": ["fixtures/reference-notes/creator-physics-note.md"],
  "previousScripts": ["fixtures/previous-scripts/old-light-scattering.md"],
  "constraints": ["Tiếng Việt dễ nghe khi đọc voice-over"],
  "researchQuestions": ["Cơ chế tán xạ Rayleigh trong khí quyển"],
  "keywords": ["tán xạ Rayleigh", "NASA Science"]
}
```
- Bắt buộc: `topic` (không rỗng), `audience` (không rỗng), `targetMinutes` (> 0).
- Nếu `creatorAngle` rỗng hoặc < 5 ký tự -> bước 1 dừng ở `AWAITING_BRIEF_ANGLE`.

## 2. `Source` & `Passage` (`src/contracts/source.ts`)
```json
{
  "sources": [
    {
      "sourceId": "SRC01",
      "title": "NASA Science — Wave Behaviors",
      "url": "https://science.nasa.gov/ems/03_behaviors/",
      "authorOrOrg": "NASA Science",
      "originId": "origin:nasa-wave-behaviors",
      "visibility": "public"
    }
  ],
  "passages": [
    {
      "passageId": "P01",
      "sourceId": "SRC01",
      "text": "Các phân tử khí nitơ và oxy trong khí quyển tán xạ ánh sáng bước sóng ngắn hiệu quả hơn..."
    }
  ]
}
```
- File truyền cho lệnh `recheck --sources <file.json>` phải tuân theo đúng cặp `{ sources, passages }` này (`SourcesInputFileSchema`).

## 3. `Outline` & `DraftBundle` (`src/contracts/outline.ts`, `src/contracts/draft.ts`)
- `sceneId` bắt buộc khớp regex `/^S\d{2,}$/` (`S01`, `S02`, ...).
- `Outline`: `{ version, estimatedMinutes, scenes: [{ sceneId, purpose, keyPoints[], seconds, passageIds[] }], revisionNote? }`.
- `DraftBundle`: `{ version, outlineVersion, title, description, scenes: [{ sceneId, narration, visualCue, seconds, passageIds[] }], revisionNote? }`.
- `GeneratedVisual`: `{ sceneId, prompt, provider: "gemini"|"mock", model, filePath, mimeType, createdAt, error? }`.

## 4. `Claim`, `EvidenceLink` & `ClaimAssessment` (`src/contracts/evidence.ts`)
- `Claim.location` bắt buộc khớp `/^(title|description|scenes\.S\d{2,}\.narration)$/`.
- `Claim.kind`: `"fact" | "creator_view"`.
- `EvidenceLink.verdict`: `"supports" | "partial" | "unrelated" | "conflicts"`.
- `ClaimAssessment.evidenceLevel`: `"two_plus_sources" | "one_source" | "no_source_found" | "creator_view"`.

## 5. `ReviewReport` & `DecisionsFile` (`src/contracts/review.ts`)
- `ReviewReport`: chứa `reportVersion`, `draftVersion`, `searchStatus`, `claims[]`, `evidenceLinks[]`, `assessments[]`, `similarityFlags[]`, `similarityNote?`, `warnings[]`, `errors[]`, `repairCount`, `createdAt`.
- `DecisionsFile` (`decisions.json` truyền vào `approve final`):
```json
{
  "decisions": [
    {
      "warningId": "W:unverified_claim:C01",
      "action": "keep",
      "reason": "Creator xác nhận giữ câu này kèm lý do cụ thể."
    }
  ]
}
```
- Khi `report.warnings` không còn mục nào có `requiresDecision: true`, danh sách `decisions` có thể rỗng `[]`.

## 6. `RunSnapshot` (`src/contracts/run.ts`)
- Toàn bộ trạng thái một phiên được lưu trong **1 file JSON duy nhất** `runs/<runId>.json`: `runId`, `mode`, `status`, `brief`, `briefCheck`, `sources`, `passages`, `searchStatus`, `searchLogs`, `outline`, `outlineHistory`, `outlineApproval`, `draft`, `draftHistory`, `report`, `reportHistory`, `finalApproval`, `generatedVisuals`, `repairState`, `budget`, `events`, `pendingRevisionNote`, `pendingRepairCount`.
