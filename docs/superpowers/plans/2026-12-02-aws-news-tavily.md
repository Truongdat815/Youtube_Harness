# Kế hoạch bản tin công nghệ nhiều nguồn trong DeepSeek Harness

> Triển khai từng nhóm việc theo `superpowers:executing-plans` hoặc `superpowers:subagent-driven-development`. Đánh dấu ô sau khi đã chạy bước kiểm tra tương ứng.

**Mục tiêu** — Từ chat DeepSeek Harness (DSH), tự tìm nội dung công nghệ trong tuần, cho người dùng chọn 2–3 mục và tạo kịch bản YouTube tiếng Việt có bằng chứng. Các nhóm nội dung đầu tiên gồm bản phát hành, repo đang được chú ý và tutorial. Người dùng chọn chủ đề và nguồn qua chat hoặc cấu hình.

**Kiến trúc** — Tavily Search và Extract là bộ đọc dùng chung cho website. GitHub Releases API cung cấp ngày, phiên bản và release notes từ repo đã chọn. GitHub Trending cung cấp danh sách repo đang được chú ý. Các nguồn cùng trả về kho tin hiện có để DSH và Web Studio chọn bài, gọi workflow lập dàn ý, viết, kiểm chứng và duyệt.

**Công nghệ** — Node.js 24, TypeScript, Zod, `node:test`, Tavily Search và Extract, GitHub REST API và plugin Cordis của repo. DSH Live dùng model của phiên DSH.

**Đặc tả** — Xem phần Hành vi cần đạt bên dưới, [kế hoạch tích hợp DSH](2026-12-02-club-news-harness.md), [máy trạng thái](../../state-machine.md) và [bất biến của repo](../../ai-context/02-CODING-CONVENTIONS-AND-INVARIANTS.md).

## Hành vi cần đạt

1. Người dùng nhắn trong DSH “Làm bản tin công nghệ tuần này. Xem DeepSeek Harness có bản phát hành gì và chọn một repo GitHub đang nổi”. Agent quét các nguồn đã chọn, rồi trình bày link, loại nội dung, mốc thời gian và trạng thái đọc nội dung. Có thể đổi sang “Tìm tutorial AWS mới” hoặc thêm nguồn khác qua cấu hình. Cùng lệnh quét dùng được khi chạy theo yêu cầu hoặc nối với lịch local sau này.
2. **Danh sách ứng viên** hiển thị **Chờ bổ sung nội dung** khi chỉ có link hoặc snippet. Bài viết hoặc bản phát hành chưa rõ ngày hiển thị **Chưa xác nhận ngày đăng**. Với Trending, hiển thị kỳ xếp hạng và thời điểm hệ thống đọc danh sách.
3. Khi làm bản tin theo tuần, so ngày công bố của bài viết và bản phát hành với khoảng ngày theo `Asia/Ho_Chi_Minh`. Repo từ GitHub Trending được lọc theo thời điểm quan sát danh sách, với nhãn **Nổi bật trong kỳ**. Ngày repo xuất hiện trên Trending và ngày tạo repo là hai dữ kiện riêng. Nếu ít mục đủ điều kiện, agent báo số lượng thực tế và cho người dùng chọn làm bản ngắn hoặc đổi khoảng ngày.
4. Người dùng chọn nội dung theo mã. Workflow lưu nguồn, lập dàn ý, chờ duyệt, viết, kiểm chứng và chờ duyệt cuối. Mỗi mục trả lời câu hỏi phù hợp với loại tin. Bản phát hành giải thích thay đổi nào đáng chú ý, repo giải thích dùng để làm gì, còn tutorial giải thích người xem sẽ dựng được gì. `evidence.md` dẫn tới release notes, README hoặc bài hướng dẫn gốc.
5. Với website mới, cấu hình tên nguồn, từ khóa, domain và phạm vi URL. Với nguồn GitHub, cấu hình repo cần theo dõi hoặc kỳ Trending. Giao diện, skill, file cấu hình và công cụ mới dùng tên **Nguồn tin** và **Bản tin công nghệ**.

### Tên dùng khi bàn giao

| Phần | Tên mới | Tên cũ được hỗ trợ khi mở hoặc gọi lại |
| --- | --- | --- |
| File cấu hình | `news-sources.json` với `sources[]`, mỗi mục có `id`, `name` và `provider` | `clubs.json` với `clubs[]`, `clubId`, `clubName` |
| Lệnh CLI | `news-sources`, `scan-news`, `news-list` | `clubs`, `scan-clubs`, `club-news` |
| Tool trong chat DSH | `ysh_news_sources`, `ysh_scan_news`, `ysh_news` | `ysh_clubs`, `ysh_scan_clubs`, `ysh_club_news` |
| Tạo bản tin | `ysh_start` nhận `newsSelection` hoặc `newsItems`. CLI nhận `--news-selection` hoặc `--news-items`. | `clubNewsSelection` / `clubPosts` và `--club-news-selection` / `--club-news` |
| Web Studio | **Nguồn tin**, **Quét tin**, **Bản tin công nghệ** | Các phiên Web Studio đã lưu |

Loader dùng `news-sources.json` khi có. Nếu mới chỉ có `clubs.json`, loader đọc và chuẩn hóa sang cùng mô hình nguồn. Lần lưu cấu hình mới ghi `news-sources.json` cùng các nguồn đã nạp. Nạp các mục demo sau khi đã đọc nguồn cũ để danh sách của người dùng có mặt trong cấu hình mới. Các bí danh tool và CLI dùng chung một bộ xử lý để kết quả nhất quán. Dùng lại đường dẫn nội bộ `runs/_club-news/` và schema snapshot hiện có cho đợt này để mã bài, `runId` và các phiên đang chạy tiếp tục dùng được.

## Nguồn demo

| Nguồn cấu hình | Cách lấy | Dữ liệu dùng cho kịch bản |
| --- | --- | --- |
| DeepSeek Harness Releases | `github_releases` với `repository: "deepseek-ai/deepseek-harness"` | Tag, thời điểm phát hành, loại bản ổn định hoặc prerelease, release notes và link. Đổi `repository` để theo dõi release của dự án khác. [DeepSeek Harness Releases](https://github.com/deepseek-ai/deepseek-harness/releases), [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#list-releases) |
| Repo nổi bật trên GitHub | `github_trending` với kỳ `weekly` trong bản đầu | Link repo trong danh sách đã đọc, thời điểm thu thập, mô tả và README. Link danh sách cho phép đối chiếu ngữ cảnh Trending. [GitHub Trending tuần](https://github.com/trending?since=weekly), [GitHub README API](https://docs.github.com/en/rest/repos/contents#get-a-repository-readme) |
| Tutorial AWS hoặc blog công nghệ khác | `tavily` với `queries`, `includeDomains` và phạm vi URL | Tiêu đề, tác giả nếu có, ngày và đoạn gốc từ trang bài. Ví dụ gồm DEV AWS Community Builders, AWS Builder Center và AWS DevOps Blog. [AWS Community Builders](https://dev.to/aws-builders), [AWS Builder Center](https://builder.aws.com/), [AWS DevOps Blog](https://aws.amazon.com/blogs/devops/) |

Preset demo kết hợp ba nhóm trên nếu có đủ tin trong kỳ. Chạy thử một lần chỉ với nguồn release và repo, rồi bật nguồn tutorial để kiểm tra đổi cấu hình. Với nguồn DEV cần độ bao phủ theo ngày cao hơn, có thể bổ sung Forem API ở mốc sau. [Forem API](https://developers.forem.com/api/v1)

## Ràng buộc và các ca cần rà soát

- Mỗi nguồn Tavily trong demo dùng tối đa hai truy vấn và lấy tối đa năm URL để Extract sau khi gộp trùng. Dùng cùng `SEARCH_API_KEY` cho Search và Extract. Các nguồn GitHub công khai chạy với cấu hình riêng, kể cả khi `SEARCH_API_KEY` vắng mặt. Các test dùng `fetch` giả lập và fixture offline.
- Kết quả Search chỉ có đoạn trích được đánh dấu `snippet_only`. Bài có nội dung thực từ URL bài gốc được đánh dấu `article_text`. Bài lỗi trích xuất hoặc chỉ có trang đăng nhập/menu nhận `unavailable`. `needsReview` tiếp tục biểu thị dữ kiện cần đối chiếu. Một snippet dài hơn 10 ký tự vẫn phải bị chặn ở bước chọn bài.
- Hồ sơ tin cũ được đọc qua schema tương thích. Bài Tavily cũ chưa có `contentStatus` được xem là `snippet_only` khi chọn cho một phiên mới. Phiên đã lưu giữ bản chụp nguồn và trạng thái của chính phiên đó. Bài chính thức hoặc caption do người dùng cung cấp tiếp tục dùng quy tắc nhập hiện tại.
- Gắn loại `article`, `release` hoặc `repository` cho mục mới. Dùng `publishedAt` cho bài và bản phát hành, `observedAt` cho repo được thấy trong danh sách Trending. Tag prerelease hiển thị rõ là bản thử. Các số liệu hoặc nhận xét về độ nổi bật phải có bằng chứng từ danh sách đã đọc. Nếu dùng Tavily tìm repo khi Trang Trending lỗi, trình bày kết quả là **Repo đáng xem**.
- Các ca chính cần pin bằng test gồm hai truy vấn trả cùng URL, HTTP 200 có một URL nằm trong `failed_results`, thân bài chỉ là trang đăng nhập, bài không rõ ngày, bài ngoài khoảng tuần và người dùng chọn lại mã bài đã đổi nội dung. Hai giao diện cần hiển thị khả năng chọn bài nhất quán với kiểm tra ở backend.

## Các bước triển khai

### 1. Cấu hình nhiều nguồn và lọc khi tìm link

**Tệp** — `news-sources.json` được tạo khi lưu cấu hình. Sửa `src/club-news/contracts.ts`, `src/club-news/registry.ts`, `src/club-news/scan.ts`, `src/club-news/tavily-club.ts` và `tests/club-news-scan.test.ts`.

- [ ] Thêm test đọc cấu hình cũ, lưu sang file mới và quét lại theo đúng ID nguồn. Kiểm tra loader ưu tiên file mới khi cả hai tồn tại. Thêm ca loại URL ngoài domain hoặc phạm vi đường dẫn. Dùng `aws.amazon.com/blogs/compute/...` để kiểm tra lọc đúng danh mục `devops` trên cùng domain.
- [ ] Thêm `provider` với các giá trị `tavily`, `github_releases`, `github_trending`. Cấu hình cũ mặc định là `tavily`. Giữ `queries` bắt buộc với nguồn Tavily và thêm `includePathPrefixes` tùy chọn. Giới hạn `repository` ở dạng `owner/repo` với nguồn release. Nạp các nguồn cũ trước khi thêm DeepSeek Harness Releases, GitHub Trending theo tuần và một nguồn tutorial vào cấu hình demo. Đặt việc kiểm tra API key bên trong nhánh Tavily để quét riêng GitHub được ngay.
- [ ] Tại `collectClubNewsViaTavily()`, dùng domain và khoảng ngày của `ScanWindow` cho Search, yêu cầu trường ngày đăng, rồi lọc lại theo múi giờ Việt Nam ở backend. Chuẩn hóa URL và bỏ link lặp trước bước đọc thân bài. Dùng ngày đăng thật để xử lý tuần hiện tại, tuần trước và chế độ lấy tin mới nhất. [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search)
- [ ] Chạy `node --test tests/club-news-scan.test.ts`. Kiểm tra cấu hình một website mới bằng fixture dùng cùng adapter.

### 2. Dùng Tavily Extract và kiểm tra nội dung đủ để viết

**Tệp** — Tạo `src/club-news/tavily-extract.ts`. Sửa `src/club-news/tavily-club.ts`, `src/club-news/contracts.ts`, `src/club-news/scan.ts`, `src/club-news/sources.ts`, phần xác thực đầu vào của `src/workflow.ts`, `tests/club-news-scan.test.ts` và `tests/club-news-workflow.test.ts`.

- [ ] Viết test có hai URL trong một lượt Extract. Một URL trả thân bài tutorial, URL còn lại trả `failed_results` hoặc văn bản trang đăng nhập. Assert bài đầu có `article_text`, bài sau vẫn xuất hiện với link và trạng thái `unavailable`, cùng lý do lỗi tương ứng. Assert lỗi một URL vẫn giữ bài tốt. Thêm ca timeout, nội dung rỗng và trường hợp phản hồi chứa URL ngoài nguồn cấu hình.
- [ ] Tạo `extractTavilyArticles(urls, options)` nhận `fetchImpl`, key và timeout. Gửi tập URL đã lọc đến Tavily Extract, đọc cả `results` lẫn `failed_results`, đối chiếu theo URL. Đưa thân bài hợp lệ vào `text` và lưu đoạn tìm kiếm làm thông tin xem trước khi cần. Giới hạn theo `maxResults` của nguồn. Bảo toàn trạng thái quét chưa đầy đủ khi một số link lỗi. Lưu `author` khi nguồn cung cấp và chuyển sang `Source.authorOrOrg` để dẫn đúng tác giả. [Tavily Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)
- [ ] Thêm `contentStatus` tùy chọn vào schema lưu tin. Dùng chung kiểm tra đủ điều kiện ở danh sách chọn, `resolveClubNewsSelection` và lệnh tạo phiên mới từ dữ liệu gửi thẳng vào workflow. Ràng buộc mới áp dụng khi chọn tin để tạo phiên. Các thao tác xem và tiếp tục phiên cũ dùng bản chụp đã lưu. Trường hợp người dùng bổ sung caption hoặc đoạn bài gốc qua nhập tay phải đi qua đường nhập nguồn thủ công hiện có.
- [ ] Chạy `node --test tests/club-news-scan.test.ts tests/club-news-workflow.test.ts`. Kiểm tra bài trùng chỉ gọi Extract một lần trong một lượt chọn của nguồn, snippet dài vẫn bị từ chối và bài có nội dung thật vào được `Source`/`Passage` kèm link.

### 3. Đọc GitHub Releases và GitHub Trending

**Tệp** — Tạo `src/club-news/github-releases.ts` và `src/club-news/github-trending.ts`. Sửa `src/club-news/scan.ts`, `src/club-news/contracts.ts` và `tests/club-news-scan.test.ts`.

- [ ] Viết test danh sách release có một bản ổn định, một prerelease và một bản ngoài kỳ. Đọc API `/repos/{owner}/{repo}/releases`, ánh xạ `id`, `tag_name`, `published_at`, `html_url`, `body` và `prerelease`. Bỏ draft, giữ nhãn prerelease, lưu release notes và dùng link release làm nguồn. Kiểm tra chạy được khi thiếu `SEARCH_API_KEY`. [GitHub Releases API](https://docs.github.com/en/rest/releases/releases#list-releases)
- [ ] Viết test fixture từ trang Trending công khai kỳ `weekly`. Lấy tên `owner/repo` cùng thời điểm đọc danh sách, gộp theo repo, rồi đọc README của các mục đã chọn để kiểm tra repo làm gì. Giới hạn theo `maxResults` của nguồn. Giữ đường dẫn danh sách Trending cùng nguồn README. Dùng README cho phát biểu về chức năng; muốn nêu vị trí hoặc số sao từ Trending thì lưu và trích đúng dữ liệu thấy tại thời điểm đọc. Khi không đọc được danh sách hoặc README, ghi trạng thái thiếu dữ kiện. [GitHub Trending](https://github.com/trending?since=weekly), [GitHub README API](https://docs.github.com/en/rest/repos/contents#get-a-repository-readme)
- [ ] Nối hai adapter với `scanClubs` và `scanLatestClubs`. Dùng cùng `ClubScanResult` và cơ chế lưu kho. Kiểm tra bộ lọc dùng đúng loại mốc thời gian. Một repo tạo từ năm trước vẫn có thể xuất hiện ở danh sách nổi bật tuần này và hiển thị đúng ý nghĩa đó.

### 4. Nối vào chat DSH và Web Studio

**Tệp** — `dsh-plugin/index.js`, `dsh-plugin/cordis.patch.yml`, `dsh-plugin/skills/youtube-script-harness/SKILL.md`, `dsh-plugin/tests/plugin.apply.test.mjs`, `src/cli/commands.ts`, `src/web/server.ts`, `src/web/ui.html`, `tests/web-server.test.ts`.

- [ ] Dùng tên mới trong bảng bàn giao cho tool, CLI, skill và giao diện. Cho chọn `provider` và các trường tương ứng như `repository` cho release, hoặc `queries`, `includeDomains`, `includePathPrefixes` cho Tavily. GitHub Trending dùng kỳ `weekly` trong bản đầu. Các tên cũ chuyển vào cùng bộ xử lý và được ghi chú là bí danh. Skill điều phối bản tin mới bằng các tên mới.
- [ ] Cập nhật skill và preset cho yêu cầu về release, repo nổi bật và tutorial. Agent trình bày loại tin, mốc thời gian, link gốc và trạng thái chọn. Khi yêu cầu theo tuần, giữ kết quả theo khoảng ngày đã chọn và chỉ chuyển sang **Mới nhất** khi người dùng đồng ý đổi. `ysh_start` chỉ nhận mã bài hợp lệ cho phiên mới. API web trả cùng trạng thái `selectable` để nút chọn bài phản ánh quy tắc ở backend và giải thích lý do khi một mục bị khóa.
- [ ] Viết test cho tool DSH và Web Studio trên cùng dữ liệu fixture. Kiểm tra tên mới và bí danh cũ thấy cùng nguồn và mã bài. Kiểm tra mã bài `article_text` mở phiên được, bài `snippet_only` bị từ chối cả khi gửi mã và khi gọi API trực tiếp, và nguồn Tavily lỗi một phần vẫn hiển thị cùng các bài đọc được. Kiểm tra quy tắc duyệt và nút xuất vẫn đi qua workflow hiện tại.
- [ ] Chạy `npm.cmd --prefix dsh-plugin test` và `node --test tests/web-server.test.ts`. Kiểm tra đã nạp bundle trong DSH và Trajectory có lần gọi tool tương ứng.

### 5. Nghiệm thu bằng một bản tin thật

- [ ] Xác nhận model của phiên DSH đang hoạt động. Quét DeepSeek Harness Releases và GitHub Trending. Đối chiếu tag, release notes, link repo và kỳ Trending với nguồn gốc. Bật một nguồn Tavily với `SEARCH_API_KEY` đã cấu hình, thử một nguồn khác qua cấu hình, rồi kiểm tra kết quả gộp từ nhiều nguồn.
- [ ] Trong chat DSH, chọn 2–3 mục đủ nội dung hoặc số lượng thực tế trong kỳ. Chạy Live bằng model DSH với `MODEL_API_KEY` của YouTubeHarness để trống. Kiểm tra lời thoại phân biệt bản thử, repo nổi bật và bài hướng dẫn. Duyệt hai lần rồi xuất `script.md`, `evidence.md`, `youtube-metadata.md` và `run-report.json`.
- [ ] Chạy `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run doctor` và test plugin. Ghi phiên bản DSH, nguồn nào đọc được thân bài, nguồn nào cần bổ sung, và ca nào được xác nhận bằng mock hoặc Live. Render MP4 và đăng tải thuộc mốc sau khi luồng nguồn và kịch bản được xác nhận.

## Nội dung bàn giao

Antigravity thực hiện các bước trên tại repo `Youtube_Harness`, nhánh `feat/club-news-harness`, bắt đầu bằng `AGENTS.md`. Bàn giao danh sách tệp sửa, log test, câu nhắn demo DSH và một file `evidence.md` dẫn đúng về release, repo hoặc bài gốc. Nếu không đọc được nội dung của một nguồn, báo kết quả nguồn đó cùng các mục vẫn dùng được để làm bản tin.
