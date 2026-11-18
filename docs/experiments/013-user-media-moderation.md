# Nghiệm thu upload, kiểm duyệt và phát media

**Môi trường ngày 2026-11-12.** Checkout StreamFlow đang triển khai, PostgreSQL và Redis tạm, MinIO Community biên dịch từ bản đã ghim trong Dockerfile, FFmpeg và Chromium Playwright. API, worker và web chạy trên loopback. Máy chạy kiểm thử thiếu Docker socket. Tôi khởi động ba dịch vụ phụ trợ trực tiếp và dùng cùng mã build, migration, seed demo và trình duyệt.

## Kết quả quan sát

| Ca | Kết quả |
| --- | --- |
| Demo từ DB trống và chạy lại | API readiness trả 200, web tải được, worker xử lý cả hai mẫu. Lần chạy lại dùng đúng hai ID cũ. Cả hai HLS công khai phát trong Chromium. |
| Phiên và thư viện | JWT hết hạn được refresh trong khi thêm yêu thích. Vị trí phát được lưu và khôi phục. Playlist tạo, đổi tên, thêm, sắp xếp và xóa được. Reorder với version cũ trả 409, UI nạp lại thứ tự và thử lại được. |
| Upload và kiểm duyệt | Hai tài khoản USER và một ADMIN. USER tải MP4 và MP3 lên bucket riêng, chủ sở hữu phát preview và USER khác nhận 404. Admin xem preview, từ chối có lý do và duyệt bản gửi lại. HLS chỉ xuất hiện ở public sau khi duyệt. |
| Lỗi upload | Sau khi PUT thành công, mất phản hồi xác minh vẫn dùng lại cùng upload ID. Tệp hỏng đi tới Processing failed và có thể bấm retry. MinIO từ chối PUT hết hạn. |
| Khôi phục tác vụ | Tắt Redis trước khi hoàn tất upload. PostgreSQL giữ tác vụ và trả idempotent khi complete lần hai. Khi Redis hoạt động lại, worker xử lý file thật và phát được đồ thị HLS. Ca fault injection giữ object private dở dang và public segment đã copy, rồi làm hết hạn lease. Worker thu hồi lease, dọn staging và hoàn tất bản xuất bản với đúng số bản ghi asset. |
| Gỡ và cache | Sau khi gỡ, API từ chối manifest ngay. MinIO sau đó ngừng phục vụ URL master cũ. Test PostgreSQL xác nhận catalog và detail cache nóng không lộ media đã tombstone. |
| Preview | Đọc được master, rendition và segment theo đường dẫn tương đối. Range trả 206 và đúng byte. Cả master, rendition và segment từ chối capability quá 15 phút. Thử nghiệm này dùng Chromium và HTTP trực tiếp. |
| KKPhim live | Catalog, tìm kiếm, ảnh, chi tiết và phân trang hoạt động. Tập 01 của `ke-hoach-cua-quy-du-phan-2` phát HLS, thời gian phát tăng. Đổi tập và máy chủ giải phóng player cũ. Chặn manifest bằng Playwright vẫn phát được iframe dự phòng. Chromium báo HLS native ở mức `maybe`, nên bộ phát dùng Media Source khi có hỗ trợ. |

## Lệnh kiểm tra

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm typecheck --force
pnpm test --concurrency=1 -- --maxWorkers=3
pnpm build --force
node --test scripts/acceptance.test.mjs scripts/check-layout.test.mjs infra/docker/dockerfile.test.mjs infra/compose/compose-stage-b.test.mjs infra/nginx/nginx.test.mjs infra/kubernetes/k8s.test.mjs infra/monitoring/monitoring.test.mjs scripts/media-moderation-smoke.test.mjs
pnpm --filter @streamflow/web test:e2e
STREAMFLOW_KKPHIM_LIVE=1 pnpm --filter @streamflow/web exec playwright test kkphim-live.e2e.ts
```

Với MinIO test đang chạy trên loopback, đặt `STORAGE_TEST_ENDPOINT`, `STORAGE_TEST_ACCESS_KEY_ID` và `STORAGE_TEST_SECRET_ACCESS_KEY` cho hai lệnh sau. Dùng credential dành riêng cho test vì harness tạo và dọn bucket tạm.

```sh
pnpm --filter @streamflow/storage test --maxWorkers=2
pnpm --filter @streamflow/api exec vitest run test/media-moderation.e2e.test.ts --maxWorkers=1
pnpm smoke:media --api-base=http://127.0.0.1:13000 --web-base=http://127.0.0.1:13001
```

## Nghiệm thu Docker ngày 2026-11-13

Một bản sao source mới có `node_modules` và output build trống đã cài bằng lockfile. Build, typecheck và suite chính qua trên Docker daemon thử nghiệm. Có 476 ca pass và 4 ca MinIO được chọn chạy riêng. Cả 4 ca này đều qua với MinIO do Compose khởi động.

- `test:e2e` chạy qua Compose đạt 6/6, gồm ca KKPhim live.
- Ảnh production build từ source sạch. Container API dùng UID 1001 và trả `200` ở `/health/ready`. Worker import được và có FFmpeg/FFprobe. `nginx -t` thành công trong container.
- Ca migration tạo schema trước kiểm duyệt, thêm upload, favorite, playlist, tiến độ và HLS cũ, rồi nâng cấp DB hai lần. Ownership chỉ được backfill khi có một uploader. Catalog ẩn mục cũ và các tham chiếu vẫn tồn tại. Chạy lại seed giữ trạng thái của mục đã xuất bản.
- Lần chạy lại demo trên cùng volume giữ nguyên hai ID mẫu và script smoke đọc được master HLS.

## Phần triển khai cần xác minh riêng

- Các bước kiểm thử và build của workflow đã chạy trên máy có Docker. Job GitHub Actions hosted sẽ chạy khi tích hợp nhánh lên remote.
- Safari chưa được chạy trực tiếp. Các ca HTTP đã đi qua đồ thị HLS riêng tư bằng URL tương đối.
- Các bucket R2 và bản ghi đã từng công khai cần kiểm kê trước rollout. Việc thử upload, xóa và purge trên R2 dùng prefix được cấp quyền riêng. [Runbook triển khai](../runbooks/user-media-moderation.md)
