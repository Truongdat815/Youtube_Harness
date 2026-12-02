# Bàn giao cho Antigravity — 9Router và dựng video từ kịch bản

Mở thư mục `Youtube_Harness` bằng Antigravity và yêu cầu agent đọc file này. Đây là nhiệm vụ triển khai cho agent lập trình trong Antigravity. 9Router là dịch vụ media mà ứng dụng sẽ gọi.

## Nhiệm vụ

Tích hợp 9Router để tạo ảnh storyboard, đọc lời thoại tiếng Việt và dựng MP4 từ một `runId` đã duyệt cuối trong YouTube Script Harness. Demo 3 cảnh, 30–60 giây, 1920×1080, 30 fps. Mỗi cảnh giữ đúng ảnh và lời thoại của `sceneId` tương ứng. Xuất video, phụ đề và manifest ghi cặp phiên bản đã dùng.

### Đọc trước khi sửa

1. [AGENTS.md](../../../AGENTS.md) — quy tắc repo, kiểm chứng và hai lượt duyệt.
2. [Kế hoạch tích hợp 9Router và dựng video](2026-12-02-9router-storyboard-video.md) — thiết kế, cấu hình và các bước triển khai chi tiết.
3. [Máy trạng thái](../../state-machine.md) và [README plugin DeepSeek Harness](../../../dsh-plugin/README.md) — luồng duyệt và cách gọi tool hiện tại.

### Trạng thái lúc bàn giao

- Workspace Windows `C:\Users\nhatn\Documents\ChatGPT\Harness Engineering\Youtube_Harness`, nhánh `feat/club-news-harness`, HEAD `3102ea2`. Kiểm tra `git status` và HEAD trước khi sửa để nhận diện các thay đổi mới của người dùng. Kế hoạch thiết kế và file bàn giao là tài liệu cục bộ, mang cả hai file nếu mở từ một checkout khác.
- Kế hoạch đã được viết. Code 9Router Image/TTS, lệnh `render-video`, tool `ysh_render_video` và nút Web Studio chưa được triển khai khi bàn giao. Baseline đã chạy `typecheck`, 209 test mock pass và `doctor`. Test Web Studio cần kết nối localhost.
- Đã thấy 9Router v0.5.123 có endpoint tạo ảnh và đọc văn bản. Lần kiểm tra trước chỉ xác nhận một lượt gọi **chat** qua 9Router. Quyền gọi model ảnh và TTS phải thử riêng. Lần kiểm tra gần nhất chưa thấy `ffmpeg.exe` hoặc `ffprobe.exe` trên PATH.

## Thứ tự triển khai

### 1. Thêm provider ảnh 9Router

- [ ] Đọc `src/adapters/gemini-image.ts`, `src/workflow/steps/visual-step.ts`, `src/config.ts` và `src/doctor.ts`. Kiểm tra điểm gọi factory ở `src/cli/commands.ts`, `src/web/server.ts` và `dsh-plugin/lib/workflow-bridge.js`.
- [ ] Thêm `NineRouterImageAdapter` theo `ImageAdapter` và chọn bằng `IMAGE_PROVIDER=9router`. Dùng `NINEROUTER_URL`, `NINEROUTER_API_KEY`, `NINEROUTER_IMAGE_MODEL`. Ưu tiên kết nối Gemini API key trong 9Router và lấy model ID từ danh sách image thực tế. Giữ format `GeneratedVisual`, chấp nhận snapshot cũ và dùng `MockImageAdapter` trong mock. Chỉ yêu cầu credential của provider đã chọn, kể cả khi `ysh_export` bật `withImages`.
- [ ] Thêm test HTTP giả cho ảnh hợp lệ, body thiếu ảnh, timeout và lỗi provider, rồi chạy qua entry point `generate-images` hoặc `ysh_export` có ảnh. Nếu có đủ credential, gọi thử đúng một `visualCue` và xác nhận nhận được file ảnh đọc được. Nếu thiếu key hoặc quyền upstream, ghi điều kiện còn thiếu và tiếp tục bằng fixture.

### 2. Dựng video từ snapshot đã duyệt

- [ ] Chuẩn bị fixture 3 cảnh có hình phân biệt, lời Việt và thời lượng khác nhau. Pilot [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) bằng lời thoại có sẵn và media local. Chọn nó nếu kiểm tra được ảnh, audio và thứ tự cảnh. Nếu không giữ đúng timeline, triển khai [FFmpeg](https://github.com/FFmpeg/FFmpeg) trực tiếp. Ghi lại renderer đã chọn và kết quả pilot.
- [ ] Dùng `assertExportEligible` trước khi chuẩn bị media. Đọc `sceneId`, `visualCue` và `narration` từ snapshot, và kiểm tra lại cặp `draftVersion`/`reportVersion` trước khi công bố video. Tạo TTS theo cảnh qua `POST /v1/audio/speech`; thử `edge-tts/vi-VN-HoaiMyNeural`, cấu hình bằng `NINEROUTER_TTS_MODEL`.
- [ ] Ghép media theo `sceneId`, đo thời lượng audio bằng FFprobe và tạo SRT theo câu. Lưu kết quả tại `output/<runId>/video/draft-<draftVersion>-report-<reportVersion>/` gồm `video.mp4`, `subtitles.srt`, `video-manifest.json`. Dùng lại ảnh/audio hợp lệ theo phiên bản và cấu hình. Giữ bản tốt khi job lỗi, khi retry hoặc khi có hai job cùng phiên bản.
- [ ] Nối lệnh `npm run cli -- render-video <runId>` trước, rồi dùng cùng workflow trong tool `ysh_render_video` và nút **Dựng video** của Web Studio. Hiện đường dẫn kết quả và lỗi theo cảnh. Phạm vi bản này kết thúc ở các file xuất cục bộ. Đồng bộ Drive và tải YouTube là mốc riêng.

## Nghiệm thu và báo lại

| Kiểm tra | Kết quả cần thấy |
| --- | --- |
| Ảnh qua 9Router | Fixture chứng minh lưu đúng ảnh và báo đúng lỗi từng cảnh. Live chỉ xác nhận khi nhận được file ảnh thực tế. |
| Điều kiện xuất | Run chưa duyệt, đã mất hiệu lực duyệt hoặc lệch phiên bản bị chặn trước khi gửi request media. Nếu phiên thay đổi trong khi render, kết quả cũ không được công bố như bản hiện hành. |
| Video 3 cảnh | FFprobe xác nhận có video và audio. Mở phát để kiểm tra ảnh đúng thứ tự, lời tiếng Việt và mốc phụ đề nằm trong thời lượng. |
| Kiểm tra repo | Chạy `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run doctor`. Báo kết quả thực tế của mock và Live. |

Key được cấu hình qua `.env` cục bộ và chỉ đọc phía server. Khi cần nhắc người dùng cấu hình, nêu tên biến. Trong báo cáo cuối, gửi các file đã sửa, renderer đã chọn, lệnh chạy, kết quả test, đường dẫn MP4/SRT/manifest nếu đã dựng được, và phần nào còn chờ credential hoặc binary.
