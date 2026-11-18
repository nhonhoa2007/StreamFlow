# Vận hành luồng upload và kiểm duyệt

## Môi trường local

- Chạy `pnpm install --frozen-lockfile`, rồi `make demo` để dựng một stack cô lập có hai mẫu HLS. Web ở `http://127.0.0.1:13001`. Đặt `STREAMFLOW_DEMO_ADMIN_PASSWORD` trước khi chạy nếu cần đăng nhập bằng `demo-admin@streamflow.test`.
- Khi phát triển với cấu hình riêng, sao chép `.env.example`, chạy `make up-storage`, `pnpm db:migrate` và `make dev`. Sau đó chạy `pnpm exec turbo build --filter=@streamflow/media-worker` và `pnpm --filter @streamflow/media-worker start` trong terminal riêng. Worker cần FFmpeg và FFprobe. Seed mặc định chỉ tạo metadata nháp.
- Để tạo admin local, đăng ký một tài khoản thử nghiệm, chạy `UPDATE users SET role = 'ADMIN' WHERE email = 'admin@example.test';` trên đúng DB local rồi đăng nhập lại. Người dùng quản lý nội dung trong **My uploads**. Admin xem và duyệt trong **Review queue**.
- Chạy `pnpm smoke:media --api-base=http://127.0.0.1:13000 --web-base=http://127.0.0.1:13001` để kiểm tra readiness, web và HLS. Có thể truyền tài khoản thử nghiệm qua `SMOKE_TEST_EMAIL` và `SMOKE_TEST_PASSWORD` để kiểm tra đăng nhập và endpoint creator. Script mặc định chỉ dùng loopback. Chạy `pnpm --filter @streamflow/web test:e2e` cho luồng trình duyệt.
- Dừng demo bằng Ctrl-C rồi `make demo-down`. Các volume được giữ lại.

## Bucket và quyền truy cập

| Thiết lập | Giá trị hoặc vai trò |
| --- | --- |
| `STORAGE_BUCKET_NAME` | Bucket công khai cho HLS đã duyệt. Local dùng `streamflow-media-dev`. |
| `STORAGE_PRIVATE_BUCKET_NAME` | Bucket riêng cho bản gốc và bản xem trước. Local dùng `streamflow-media-dev-private`. |
| `STORAGE_ENDPOINT` | Endpoint S3 dùng từ API và worker. |
| `STORAGE_PUBLIC_ENDPOINT` | Endpoint ký PUT nếu trình duyệt dùng địa chỉ khác API. Cả hai địa chỉ phải trỏ tới cùng kho lưu trữ. |
| `STORAGE_PUBLIC_URL` | URL của bucket hoặc CDN chứa HLS đã xuất bản. |
| `API_PUBLIC_ORIGIN` | Origin của API mà trình duyệt dùng để phát preview khi proxy kết thúc TLS. |
| `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` | Zone và token có quyền Cache Purge, cấp cho worker R2 khi dùng URL CDN. |

Cấp cho API và worker quyền object phù hợp trên hai bucket. Bật CORS của kho lưu trữ cho origin web, `PUT`, `GET`, `HEAD` và `Content-Type`. Kiểm tra chính sách ẩn danh của cả hai bucket. Bucket riêng cần từ chối đọc ẩn danh, còn bucket công khai cần phục vụ HLS ở prefix `published/`. Đưa credential qua secret của môi trường chạy.

Với Kubernetes, cấu hình `STORAGE_PUBLIC_ENDPOINT` và `STORAGE_PUBLIC_URL` thành URL HTTPS mà trình duyệt truy cập được. Endpoint S3 trong ConfigMap dùng DNS nội bộ cluster. Giữ route preview ngoài access log và cấu hình hệ thống thu thập log để che capability trong lỗi proxy.

Mặc định mỗi tài khoản có tối đa ba upload đang dở và hạn mức 2 GiB/ngày. Giới hạn tệp là 1 GiB cho video và 100 MiB cho audio. Các biến `UPLOAD_MAX_*` trong `.env.example` điều chỉnh kích thước, số lượng, dung lượng theo ngày và thời lượng. Capability xem trước có hiệu lực tối đa 15 phút. Nội dung đã duyệt giữ nguyên phiên bản. Để thay tệp, tạo submission mới.

## Chẩn đoán tác vụ

| Triệu chứng | Kiểm tra |
| --- | --- |
| PUT thành công nhưng chưa xác minh | Bấm **Retry verification** để thử lại cùng phiên upload. Kiểm tra kết nối API tới bucket riêng và hạn của URL ký sẵn. |
| Kẹt ở Queued hoặc Processing | Kiểm tra PostgreSQL `media_tasks`, Redis, worker, khả năng chạy FFmpeg và dung lượng thư mục tạm. Tác vụ tồn tại trong PostgreSQL trong lúc Redis gián đoạn. |
| Processing failed | Đọc lỗi trên chi tiết upload. Chủ sở hữu có thể thử lại nếu bản gốc hợp lệ còn trong bucket riêng. |
| Publication failed | Kiểm tra quyền đọc bucket riêng, ghi bucket công khai và ETag. Admin dùng **Retry publication** từ Review queue. |
| Gỡ nội dung chưa xong | Nội dung được ẩn ở API ngay khi ghi nhận yêu cầu. Kiểm tra task DELETE, lease xuất bản đang hoạt động, quyền xóa và Cache Purge. Worker dọn bản gốc sau khi URL upload hết hạn rồi quét lại sau một phút. Gửi lại yêu cầu DELETE bằng tài khoản chủ sở hữu hoặc admin để chạy lại task đã hết lần thử. |

## Triển khai với dữ liệu cũ

1. Sao lưu PostgreSQL. Kiểm kê URL và object công khai cũ theo `media_assets`, prefix và domain CDN. Xác định tệp nào có nguồn gốc đã được xác minh.
2. Tạo hai bucket, quyền và CORS trước khi bật worker. Chạy `pnpm db:migrate` trên DB đã chọn để giữ lại bản ghi, tài khoản và liên kết thư viện. Migration đưa mục cũ về trạng thái chưa xuất bản.
3. Đưa nguồn có thể khôi phục vào bucket riêng qua luồng upload, xử lý và duyệt. Kiểm tra bản HLS mới trước khi dùng URL công khai.
4. Sau khi kiểm kê và đối chiếu bản sao, người vận hành chọn chính xác các object cũ cần gỡ và purge URL tương ứng. Các URL đã tồn tại có thể vẫn truy cập được cho đến khi hoàn tất bước này. Bản ghi asset ngoài prefix được quản lý được giữ lại để đối chiếu và media đã gỡ giữ trạng thái `REMOVING` trong lúc đó.

Thử R2 trên prefix được phê duyệt riêng và ghi lại các key cần dọn. Lệnh smoke từ xa cần `--allow-nonlocal-target=I_UNDERSTAND` và `--storage-mode=r2`. Việc thử upload và xóa trên R2 cần phạm vi đã được cấp quyền.
