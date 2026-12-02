# Kế hoạch triển khai bản tin CLB trong YouTubeHarness

> Khi triển khai từng nhóm việc, dùng `superpowers:executing-plans` hoặc `superpowers:subagent-driven-development`. Các ô đánh dấu dưới đây dùng để theo dõi kết quả.

**Mục tiêu** — Theo dõi hoạt động từ 2–3 CLB trong trường, chọn tin theo tuần và tạo kịch bản YouTube tiếng Việt có link gốc để đối chiếu. Bắt đầu với Cóc Sài Gòn và một bản tin dài khoảng 3 phút.

**Kiến trúc** — Luồng thu thập tạo danh sách bài để người dùng xem và chọn. Khi bắt đầu một phiên bản tin, Harness chụp lại nội dung đã chọn, chuyển thành `Source` và `Passage`, rồi chạy luồng lập dàn ý, viết, kiểm chứng và duyệt hiện có.

**Công nghệ** — Node.js 24, TypeScript, Zod, `node:test`, Web Studio và kho JSON của dự án. DeepSeek dùng cho Live. Meta Graph API dùng khi app có quyền đọc fanpage.

**Đặc tả** — Phần Thiết kế bên dưới mô tả hành vi mới. Quy trình duyệt và kiểm chứng tuân theo [máy trạng thái](../../state-machine.md) và [các bất biến của repo](../../ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md).

## Thiết kế

### Người dùng sẽ làm gì?

1. Mở **Bản tin CLB** trong Web Studio. Xem tên CLB, link, ngày đăng và loại tin. Có thể nhập link bài Facebook kèm caption gốc.
2. Chọn 3–5 tin cho bản demo. Với mỗi tin, xem đơn vị tổ chức và ngày diễn ra hoặc hạn đăng ký nếu có trong nguồn. Tin thiếu thông tin hiển thị trường chưa xác nhận để người dùng xem lại.
3. Bấm **Tạo dàn ý**, duyệt dàn ý rồi kiểm tra lời thoại và báo cáo bằng chứng. Sau khi duyệt cuối, tải `script.md`, `evidence.md`, `youtube-metadata.md` và `run-report.json`.
4. Khi có nguồn đọc tự động, danh sách tin được cập nhật hằng ngày. Cuối tuần, người dùng mở danh sách, chọn tin và chạy cùng quy trình.

```mermaid
flowchart LR
    A["Website CLB, Facebook có quyền đọc hoặc link + caption"] --> B["Chuẩn hóa bài và gộp trùng"]
    B --> C["Người dùng chọn tin"]
    C --> D["Lưu nguồn vào phiên Harness"]
    D --> E["Lập và duyệt dàn ý"]
    E --> F["Viết và kiểm chứng"]
    F --> G["Duyệt cuối và xuất file"]
```

### Nguồn dữ liệu

| Nguồn | Vai trò trong kế hoạch | Điều kiện sử dụng |
| --- | --- | --- |
| Link Facebook + caption do người dùng nhập | Chạy trọn luồng với bài thật ngay trong bản đầu và bổ sung bài mà hệ thống chỉ tìm được link. | Cần caption hoặc đoạn nội dung đủ để đối chiếu. |
| Website chính thức của CLB | Nguồn tự động đầu tiên cho thông tin hoạt động của Cóc Sài Gòn. | Đọc được trang chi tiết và các trường cần thiết. Danh sách dự án cần kiểm tra cách tải dữ liệu. [Trang dự án](https://cocsaigon.club/project) |
| Meta Graph API | Nguồn đọc bài từ chính fanpage khi đã xác nhận quyền. | Kiểm tra quyền và phân trang với một fanpage thật trước khi mở rộng. [Meta Page Feed](https://developers.facebook.com/docs/graph-api/reference/page/feed/) |
| Tavily | Tìm thêm link bài Facebook để người dùng kiểm tra khi thiếu quyền đọc feed. | Mỗi kết quả là một bài phát hiện được qua tìm kiếm. Chỉ đưa vào kịch bản sau khi có nội dung gốc đủ dùng. [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search) |

### Quy tắc dữ liệu và kiểm chứng

- `ClubPost` có `clubId`, `url`, `title`, `text`, `sourceKind`, `publishedAt` nếu xác nhận được và `retrievedAt`. `eventDate`, `registrationDeadline` và `organizer` là trường tùy chọn, có căn cứ trong nội dung gốc. Dùng `providerPostId` khi nguồn trả về ID ổn định.
- Bài có ngày đăng được lọc theo tuần, từ thứ Hai đến hết Chủ nhật theo `Asia/Ho_Chi_Minh`. Bài thiếu ngày đăng có thể được chọn thủ công và hiện nhãn **Chưa xác nhận ngày đăng**. Trang dự án có ngày sự kiện được hiển thị theo ngày sự kiện với nhãn tương ứng. Trạng thái trên trang danh sách và thời điểm tải được lưu riêng khỏi các ngày này.
- Nhận diện bản trùng bằng ID của bài trong cùng nguồn hoặc permalink chuẩn hóa (xử lý biến thể `m.facebook.com`, `mbasic.facebook.com`, `web.facebook.com` và loại bỏ tham số theo dõi/chia sẻ như `fbclid`, `mibextid`, `__cft__*`, `__tn__`, `rdid`, `share_url`, `utm_*`). Giữ phiên bản mới khi có bằng chứng bài đã sửa. Hai bài nói về cùng sự kiện có thể được gộp khi biên tập. Bài lấy trực tiếp từ website/fanpage chính thức của CLB nhận `originId` xác định và `originConfirmed: true` (tránh bật cảnh báo `unknown_source_origin` hàng loạt); bài chia sẻ lại từ CLB khác hoặc chưa rõ xuất xứ đặt `originConfirmed: false`, hoặc gán cùng `originId` khi xác định chúng cùng trích từ một thông báo gốc đã xác nhận để báo cáo chỉ tính một nguồn.
- Người dùng chọn từ 1 đến 5 bài có nội dung cho một phiên (chặn danh sách rỗng hoặc >5 bài ngay khi nhận đầu vào và bảo đảm 1–5 nguồn duy nhất sau khi gộp trùng). Mỗi bài dùng tối đa hai đoạn trích liên tục, mỗi đoạn tối đa 360 ký tự để vừa giới hạn của prompt dàn ý hiện tại (`10` đoạn × `360` ký tự). Các đoạn bổ sung được chọn theo dữ kiện còn thiếu và giữ nguyên văn. Đồng thời xử lý 3 điểm nghẽn ngữ cảnh còn lại khi chạy Live: đưa `title` và `authorOrOrg` (đã sanitize) vào header của `wrapUntrustedPassages` (`src/prompts/guard.ts`) để model luôn đọc được tên CLB/đơn vị tổ chức kể cả khi đoạn trích giữ nguyên văn; nới giới hạn `slice(0, 3)` trong `buildSingleSceneWriterPrompt` (`src/prompts/writer.ts`) và `maxCount = 4` trong `buildSingleScopeVerifierPrompt` (`src/prompts/verifier.ts`, nhất là scope `meta`) để các cảnh/mô tả tổng hợp 5 tin không bị cắt đoạn nguồn hoặc báo oan `no_source_found`. Fixture và demo phải chứng minh ngày và đơn vị tổ chức xuất hiện trong phần ngữ cảnh model được đọc.
- Phiên bản tin dùng các nguồn đã chọn và lưu nội dung của chúng trước khi lập dàn ý, đồng thời vẫn nạp `brief.referenceFiles` (nếu có) qua `ingestReferenceFiles` và `deduplicateSourcesAndOrigins` để giữ nguyên Bất biến #9. Tiếp tục phiên sau khi bổ sung góc nhìn hoặc bị gián đoạn sử dụng lại cùng bộ nguồn. Mở rộng `findUncoveredNumericWarnings` (`src/evidence/warnings.ts`) để bắt thêm định dạng ngày/hạn tiếng Việt (`dd/mm`, `dd/mm/yyyy`, `ngày ... tháng ...`) khi Verifier bỏ sót. Hai cổng duyệt, quy tắc kiểm chứng và giới hạn gọi model áp dụng cho phiên này.
- Kết quả quét theo từng nguồn ghi rõ **Hoàn tất**, **Chưa đầy đủ** hoặc **Lỗi**. Chỉ hiển thị **Chưa có tin phù hợp** khi các nguồn đã chọn được đọc thành công và không có mục phù hợp với bộ lọc. Tin đã lưu vẫn xem được khi một lượt quét lỗi.

### Các ca cần rà soát

| Ca | Hành vi cần kiểm tra | Bước |
| --- | --- | --- |
| Fanpage chia sẻ bài của CLB khác | Dẫn chứng giữ đúng đơn vị tổ chức. | 1, 5 |
| Trang danh sách ghi đang diễn ra, trang chi tiết ghi đã kết thúc | Danh sách lọc theo ngày trên trang chi tiết. | 3 |
| Caption thiếu ngày đăng hoặc chỉ đọc được tiêu đề | Bài được gắn nhãn phù hợp và tiêu đề thiếu nội dung không vào phiên viết. | 1, 2, 5 |
| Lỗi giữa lượt quét hoặc giữa các trang Facebook | Hiện dữ liệu đọc được cùng trạng thái chưa đầy đủ và giữ danh sách đã lưu. | 3–5 |
| Caption thay đổi sau khi mở phiên | Danh sách có bản mới, còn phiên tiếp tục đối chiếu với bản đã chọn. | 5 |

## Các bước triển khai

### 1. Đưa tin CLB vào Harness và chạy thử qua CLI

**Giải thích** — Dùng một file JSON chứa các bài đã chọn để chạy trọn quy trình trước. Bước này chứng minh phần lên kịch bản và đối chiếu link hoạt động kể cả khi chưa truy cập được feed Facebook.

**Tệp** — Tạo `src/club-news/contracts.ts`, `src/club-news/sources.ts`, `fixtures/club-news/selected-posts.json` và `tests/club-news-workflow.test.ts`. Sửa `src/contracts/run.ts`, `src/run-store.ts`, `src/workflow.ts`, `src/workflow/steps/source-step.ts`, `src/cli/commands.ts`, `src/export/evidence-md.ts`, `src/utils/url.ts`, `src/prompts/guard.ts`, `src/prompts/writer.ts`, `src/prompts/verifier.ts` và `src/evidence/warnings.ts`.

- [x] Viết test cho `buildClubSourceBundle(posts: ClubPost[]): SourcesInputFile`. Fixture gồm một bài tuyển cộng tác viên do CLB khác tổ chức, một bài tri ân đăng sau ngày diễn ra và một biến thể URL của cùng bài (gồm biến thể `m.facebook.com`, `mibextid`, `__cft__`, `fbclid`). Kiểm tra gộp đúng bản trùng, gán đúng `originConfirmed` (bài chính thức vs bài chia sẻ từ CLB khác), giữ đúng ngày và đơn vị tổ chức trong dẫn chứng, chặn danh sách rỗng hoặc >5 bài hay bài chỉ chứa link, và kiểm tra `findUncoveredNumericWarnings` bắt được ngày/tháng tiếng Việt (`dd/mm`, `dd/mm/yyyy`, `ngày ... tháng ...`).
- [x] Chạy `node --test tests/club-news-workflow.test.ts` và xác nhận ca mới thất bại vì chưa có contract và luồng nhập.
- [x] Thêm `clubPosts?: ClubPost[]` vào `ScriptHarnessWorkflow.start`, `RunStore.createRun` và `RunSnapshotSchema`. CLI nhận `start --club-news <selected-posts.json>` cùng brief. `runSourceCollectionStep` dùng `buildClubSourceBundle` cho phiên CLB (vẫn nạp `brief.referenceFiles` qua `ingestReferenceFiles` và `deduplicateSourcesAndOrigins` để giữ Bất biến #9) và ghi sự kiện thu thập theo cơ chế có sẵn. Cập nhật `src/export/evidence-md.ts` để in `source.url` cho nguồn `public` (không lộ nguồn `internal`), đưa `title`/`authorOrOrg` đã sanitize vào header của `wrapUntrustedPassages` (`src/prompts/guard.ts`), và nới giới hạn đoạn trong `src/prompts/writer.ts` (`slice(0, 3)`) / `src/prompts/verifier.ts` (`maxCount = 4`) cho các cảnh/mô tả tổng hợp nhiều tin CLB. Với `start`, `answer` và `resume` đọc bộ nguồn CLB đã chọn, cấu hình workflow dùng `requireSearch: false`. Giữ trường mới tùy chọn để phiên cũ vẫn mở được.
- [x] Kiểm thử CLI với chế độ mock. Sau `start`, phiên dừng ở `AWAITING_OUTLINE_APPROVAL` và chưa gọi Writer. Với brief thiếu góc nhìn, sau `answer` dàn ý vẫn dùng đúng bộ nguồn đã lưu. Dùng phản hồi model cố định (`customHandler` hoặc nhánh mock cho tin CLB — lưu ý `MockModelAdapter` mặc định vẫn dùng demo khoa học cũ) theo fixture CLB trong test luồng duyệt và xuất, với các phát biểu có đoạn gốc hỗ trợ. Sau duyệt cuối, các link gốc hỗ trợ phát biểu xuất hiện trong `evidence.md` và link công khai đủ điều kiện xuất hiện trong `youtube-metadata.md`.
- [x] Chạy lại test đích và kiểm tra ca thường không có `--club-news` vẫn đi qua bộ tìm nguồn hiện tại.

### 2. Thêm bước chọn tin trên Web Studio

**Giải thích** — Người dùng xem nguồn và sửa chi tiết ngay trên màn hình trước khi AI viết. Đây là bản demo có thể dùng với 3–5 bài thật.

**Tệp** — Sửa `src/web/server.ts`, `src/web/ui.html` và `tests/web-server.test.ts`.

- [x] Viết test cho `POST /api/runs` và `POST /api/conversations/:id/start-run` (gồm chế độ `background: true`) với `{ brief, mode, clubPosts?: ClubPost[] }`. Payload sai schema (hoặc >5 bài / thiếu nội dung) trả lỗi 400 và chưa tạo phiên. Payload hợp lệ tạo phiên có đúng các link đã chọn. Kiểm tra thêm các điểm vào Web cho `start-run`, `POST /api/runs`, `POST /api/runs/:id/answer` và `POST /api/runs/:id/resume` sử dụng nguồn CLB đang lưu với `requireSearch: false` (để chế độ Live chạy được khi chưa có `SEARCH_API_KEY`). Thêm ca nhập link thiếu caption để kiểm tra thông báo ngay trước bước tạo dàn ý.
- [x] Chạy `node --test tests/web-server.test.ts` và kiểm tra các ca mới trước khi sửa API.
- [x] Bổ sung phần **Bản tin CLB** vào Web Studio. Cho nhập link, caption và dữ kiện kèm theo, đánh dấu tin cần rà soát, chọn 1–5 tin và gửi qua `POST /api/conversations/:id/start-run` với `background: true` để gắn vào sidebar, Canvas và tiến trình chạy ngầm hiện có (vẫn giữ hỗ trợ `clubPosts` trên `POST /api/runs` cho caller gọi API trực tiếp). Hiển thị link nguồn gốc bấm được (`source.url`) trong tab **Bằng chứng** của Web Studio để đối chiếu ngay trước khi duyệt cuối. Caption hiển thị dưới dạng văn bản.
- [ ] Chạy lại test Web và chạy một lần từ màn hình với bài thật đã chọn. Kiểm tra câu về ngày và đơn vị tổ chức bằng link gốc ngay trên tab Bằng chứng và trong `evidence.md`, xác nhận hai cổng duyệt và kiểm tra đủ bốn file xuất.

### 3. Tự lấy hoạt động từ website Cóc Sài Gòn

**Giải thích** — Giảm nhập tay bằng cách tải danh sách và trang chi tiết từ một nguồn chính thức. Website cung cấp dữ kiện hoạt động cho bản tin. Các bài chỉ có trên Facebook có thể đưa vào qua form nhập.

**Tệp** — Tạo `src/club-news/coc-sai-gon.ts`, `src/club-news/scan.ts`, mẫu dữ liệu trang ở `fixtures/club-news/` và `tests/club-news-scan.test.ts`. Sửa `src/cli/commands.ts`.

- [x] Kiểm tra [trang dự án Cóc Sài Gòn](https://cocsaigon.club/project) và 2–3 trang chi tiết. Tuân thủ Quy tắc A.4 (không thêm thư viện headless browser nặng vào `package.json`): ưu tiên đọc API JSON/XHR công khai hoặc dữ liệu SSR nhúng sẵn qua `fetch` gốc của Node 24; chỉ dùng trình duyệt tự động như công cụ khảo sát bên ngoài để chụp mẫu offline nếu trang thực sự không có nguồn JSON công khai.
- [x] Viết test cho `collectCocSaiGonProjects(input: ScanWindow): Promise<ClubScanResult>`. Fixture có dự án hiển thị **Đang diễn ra** nhưng trang chi tiết ghi đã kết thúc, một trang thiếu ngày và một trang chi tiết lỗi. Kiểm tra điều kiện chọn tin dựa trên ngày chi tiết, nhãn thiếu ngày và trạng thái quét chưa đầy đủ.
- [x] Chạy `node --test tests/club-news-scan.test.ts`, sau đó viết adapter. `ScanWindow` mang ngày đầu và cuối tuần tính tường minh theo `Asia/Ho_Chi_Minh` (UTC+7). `ClubScanResult` trả `posts`, `status` (`complete`, `partial` hoặc `failed`) và lỗi theo mục. Lệnh `scan-clubs` hỗ trợ cả `--from <YYYY-MM-DD> --to <YYYY-MM-DD>` lẫn `--week current` (mặc định tuần thứ Hai–Chủ nhật hiện tại theo UTC+7) cùng `--out <file>` hoặc `--out-dir <dir>`, ghi JSON bằng `writeJsonAtomic`.
- [x] Chạy test lại. Quét thử nguồn thật và đối chiếu link, ngày và nội dung với các trang chi tiết đã chọn. Đưa kết quả vào danh sách chọn tin trên Web Studio qua chức năng nhập kết quả quét.

### 4. Kiểm tra quyền đọc Facebook và mở rộng lên 2–3 CLB

**Giải thích** — Thử đọc một fanpage bằng quyền thật trước. Kết quả kiểm tra xác định nguồn nào có thể tự động đồng bộ bài mới và nguồn nào tiếp tục dùng website hoặc link + caption.

- [ ] Lập danh sách 2–3 CLB, gồm Cóc Sài Gòn và link chính thức của các CLB được chọn thêm. Xác nhận từng CLB có website hoạt động, quyền đọc fanpage hoặc người cung cấp bài.
- [ ] Giới hạn thời gian kiểm tra quyền Meta (time-box; nếu bị chặn bởi App Review/thiếu quyền page admin thì chốt sớm phương án website + link/caption để không treo Bước 5). Nếu có quyền Meta, thử đọc bài thật của một page và ít nhất hai trang kết quả khi có đủ bài; gửi token qua header `Authorization: Bearer <token>` thay vì query `?access_token=` để tránh lộ token vào URL/log. Đối chiếu ID, thời điểm đăng, nội dung và permalink. Thử trường hợp hết quyền để xác nhận thông báo lỗi. Không đưa token vào fixture, URL lưu trong log hoặc kho mã. [Meta Page Feed](https://developers.facebook.com/docs/graph-api/reference/page/feed/)
- [ ] Sau khi xác nhận quyền, thêm `src/club-news/facebook.ts` dùng chung `ClubScanResult`. Kiểm thử bằng phản hồi mẫu cho phân trang, bài trùng, lỗi quyền và lỗi ở giữa trang. Dùng tài liệu chính thức của từng CLB hoặc chức năng nhập đã có cho những nguồn chưa có quyền đọc. Nếu thêm Tavily, kiểm đúng danh tính fanpage theo permalink và đưa kết quả vào danh sách **Chờ xác nhận**.
- [ ] Chạy một bản tin có nguồn từ ít nhất hai CLB. Tất cả bài đã chọn phải xuất hiện trong ngữ cảnh dàn ý. Thêm ca có nhiều cập nhật từ một CLB và kiểm tra danh sách được nhóm theo CLB để người dùng thấy nguồn còn lại trước khi chọn.

### 5. Hẹn lịch cập nhật và nghiệm thu

**Giải thích** — Lịch chạy lệnh quét mỗi ngày để chuẩn bị danh sách. Người dùng xem tin, duyệt nội dung và xuất video script theo quy trình hiện có.

**Tệp** — Sửa `src/club-news/scan.ts`, `src/web/server.ts`, `src/web/ui.html`, `tests/club-news-scan.test.ts` và `tests/web-server.test.ts`. Bổ sung hướng dẫn cấu hình lịch trong `HUONG-DAN-SU-DUNG.md`.

- [x] Dùng cùng lệnh `scan-clubs` cho chạy tay và lịch chạy local. Trên Windows Task Scheduler, cấu hình chạy `scan-clubs --week current --out-dir runs/_club-news` một lần mỗi ngày với chính sách `IgnoreNew` (bỏ qua lượt chạy chồng). Lệnh tự tính khoảng thứ Hai đến Chủ nhật theo múi giờ `Asia/Ho_Chi_Minh` (UTC+7, độc lập với timezone máy) và lưu mỗi lượt thành một file riêng trong thư mục tuần `runs/_club-news/<YYYY-Www>/<timestamp>.json` (tránh đặt thẳng ở gốc `runs/` để không nhiễu `RunStore.listRunIds()`, đồng thời được `.gitignore` che sẵn và không phải đọc lại lịch sử nhiều tháng), rồi gộp theo ID hoặc permalink khi đọc danh sách tuần. Giữ bài cũ khi lượt mới lỗi. Kịch bản đã mở giữ bộ nguồn đã chụp vào phiên.
- [x] Thêm `GET /api/club-news?from=<YYYY-MM-DD>&to=<YYYY-MM-DD>` chỉ đọc các thư mục tuần tương ứng trong `runs/_club-news/` và trả danh sách bài cùng trạng thái theo từng CLB. Khi mở màn hình **Bản tin CLB**, Web Studio tải tuần hiện tại và cho chọn một tuần trước đó. Ngày đầu và cuối tuần được xác thực trước khi đọc kho.
- [x] Chạy liên tiếp hai lượt quét trên cùng dữ liệu và kiểm tra danh sách không tăng số bài. Sửa một caption trong fixture và kiểm tra danh sách nhận nội dung mới, còn phiên đã bắt đầu vẫn giữ đoạn nguồn cũ. Giả lập một CLB lỗi trong khi CLB khác trả dữ liệu và kiểm tra trạng thái theo từng CLB.
- [ ] Thực hiện demo từ chọn tin tới xuất file. Kiểm từng claim về ngày, hạn đăng ký và đơn vị tổ chức với nguồn gốc. Một bài chỉ có tiêu đề phải xuất hiện ở trạng thái chờ bổ sung. Bài không có ngày đăng được đánh dấu rõ khi chọn thủ công.
- [ ] Chạy `npm run typecheck`, `npm test` và `npm run doctor`. Test phải chạy được bằng mock. Kiểm tra Live riêng cho nguồn tự động và cho luồng viết bằng DeepSeek.

## Tiêu chí bàn giao

| Mốc | Kết quả cần thấy |
| --- | --- |
| Demo một CLB | Chọn được 3–5 bài thật của Cóc Sài Gòn, lên kịch bản khoảng 3 phút, giữ hai lần duyệt và xuất báo cáo có link gốc. |
| Tự động hóa website | Đọc được dữ liệu trang chi tiết, phân biệt ngày đăng và ngày sự kiện, hiển thị lỗi thu thập, chạy lại không tạo bản trùng. |
| Mở rộng 2–3 CLB | Danh sách tuần hiển thị nguồn và trạng thái theo CLB. Những fanpage đã xác nhận quyền có thể tự lấy bài qua Meta. Các nguồn còn lại dùng website hoặc link + caption. |
