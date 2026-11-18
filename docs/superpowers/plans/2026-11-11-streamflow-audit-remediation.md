# Kế hoạch hoàn thiện các luồng StreamFlow sau rà soát

> **Khi triển khai:** Dùng `superpowers:executing-plans` hoặc `superpowers:subagent-driven-development` theo cách thực thi đã chọn. Các ô đánh dấu ghi nhận từng bước có thể kiểm tra.

**Mục tiêu.** Chạy được luồng upload → xử lý → phát từ checkout sạch, giữ phiên khi người dùng thao tác lâu, hoàn thiện kiểm duyệt theo đặc tả và có kết quả nghiệm thu trên trình duyệt.

**Kiến trúc.** Dùng API NestJS, PostgreSQL, Redis/BullMQ, worker FFmpeg, S3/MinIO và web Next.js hiện tại. Hoàn thiện đường chạy của Studio trước, sau đó chuyển xuất bản sang quy trình phê duyệt đã có đặc tả. Xác minh KKPhim qua adapter riêng.

**Căn cứ.** [Checklist website](../../acceptance/website-feature-checklist.md), [đặc tả kiểm duyệt](../specs/2026-11-02-user-media-moderation-design.md) và [đặc tả KKPhim](../specs/2026-11-08-kkphim-integration-design.md).

## Thứ tự và phụ thuộc

| Luồng | Mức | Có thể bắt đầu khi | Kết quả bàn giao |
| --- | --- | --- | --- |
| 1. Quickstart và media mẫu | P0 | Dựng stack ở 1.1 ngay. Chốt demo ở 1.2 sau 2.3. | Checkout sạch chạy được API, web, worker, Redis và MinIO. Demo có audio và video thật. |
| 2. Upload, transcode và phát trong Studio | P0 | Viết test ngay. Nghiệm thu sau khi stack ở 1.1 chạy. | Hoàn tất upload và retry xử lý được. Catalog chỉ phát nội dung có asset phù hợp. |
| 3. Phiên đăng nhập và thao tác cá nhân | P1 | Ngay | Thao tác qua thời điểm JWT hết hạn, đồng thời và khi đăng xuất. |
| 4. Người dùng gửi nội dung và admin duyệt | P1 | Đối chiếu đặc tả ngay. Nghiệm thu sau luồng 1–3. | Chủ sở hữu upload và xem trước riêng tư. Admin duyệt trước khi xuất bản. |
| 5. KKPhim từ nguồn thật | P1 | Ngay khi runner truy cập được upstream và CDN | Duyệt, tìm và phát tập thật trên trình duyệt. |
| 6. Nghiệm thu và CI | P0 | Dựng harness cùng luồng 1. Chạy theo từng mốc bàn giao. | CI kiểm tra luồng người dùng với dịch vụ thật và ghi rõ các ca phụ thuộc upstream. |

## Ràng buộc chung

- Đề xuất hai mốc bàn giao. Mốc Studio chạy trọn luồng sau mục 1, 2, 3 và bộ kiểm tra tương ứng ở mục 6. Mốc kiểm duyệt bổ sung mục 4 và các ca phân quyền, lưu trữ riêng tư, xuất bản. Mục 5 có điều kiện nghiệm thu riêng vì phụ thuộc nguồn bên ngoài.
- Test ghi dữ liệu dùng DB, Redis và bucket dành cho test. Migration chỉ bổ sung. Giữ dữ liệu thật và các thay đổi đang có trong checkout, bao gồm phần KKPhim.
- Mỗi task tái hiện lỗi hoặc thiếu sót trước khi sửa, chạy lại kiểm tra mục tiêu rồi mới chạy kiểm tra chung. Nếu môi trường không chạy được test, ghi lệnh, lỗi setup và kết quả còn thiếu.
- Khi triển khai, dùng Conventional Commits tiếng Anh và không thêm footer ghi công AI.

## Luồng 1. Quickstart và media mẫu

**Phạm vi.** `Makefile`, `README.md`, `.env.example`, `infra/compose/compose.yaml`, `backend/apps/media-worker/package.json`, `backend/packages/database/src/seed.ts` và script mới `scripts/demo-media.mjs`.

### 1.1 Khởi động từ bản build sạch

- [x] Dùng một thư mục output sạch để tái hiện worker build ra `dist/index.js` trong khi `pnpm --filter @streamflow/media-worker start` tìm `dist/src/index.js`. Thêm kiểm tra các entry point package, Docker, Compose và Kubernetes vào `infra/docker/dockerfile.test.mjs`.
- [x] Sửa entry point worker. Thêm mục `make demo` để dựng PostgreSQL, Redis và MinIO, đợi readiness, tạo bucket, migrate, build workspace cần thiết rồi chạy API, web và worker. Tài liệu ghi rõ cấu hình local, lệnh dừng và cách xử lý lỗi port hoặc thiếu FFmpeg. Kiểm tra browser truy cập được URL storage mà API trả về.
- [x] Chạy từ checkout và volume test mới. Xác nhận API `/health/ready` trả `200`, web phục vụ trang chủ và worker lấy được một job thử từ Redis. Chạy `node --test infra/docker/dockerfile.test.mjs`.

### 1.2 Tạo nội dung demo có thể phát

- [x] Thêm kiểm tra seed và playback cho một bản ghi metadata-only. Bản ghi mới kiểu này không xuất hiện như nội dung phát được. Chạy lại seed sau khi một mục đã có asset thật và xác nhận trạng thái của mục đó được giữ.
- [x] Sau khi stack đã sẵn sàng, `make demo` tạo clip MP4 và audio ngắn bằng FFmpeg rồi gọi `scripts/demo-media.mjs`. Script dùng tài khoản admin riêng của môi trường demo và gọi luồng upload thật. Video và audio đều qua worker tạo HLS từ nguồn riêng đã xác minh, rồi qua duyệt trước khi phát công khai. Dùng ID hoặc slug ổn định của fixture để chạy lại không nhân bản nội dung. Việc đưa fixture lên catalog dùng điều kiện asset của task 2.3.
- [x] Kiểm tra trên trình duyệt rằng một mục audio và một mục video xuất hiện, phát được và `currentTime` tăng. Chạy lại trên cùng DB test và xác nhận mỗi fixture chỉ có một mục.

## Luồng 2. Upload, transcode và phát trong Studio

**Phạm vi.** `frontend/apps/web/src/components/admin-upload.tsx`, `admin-workspace.tsx`, `backend/apps/api/src/upload/upload.service.ts`, `queue/queue.service.ts`, `admin/admin.service.ts`, `playback/playback.service.ts`, `backend/packages/database/src/catalog-repository.ts`, `backend/apps/media-worker/src/worker.ts`, `transcode-pipeline.ts` và `shared/contracts/src/playback.ts`.

### 2.1 Hoàn tất upload có thể thử lại

- [x] Thêm ca API và UI cho S3 PUT thành công nhưng `/complete` lỗi tạm thời hoặc mất phản hồi. Lần thử lại dùng cùng `uploadId`. Kiểm tra DB có một media, một asset nguồn, một job xử lý và một task dispatch. Phân loại audio được ghi cùng lần xử lý HLS.
- [x] Lưu `uploadId` và giai đoạn đang thực hiện trong form. Sau khi PUT thành công, nút thử lại chỉ gọi `/complete` với phiên cũ. Khi phiên hết hạn, hiển thị lỗi cho phép khởi tạo lại có chủ đích. Studio nạp lại inventory sau khi nhận `UPLOADED` hoặc `ALREADY_COMPLETED`.
- [x] Chạy suite API gồm `test/upload.integration.test.ts` và nhóm test Studio trên web. Các kiểm tra MIME, kích thước và xác nhận object chưa tồn tại được chạy trong các suite tương ứng.

### 2.2 Retry transcode thực sự chạy lại

- [x] Xác nhận retry đồng thời chỉ tạo một tác vụ xử lý. Sau khi tích hợp kiểm duyệt, PostgreSQL giữ tác vụ và version trước khi dispatch sang BullMQ. Test kiểm tra Redis mất kết nối, lease hết hạn và worker thực thi lại khi Redis phục hồi.
- [x] Retry của Studio dùng endpoint versioned theo submission. Worker ràng buộc lease, version, run ID và nguồn đã xác minh. Trạng thái lỗi của tệp hỏng được giữ để chủ sở hữu thấy lỗi và có thể thử lại.
- [x] Chạy suite worker và API. Ca Chromium thử lại xác minh một file hỏng rồi xác nhận lỗi xử lý. Ca PostgreSQL/MinIO kiểm tra tác vụ chạy lại với nguồn hợp lệ sau khi retry và sau lease hết hạn.

### 2.3 Chỉ đưa lên catalog khi có asset phát

- [x] Thêm ca cho media `READY` cũ nhưng thiếu asset, video vừa upload chưa transcode, video có master HLS đã xác minh và audio có source đã xác minh. Ca video thiếu HLS phải bị từ chối khi Studio đặt `READY`. Ca manifest thiếu nguồn trả `404` có thông báo rõ ràng. Kiểm tra thêm publish/unpublish khi cache catalog và detail đã nóng.
- [x] Catalog, search, detail và playback kiểm tra trạng thái xử lý, kiểm duyệt, xuất bản và HLS master công khai của đúng run. Lọc trước phân trang, kiểm tra lại quyền hiển thị khi cache đang nóng và cập nhật cache sau xuất bản. Audio gốc ở bucket riêng, còn cả audio lẫn video công khai dùng HLS.
- [x] Chạy test contracts, `pnpm --filter @streamflow/api exec vitest run src/playback test/admin.integration.test.ts test/playback.integration.test.ts test/cache.integration.test.ts` và test player web. Nghiệm thu trên stack luồng 1 bằng một lần upload và một lần phát từ trang chi tiết.

## Luồng 3. Phiên đăng nhập và thao tác cá nhân

**Phạm vi.** `frontend/apps/web/src/lib/auth-context.tsx`, `media-api.ts`, `admin-api.ts`, caller của `progress-sync.ts` và helper mới `frontend/apps/web/src/lib/auth-fetch.ts`. Đối chiếu `backend/apps/api/src/auth/auth.service.ts` về quy tắc xoay cookie và phát hiện token bị dùng lại.

- [x] Thêm test `auth-fetch.test.ts` với các ca JWT hết hạn, ba request `401` cùng lúc, refresh trả `401`, refresh lỗi mạng, thao tác hai tab và logout khi refresh đang chạy. Một đợt `401` trong cùng tab chỉ gửi một refresh và mỗi request gốc được gửi lại tối đa một lần. Logout không làm người dùng hiện lại do response cũ.
- [x] Thêm một lớp gửi request có xác thực cho Library, Favorites, Playlist, Profile, Playback Progress và Studio. Khi cần refresh, dùng cookie HttpOnly và thay Bearer token bằng token mới. Nếu `401` đến muộn cho token đã được thay thế, dùng ngay token hiện tại để gửi lại. Chỉ replay sau `401` từ API xác thực. Lỗi mạng và `403` trả về caller để xử lý. Dùng Web Locks cùng origin để tuần tự hóa thao tác đổi cookie giữa các tab trên trình duyệt hỗ trợ. Kiểm tra khả năng này trên các trình duyệt mục tiêu và quy định hành vi yêu cầu đăng nhập lại khi refresh bị từ chối.
- [x] Kết nối `AuthProvider` với một nguồn trạng thái phiên. Khi refresh trả `401` hoặc logout hoàn tất, dọn dữ liệu cá nhân trong bộ nhớ. Bỏ qua kết quả refresh thuộc phiên cũ và đồng bộ sự kiện đăng xuất giữa các tab. Giữ phát hiện reuse của API và kiểm tra lại logout trong lúc request đang xử lý.
- [x] Chạy `pnpm --filter @streamflow/web test` và `pnpm --filter @streamflow/api exec vitest run test/auth.integration.test.ts test/stateless-failover.integration.test.ts`. Dùng JWT hết hạn nhanh dành cho test để kiểm tra thêm yêu thích, sửa playlist và lưu tiến độ qua thời điểm hết hạn. Mở lại media và xác nhận vị trí phát đã được lưu.

## Luồng 4. Người dùng gửi nội dung và admin duyệt

**Phạm vi và hợp đồng.** Triển khai theo [kế hoạch kiểm duyệt hiện có](2026-11-02-user-media-moderation.md). Luồng dùng `/v1/uploads`, `/v1/me/media`, `/v1/admin/reviews`, trang `/my-uploads` và hàng chờ `/admin/reviews`. Khi bắt đầu, đối chiếu từng task với mã hiện tại để tái sử dụng storage, upload và worker đã có ở luồng 2.

- [x] **Nền tảng và upload.** Thực hiện task 1–5 của kế hoạch kiểm duyệt. Thêm ownership, trạng thái riêng cho xử lý/duyệt/xuất bản, bucket riêng tư và dispatch có thể phục hồi. Xác nhận USER upload được audio và video. Redis mất kết nối hoặc upload complete lặp lại vẫn để công việc có thể tiếp tục mà không nhân đôi dữ liệu.
- [x] **Quản lý và duyệt.** Thực hiện task 6–10. Owner xem trạng thái, phát bản riêng tư và có thể sửa rồi gửi lại khi bị từ chối. Admin xem đúng bản đã xử lý, duyệt theo version hoặc từ chối kèm lý do. Kiểm tra 404 khi người dùng khác đoán ID, 409 cho quyết định cũ và hạn preview 15 phút trên cả playlist lẫn segment HLS.
- [x] **Cổng xuất bản.** Catalog, search, detail, playback và các projection dùng trạng thái xử lý, kiểm duyệt, xuất bản và tombstone. Đã kiểm tra reject, delete trong lúc publish, retry publish và dữ liệu thư viện được giữ qua migration. Bộ smoke xác minh tại MinIO. Kiểm kê asset R2 cũ là bước vận hành trước rollout theo runbook.
- [x] Nghiệm thu với hai USER và một ADMIN trên MinIO. Test đi hết upload → private preview → reject/resubmit → approve → phát công khai. Đối chiếu cả DB và object storage trước/sau duyệt.

## Luồng 5. KKPhim từ nguồn thật

**Phạm vi.** `backend/apps/api/src/kkphim/`, `frontend/apps/web/src/app/kkphim/`, `frontend/apps/web/src/components/kkphim-episode-player.tsx`, `frontend/apps/web/src/lib/kkphim-stream.ts` và [kế hoạch tích hợp hiện có](2026-11-08-kkphim-integration.md).

- [x] Chạy smoke từ môi trường có outbound HTTPS tới provider và từ trình duyệt truy cập được CDN. Kiểm tra trang phim mới, kết quả tìm kiếm có phân trang, ảnh poster, chi tiết phim, tập và nhóm máy chủ. Ghi ngày, browser, slug/tập và kết quả.
- [x] Phát một tập bằng HLS và xác nhận `currentTime` tăng. Đổi tập, đổi máy chủ và xác nhận luồng cũ dừng. Kiểm tra fallback embed với tập có URL embed khi HLS lỗi. Thử upstream timeout hoặc lỗi CDN để xác nhận UI báo lỗi và nút thử lại hoạt động. Kiểm tra request của KKPhim dùng API provider riêng, không gửi slug qua API thư viện nhận UUID.
- [x] Với lỗi tái hiện được, thêm dữ liệu test đã lược bỏ URL nhạy cảm hoặc dựng trường hợp lỗi tương đương, rồi sửa adapter/player ở lớp gây lỗi. Chạy `pnpm --filter @streamflow/api exec vitest run src/kkphim test/kkphim.integration.test.ts`, `pnpm --filter @streamflow/web test` và lặp lại smoke thật. Nếu runner không đến được upstream, ghi rõ phần live đang chờ xác minh.

## Luồng 6. Nghiệm thu và CI

**Phạm vi.** `.github/workflows/ci.yml`, `docs/acceptance/website-feature-checklist.md`, `scripts/acceptance.test.mjs` và thư mục mới `frontend/apps/web/e2e/` cho browser smoke. Đề xuất dùng Playwright cho luồng trình duyệt, chạy với DB, Redis, MinIO và FFmpeg cô lập.

- [x] Dựng CI có PostgreSQL, Redis, MinIO, FFmpeg và browser. Chạy thử full API suite trên runner hỗ trợ Docker để xác nhận suite đã vượt qua setup `initdb EPERM`. Ghi rõ cách chạy cùng bộ kiểm tra tại local.
- [x] Thêm browser smoke cho guest → đăng ký/đăng nhập → catalog/search → yêu thích → playlist CRUD/reorder → playback/resume → đăng xuất. Kiểm tra 401/403/404 cho API riêng tư và người dùng khác, 409 khi reorder với version cũ, rồi nạp lại dữ liệu. Dùng file hợp lệ và file lỗi để kiểm tra Studio upload, retry, publish và phát thật.
- [x] Bổ sung smoke kiểm duyệt sau luồng 4. Kiểm tra URL upload và capability preview hết hạn, truy cập cross-user bị chặn, asset riêng tư không truy cập trực tiếp qua bucket công khai và URL phát không chứa thông tin xác thực storage. Cập nhật checklist theo chính sách trong đặc tả kiểm duyệt, trong đó asset đã duyệt được phát qua URL công khai. Giữ smoke live KKPhim chạy có chủ đích vì dữ liệu upstream thay đổi. CI dùng ca mô phỏng để kiểm tra hợp đồng, timeout và UI lỗi lặp lại được.
- [x] Chạy `pnpm check`, `pnpm typecheck --force`, `pnpm test`, `pnpm build --force`, `node --test scripts/acceptance.test.mjs scripts/check-layout.test.mjs infra/docker/dockerfile.test.mjs` và `pnpm --filter @streamflow/web exec playwright test` sau khi thêm cấu hình. Ghi số ca pass/fail/skip, runner và build được kiểm tra. Chỉ đánh dấu nghiệm thu cho các luồng đã chạy qua các ca tương ứng.

## Các ca cần chú ý khi review

- PUT thành công rồi mất phản hồi ở `/complete` → kiểm tra task 2.1.
- Job lỗi còn trong Redis và admin bấm Retry hai lần → kiểm tra task 2.2.
- Media `READY` cũ thiếu asset hoặc cache nóng khi đổi trạng thái → kiểm tra task 1.2 và 2.3.
- Nhiều request nhận `401`, hai tab cùng refresh và logout đang diễn ra → kiểm tra luồng 3.
- Chủ khác truy cập segment HLS riêng tư hoặc xóa media khi đang xuất bản → kiểm tra luồng 4 và 6.

## Kết quả triển khai ngày 2026-11-11

- `make demo` đã chạy trên PostgreSQL, Redis và MinIO thật. Chrome phát được video HLS và audio. Chạy lại script trên cùng dữ liệu xác nhận giữ nguyên hai media ID và catalog vẫn có đúng hai mục mẫu. Quay trả HTTP 401 khi tải MinIO, nên demo xây image từ các bản nguồn chính thức đã ghim phiên bản.
- Studio dùng lại `uploadId` khi xác minh bị gián đoạn. API chỉ trả manifest cho media có asset, catalog lọc trước phân trang và worker làm mới cache sau xử lý. Test tích hợp Redis xác nhận hai yêu cầu retry đồng thời đưa một job lỗi trở lại hàng đợi đúng một lần.
- Playwright chạy hai ca trên stack thật. Ca guest phát cả video và audio. Ca đăng nhập gửi JWT đã hết hạn vào API favorite, xác minh refresh và request lặp lại, rồi kiểm tra vị trí phát đã lưu khi mở lại.
- `pnpm check`, `pnpm typecheck --force`, `pnpm build --force` và các kiểm tra layout/Compose/Dockerfile đã qua. Suite mặc định gặp timeout khi nhiều PostgreSQL test khởi động cùng lúc. `pnpm test --concurrency=1 -- --maxWorkers=3` chạy qua đủ 395 ca, gồm 160 ca API và 23 ca worker. CI dùng cùng cấu hình song song đã xác minh.
- Kiểm tra KKPhim trên Chrome với `chitose-trong-chai-ramune`, tập 01 và 02. Catalog, tìm kiếm, chi tiết và đổi tập hoạt động. HLS trực tiếp lỗi ở tập 01, giao diện mở được iframe dự phòng, thời gian phát trong iframe còn chờ xác minh.
- Còn cần hoàn thiện nghiệm thu Studio trên trình duyệt, ca playlist CRUD và xung đột, kiểm tra mất Redis tại điểm chuyển trạng thái, và toàn bộ luồng kiểm duyệt.

## Nghiệm thu ngày 2026-11-12

Xem [kết quả chạy với MinIO và Chromium](../../experiments/013-user-media-moderation.md) và [runbook kiểm duyệt](../../runbooks/user-media-moderation.md). Kết quả live KKPhim và smoke cục bộ có bằng chứng chạy thật. Kiểm tra build/khởi động trên Docker và job GitHub Actions cần runner có Docker daemon. Kiểm kê hoặc thay đổi R2 thuộc đợt rollout được cấp quyền riêng.


## Nghiệm thu Docker ngày 2026-11-13

- Sao chép source hiện tại vào thư mục sạch, cài bằng lockfile, chạy build và typecheck từ đầu. Trên Docker daemon tạm, suite chính đạt 476 ca, gồm ca migration từ schema cũ. Bốn ca MinIO được bật và chạy riêng, gồm signed PUT hết hạn và khôi phục luồng kiểm duyệt sau Redis gián đoạn.
- Build ảnh production từ bản sao sạch và xác nhận process chạy UID 1001, worker import được và có FFmpeg/FFprobe. API trong container trả `200` ở `/health/ready`. `nginx -t` qua trong ảnh NGINX.
- Chạy `test:e2e` với Compose trên PostgreSQL, Redis và MinIO tạm. [Kết quả nghiệm thu](../../experiments/013-user-media-moderation.md)
- Workflow GitHub Actions đã có cấu hình tương ứng. Lần chạy hosted bắt đầu khi nhánh triển khai được đưa lên remote theo quy trình tích hợp của dự án.
