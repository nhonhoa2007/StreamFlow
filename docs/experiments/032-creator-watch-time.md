# Experiment 032 — Thời gian xem thực tế (Watch Time) cho Creator Analytics

Ngày: 2026-12-21. Nhánh: `main`.

## Định nghĩa chỉ số
- **Watch time** là số mili-giây **wall-clock** mà trình phát StreamFlow thực sự ở trạng thái đang phát (`playing`).
- Loại trừ khoảng thời gian tạm dừng (`pause`), chờ tải (`waiting`), tua (`seeking`/`seeked`), hoặc kết thúc (`ended`).
- Tính theo đồng hồ thực (`performance.now()`), nên tăng tốc độ phát (ví dụ `1.5×`, `2×`) không làm phồng số đo.
- Chỉ ghi nhận cho phiên đã đăng nhập trên nội dung StreamFlow; **không** tính khách chưa đăng nhập và **không** tính KKPhim.
- Có mốc bắt đầu đo riêng (`analytics_projection_state.projection_name = 'creator_watch_time'`).

## Luồng dữ liệu
1. **Frontend** (`WatchTimeAccumulator` trong `frontend/apps/web/src/lib/watch-time.ts` + `player-shell.tsx` + `progress-sync.ts`):
   - `start()` khi `onPlaying` (và `onSeeked` nếu đang phát); `stop()` khi `onWaiting`, `onSeeking`, `onEmptied`, `onPause`, `onEnded`.
   - `take()` mỗi lần gửi tiến độ, mỗi đoạn tối đa `60_000 ms`; `ProgressSync` cộng dồn `watchedMs` khi gộp nhiều lần `push`, gửi lại khi gặp `stale_sequence`, bỏ delta khi gặp `superseded_session` hoặc lỗi mạng (thiên về đếm thiếu an toàn).
2. **Contract & API** (`shared/contracts/src/playback.ts`, `playback.service.ts`):
   - `UpdateProgressSchema` nhận `watchedMs?: number` (int, `0..600_000`).
3. **Database & Outbox** (`playback-repository.ts`, migration `0017_creator_watch_time.sql`):
   - Thêm `playback_sessions.last_progress_at` và `creator_analytics_daily.watch_time_ms` (kèm CHECK `>= 0`).
   - Giới hạn server: `cappedWatchedMs = min(watchedMs, elapsed_ms + 5000, 120_000)`.
   - Chỉ cập nhật `last_progress_at` và ghi `watchedMs` vào `outbox_events` (`playback.progress`) khi update tiến độ thành công; request `ignored`/`superseded_session` không phát event.
4. **Consumer & Projection** (`consumer.ts`, `queries.ts`, `creator-analytics-repository.ts`):
   - `analytics-consumer` chuyển `watchedMs` sang `processAnalyticsEventAtomic`.
   - Deduplicate toàn cục theo `event_id` trong `creator_analytics_processed_events` (cửa sổ 30 ngày UTC) và chỉ cộng vào `creator_analytics_daily.watch_time_ms` khi timestamp `>= creator_watch_time.collection_started_at` và `<= NOW()`.
   - API `/v1/me/creator-analytics` trả thêm `watchTimeMs7d`, `watchTimeMs30d`, `watchTimeCollectionStartedAt`, `completeSevenDayWatchTimeWindow`, `completeThirtyDayWatchTimeWindow`.
5. **Giao diện** (`creator-analytics.tsx`):
   - Hiển thị cột `Watch time 7d` / `Watch time 30d` (định dạng `s`, `m`, `h m`), ghi rõ mốc bắt đầu đo UTC và cảnh báo khi cửa sổ 7/30 ngày chưa đủ dữ liệu.

## Thứ tự triển khai
1. Chạy migration `0017_creator_watch_time.sql` **trước** khi deploy API và `analytics-consumer` mới.
2. Consumer cũ sẽ bỏ qua trường `watchedMs` trong payload `playback.progress` một cách an toàn mà không làm gián đoạn pipeline.
3. Sau khi deploy API/consumer mới, dữ liệu watch time mới bắt đầu cộng từ thời điểm `creator_watch_time.collection_started_at`.

## Kiểm chứng local
- Migration `0017` chạy thành công qua `pnpm db:migrate` và được kiểm chứng nâng cấp từ database cũ (`creator-analytics-migration.integration.test.ts`: **1/1 pass**).
- `@streamflow/api`: `playback.integration.test.ts` (**13/13 pass** — cap theo elapsed+5s, không phát outbox khi bị ignore, trả `400` khi `watchedMs > 600_000`), `creator-analytics.integration.test.ts` (**4/4 pass**).
- `@streamflow/database`: `creator-analytics.integration.test.ts` (**12/12 pass** — dedup toàn cục qua nhiều consumer group, bỏ qua event trước mốc `creator_watch_time`).
- `@streamflow/analytics-consumer`: `consumer.test.ts` (**2/2 pass**).
- `@streamflow/web`: `watch-time.test.ts` (**4/4 pass**), `progress-sync.test.ts` (**5/5 pass**), `creator-analytics-api.test.ts` (**4/4 pass**), `creator-analytics.test.tsx` (**5/5 pass**).

## Giới hạn
- Không tính khách chưa đăng nhập và nội dung KKPhim.
- Delta watch time bị bỏ khi lỗi mạng hoặc session bị supersede (ưu tiên không đếm thừa).
- Cột legacy `media_playback_stats.total_watch_time_seconds` và trường `watchTimeSeconds` giữ nguyên để tương thích ngược, không dùng cho báo cáo creator mới.
- Chưa có dữ liệu người dùng thật; mới kiểm chứng ở mức unit/integration local.
