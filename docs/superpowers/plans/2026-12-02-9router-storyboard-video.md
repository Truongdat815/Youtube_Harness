# Kế hoạch tích hợp 9Router và dựng video từ kịch bản

> Khi triển khai, dùng `superpowers:executing-plans` hoặc `superpowers:subagent-driven-development`. Các ô dưới đây dùng để theo dõi kết quả.

**Mục tiêu** — Trong preset YouTube Script Harness, dùng 9Router tạo ảnh cho từng cảnh rồi dựng video YouTube 16:9 từ kịch bản đã duyệt, có lời đọc tiếng Việt và phụ đề.

**Kiến trúc** — Harness lấy `sceneId`, `visualCue`, `narration` và `seconds` từ snapshot theo `runId`. 9Router cung cấp ảnh và lời đọc. Một bước dựng riêng ghép các tài nguyên theo thứ tự cảnh, lưu MP4 và thông tin phiên bản dưới thư mục đầu ra của run.

**Công nghệ** — Node.js 24, TypeScript, Zod, 9Router v0.5.123, FFmpeg/FFprobe, và pilot MoneyPrinterTurbo. Dùng chung workflow cho CLI và plugin DeepSeek Harness.

**Đặc tả** — Phần Thiết kế dưới đây cụ thể hóa mốc dựng video trong [kế hoạch bản tin CLB](2026-12-02-club-news-harness.md#7-dựng-mp4-và-lưu-kết-quả) và áp dụng [quy tắc duyệt hiện có](../../state-machine.md).

## Thiết kế

```text
Kịch bản đã duyệt cuối
  ├─ visualCue từng cảnh → 9Router Image → ảnh storyboard
  └─ narration từng cảnh → 9Router TTS → audio tiếng Việt
                     ↓ ảnh + audio theo sceneId
                Dựng video cục bộ → video.mp4 + subtitles.srt
```

- Demo bản đầu là video ngang **1920 × 1080, 30 fps**, có chuyển động nhẹ trên ảnh và lời đọc từ nguyên văn kịch bản. Thử với 3 cảnh trong khoảng 30–60 giây trước khi chạy cả bản tin CLB khoảng 3 phút.
- Mỗi cảnh gắn với đúng ảnh và lời đọc qua `sceneId`. Thời lượng audio đo được bằng FFprobe quyết định điểm cắt và mốc phụ đề. `seconds` trong kịch bản dùng để báo độ lệch so với thời lượng dự kiến. Bản đầu xuất SRT theo câu với mốc ước tính trong từng cảnh.
- Dựng video là thao tác riêng sau duyệt cuối. Ghi `runId`, `draftVersion`, `reportVersion`, thứ tự cảnh, model ảnh, giọng đọc và thời lượng thực tế vào `video-manifest.json`. MP4, SRT và manifest nằm trong `output/<runId>/video/draft-<draftVersion>-report-<reportVersion>/`.
- Tạo ảnh qua `POST /v1/images/generations` và đọc tiếng Việt qua `POST /v1/audio/speech` trên 9Router. Ưu tiên provider **Gemini API key** cho ảnh và thử **`edge-tts/vi-VN-HoaiMyNeural`** cho audio. Quyền tạo ảnh và giọng đọc cần được xác nhận bằng mẫu thật. [API ảnh của 9Router](https://github.com/decolua/9router/blob/master/skills/9router-image/SKILL.md) · [API TTS của 9Router](https://github.com/decolua/9router/blob/master/skills/9router-tts/SKILL.md)
- Xem trước storyboard từ các `visualCue`. Với bản tin CLB, người dựng dùng ảnh minh họa cho các cảnh tổng quát và có thể cung cấp ảnh thật đã được phép sử dụng nếu cần thể hiện người hoặc sự kiện cụ thể.

### Chọn công cụ dựng

| Công cụ | Cách dùng trong Harness | Quyết định đề xuất |
| --- | --- | --- |
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) | Pilot CLI nhận kịch bản sẵn và ảnh cục bộ. Có giọng đọc, phụ đề và MP4. | Thử vì đã có trong kế hoạch CLB. Dùng cho bản đầu nếu pilot chứng minh giữ nguyên lời thoại, đúng ảnh theo cảnh, thứ tự và phụ đề. |
| [FFmpeg](https://github.com/FFmpeg/FFmpeg) | Node gọi `ffmpeg` và `ffprobe` để dựng từng cảnh từ hai file đã chuẩn bị rồi ghép theo manifest. | Phương án triển khai nếu CLI tổng quát của MoneyPrinterTurbo không bảo đảm các kiểm tra trên. Dùng đường dẫn ảnh và audio do Harness quản lý để giữ liên kết `sceneId`. |
| [Wan2.2](https://github.com/Wan-Video/Wan2.2#run-text-image-to-video-generation) | Sinh clip AI từ ảnh tĩnh rồi đưa clip vào bộ dựng. | Hướng mở rộng nếu cần chuyển động thực trong cảnh. Cấu hình 5B mẫu của upstream yêu cầu GPU ít nhất 24 GB VRAM. |

CLI dự án cục bộ của MoneyPrinterTurbo nhận clip và audio đã mã hóa theo từng cảnh. Pilot phải thử luồng ảnh PNG qua CLI sinh video, hoặc đo với clip đã chuẩn bị nếu thử CLI dự án. [Tài liệu CLI sinh video](https://github.com/harry0703/MoneyPrinterTurbo/blob/main/docs/pypi-description.md) · [Tài liệu dự án cục bộ](https://github.com/harry0703/MoneyPrinterTurbo/blob/main/docs/video-projects.md)

## Giai đoạn 1 — Sinh ảnh storyboard qua 9Router

- [ ] **Kiểm tra một cảnh trên Windows.** Dùng cùng 9Router `http://127.0.0.1:20128` và key ở **Endpoint & Key**. Trong **Media Providers → Image**, cấu hình Gemini bằng key AI Studio và lấy model ID từ danh sách cục bộ. Bản cài hiện có mục Gemini 3.1 Flash Image. Xác nhận `POST /v1/images/generations` trả một ảnh 16:9 đọc được và chốt model ID, định dạng trả về. Google hướng dẫn dùng **Gemini API key** cho tích hợp bên thứ ba. [Gemini API key](https://aistudio.google.com/apikey) · [FAQ Antigravity](https://antigravity.google/docs/faq)
- [ ] **Thêm `NineRouterImageAdapter`.** Tạo `src/adapters/nine-router-image.ts` triển khai `ImageAdapter.generateSceneImage(request): Promise<GeneratedVisual>`. Mở rộng provider trong `src/contracts/draft.ts` và dùng cách đặt tên `images/<sceneId>.<ext>` cùng cơ chế ghi nguyên tử ở adapter hiện tại. Đọc ảnh base64 từ `data[0].b64_json`, xác thực kích thước và loại file. Nếu pilot trả URL, xác định cách tải phù hợp với provider đã chọn trước khi hỗ trợ nhánh này. Chỉ gửi mô tả hình cần thiết cho cảnh, giữ tài liệu nguồn và dữ liệu kiểm chứng trong Harness.
- [ ] **Nối cấu hình và luồng hiện có.** Thêm `IMAGE_PROVIDER=gemini|9router` mặc định `gemini`, `NINEROUTER_URL`, `NINEROUTER_API_KEY` và `NINEROUTER_IMAGE_MODEL` trong `src/config.ts` và `.env.example`. Đổi factory trong `src/adapters/gemini-image.ts` và cập nhật kiểm tra Live Visuals ở `src/doctor.ts` theo provider được chọn. CLI `generate-images`, Web Studio và `ysh_export` có `withImages` dùng lại factory. Key chỉ được đọc phía server, và `mock` vẫn dùng `MockImageAdapter`.
- [ ] **Kiểm thử adapter và các entry point.** Dùng fixture HTTP giả trong `tests/adapters-live-http.test.ts` và các fixture sẵn trong `tests/chat-and-visuals.test.ts`. Kiểm tra ảnh base64 hợp lệ, phản hồi không có ảnh, timeout, `401`, `403`, `429`, báo lỗi đúng cảnh, không lộ key và chọn đúng adapter ở CLI/plugin. Chạy lại một cảnh Live từ Harness sau khi fixture pass.

## Giai đoạn 2 — Tạo lời đọc và dựng MP4

- [ ] **Pilot renderer.** Chuẩn bị 3 ảnh có số thứ tự và 3 đoạn thoại có dấu tiếng Việt, với thời lượng khác nhau. Thử MoneyPrinterTurbo bằng `--video-script`, `--video-source local`, tỉ lệ `16:9` và tắt nhạc trong pilot. So ảnh và đoạn thoại tại đầu, giữa và cuối. Nếu ảnh bị lặp, tráo hoặc lệch cảnh, chọn FFmpeg trực tiếp. Hệ thống hiện chưa thấy `ffmpeg.exe` và `ffprobe.exe` trên PATH. Xác nhận hai lệnh cùng encoder H.264 trước khi triển khai. [Bản FFmpeg cho Windows](https://ffmpeg.org/download.html#build-windows)
- [ ] **Chuẩn hóa đầu vào render.** Tạo `src/video/render-video.ts` với `renderApprovedVideo(runId, outputDir, options)`. Dùng `assertExportEligible` trong `src/workflow/guards.ts` trước khi tạo thêm ảnh hoặc lời đọc. Ghép `DraftScene` và ảnh theo `sceneId`, kiểm tra file tồn tại và đúng phiên bản. Tạo ảnh cho các cảnh còn thiếu bằng luồng giai đoạn 1. Nếu ảnh đang là SVG từ một run cũ, raster hóa cục bộ hoặc báo cảnh cần tạo lại trước khi render.
- [ ] **Tạo voiceover và timeline.** Thêm `src/adapters/nine-router-speech.ts` dùng `NINEROUTER_TTS_MODEL`, gửi nguyên văn `scene.narration` của đúng cảnh và lưu audio theo `sceneId`. Đo audio bằng FFprobe, chuẩn hóa sample rate cho tất cả cảnh và chia SRT theo câu. Ghi mỗi mốc cảnh theo tổng thời lượng của các cảnh trước. Tài nguyên đã tạo hợp lệ được dùng lại khi cùng phiên bản và cấu hình. Khi chạy lại, báo chính xác cảnh còn thiếu hoặc lỗi.
- [ ] **Tích hợp renderer đã qua pilot.** Thêm `src/video/renderer.ts` gọi executable bằng mảng đối số. Nếu dùng MoneyPrinterTurbo, chuyển chính audio đã chuẩn bị và ảnh tương ứng từ manifest vào bộ dựng. Với FFmpeg trực tiếp, chuẩn hóa khung hình 1080p, chuyển động pan/zoom nhẹ, mã hóa H.264/AAC và ghép cảnh theo manifest. Render vào thư mục tạm và chỉ công bố MP4 sau khi FFprobe xác nhận có cả audio và video. Dùng khóa theo run và phiên bản để tránh hai job dựng trùng, và kiểm tra lại lượt duyệt trước khi công bố kết quả.
- [ ] **Nối CLI, DeepSeek Harness và Web Studio.** Tạo lệnh `npm run cli -- render-video <runId>` trong `src/cli/commands.ts`. Thêm `ysh_render_video` trong `dsh-plugin/index.js`, với bridge ở `dsh-plugin/lib/workflow-bridge.js` dùng chung workflow. Sau khi CLI và tool chạy ổn, thêm nút **Dựng video** ở `src/web/ui.html` và route xử lý trong `src/web/server.ts`. Cả ba entry point hiển thị tiến độ theo cảnh và đường dẫn MP4/SRT khi hoàn tất. Lưu Drive và tải YouTube thuộc mốc riêng trong kế hoạch CLB.
- [ ] **Nghiệm thu.** Test fixture có 3 cảnh và tiếng Việt, cảnh thiếu hoặc lỗi ảnh, media cũ, mất lượt duyệt trong khi render, đường dẫn Windows có khoảng trắng và subprocess lỗi. Xác nhận video đúng thứ tự, phụ đề kết thúc trong thời lượng, retry dùng lại media thành công và hai lần chạy đồng thời không ghi đè bản tốt. Chạy `npm run typecheck`, `npm test` và `npm run doctor`. Sau đó render một MP4 Live từ 3 cảnh đã duyệt và mở phát để kiểm tra hình, giọng và phụ đề.
