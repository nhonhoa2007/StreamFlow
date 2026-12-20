# Roadmap mở rộng StreamFlow

Mục tiêu đề xuất là giúp người xem khám phá và quay lại nội dung do StreamFlow quản lý, đồng thời xác định hệ thống phục vụ ổn định ở mức tải nào. Roadmap giả định một người triển khai chính và giữ NestJS theo mô hình modular monolith, với media worker, Event Relay và analytics consumer triển khai riêng. Nếu ưu tiên sản phẩm chuyển sang KKPhim hoặc creator, đưa nhánh tương ứng trong P2 lên sau P0. [Kiến trúc hiện tại](../README.md#1-architecture-overview-milestones-0112) · [Các tính năng sau MVP](acceptance/website-feature-checklist.md)

**Cập nhật ngày 2026-11-29 — nghiệm thu local và CI.** P0, P1.1, P2.1 và P2.2 đã có nghiệm thu cục bộ; đợt này hoàn tất nghiệm thu P2.3 và chạy lại bộ kiểm tra phát hành local. CI hosted sau đó đã thành công tại [run 46254226320](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46254226320) cho commit `6b87e9664c47ad2900a811075c8165d5a43a0d2a`, không có annotation. P1.2 đã có pilot kỹ thuật, chưa có nhóm người dùng thật hoặc baseline quay lại sau 7 ngày. Triển khai staging và thử nghiệm người dùng thật vẫn để cho đợt sau. Chưa chạy phép đo năng lực mới; mốc cao nhất vẫn là 1.000 phiên mô phỏng trong 60 phút ngày 2026-11-19. [Nghiệm thu P2.3](experiments/018-creator-analytics-and-local-release.md) · [Bổ sung nghiệm thu history/review và sửa gateway local](experiments/019-local-acceptance-follow-up.md) · [Quy trình phát hành đã chuẩn bị](runbooks/expansion-release.md). Lịch bên dưới là lịch đề xuất ban đầu, không phải số tuần công việc còn lại.

**Bổ sung ngày 2026-11-30 — hoàn tất local.** Đã sửa dependency của browser test để typecheck chạy được từ checkout sạch; [CI run 46427193092](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46427193092) pass toàn bộ cho application commit `32ff29b`, không có annotation. Đã kiểm tra thủ công phần nội dung liên quan ở desktop/mobile emulation và lưu ảnh, số đo. Chủ dự án chọn hoàn tất local trước; các bước deployment/CDN, năng lực, phục hồi và thử nghiệm người dùng thật vẫn để cho đợt sau. Không thay đổi mốc tải đã đo. [Báo cáo bổ sung](experiments/021-ci-and-related-ui-follow-up.md).

**Bổ sung ngày 2026-12-03 — staging riêng trên máy hiện tại.** Đã triển khai bản `c9b36eb` với HTTPS, hai API, web production và event pipeline; smoke API đạt 17 pass/0 fail/3 skip, browser đạt 2/2 và ba kiểm tra KKPhim live riêng đạt. Bản phục hồi riêng khớp 33 bảng/103 dòng và 23 object, đồng thời chạy được luồng xuất bản mới. Stack tải cũ được giữ nguyên. Đây là nghiệm thu staging loopback; chưa triển khai public/remote, đo năng lực mới, xác minh backup off-site hay mở pilot người dùng thật/D+7. Sweep private object cuối đã được nghiệm thu riêng: không còn object/asset của fixture, trạng thái `REMOVED`; 23 object khác được giữ nguyên. [Bổ sung kiểm chứng xóa](experiments/025-private-object-cleanup.md). [Bằng chứng và giới hạn](experiments/024-isolated-local-staging-acceptance.md).

**Bổ sung ngày 2026-12-03 — diễn tập binary rollback local.** Đã thay sáu workload staging từ `c9b36eb` về image tương thích `495501f`, kiểm chứng rồi đưa lại về `c9b36eb`. Cả hai chiều đạt API 17 pass/0 fail/3 skip và browser 2/2; 107 request theo dõi cutover không lỗi. Migration, collection markers, dữ liệu cũ và consumer offsets được giữ; stack tải cũ không đổi. Hai artifact có mã backend giống nhau, nên chưa kiểm chứng rollback qua thay đổi hành vi API/schema. [Kết quả và giới hạn](experiments/026-binary-rollback.md).

## Thứ tự ưu tiên

| Mức | Hạng mục | Kết quả cần có | Công sức dự kiến |
| --- | --- | --- | --- |
| **P0 — Khả năng vận hành** | Kiểm tra số liệu, đo tải hỗn hợp, cải thiện Event Relay, chạy lại cùng kịch bản | Có mức tải đã đo, giới hạn của hệ thống và bằng chứng phục hồi sau gián đoạn | 8–12 ngày công |
| **P1 — Khám phá nội dung** | Làm “Đang thịnh hành” trước, sau đó thử nghiệm “Gợi ý cho bạn” | Trang chủ dùng được khi ít dữ liệu và đo được lượt phát từ mỗi mục | 8–12 ngày công |
| **P2 — Mở rộng có điều kiện** | Chọn KKPhim hoặc Creator Studio. Tăng tài nguyên cho phần chạm giới hạn qua phép đo P0 | Hoàn thành một luồng sản phẩm hoặc chứng minh mức tải mới trong cùng kịch bản kiểm thử | 5–10 ngày công cho một nhánh tính năng. Ước lượng hạ tầng sau P0 |
| **P3 — Đánh giá đầu tư** | Subscription, ứng dụng native hoặc offline, live, DRM, đa vùng | Có nhu cầu cụ thể, phạm vi thử nghiệm và tiêu chí quyết định cho từng tính năng | Ước lượng sau khi chọn phạm vi |

Số ngày là ước lượng triển khai, gồm kiểm thử và tài liệu. Lịch giả định đã có môi trường staging và có thể cần điều chỉnh sau lần đo đầu tiên.

## P0 — Đo tải và ổn định luồng sự kiện phát

Các lệnh chuẩn bị dữ liệu, chạy tải và đối chiếu kết quả nằm trong [runbook kiểm thử staging](runbooks/staging-load-test.md).

### P0.1 — Kiểm tra số liệu và tạo kịch bản tải lặp lại được

- Kiểm tra cách xuất histogram HTTP bằng dữ liệu có độ trễ biết trước và đối chiếu p95 với số đo từ công cụ tạo tải. Tách số kết nối PostgreSQL thực khỏi ước lượng pool hiện tại. Lấy số liệu hàng chờ từ `media_tasks` cho luồng creator đang dùng. Bổ sung tuổi sự kiện outbox cũ nhất theo `PENDING` và `PROCESSING`, Kafka consumer lag, thời gian chờ chuyển mã và tín hiệu lỗi thu thập số liệu. Với HLS, đo thời gian bắt đầu phát và tỷ lệ byte phục vụ từ cache nếu staging có CDN. [Metrics API](../backend/apps/api/src/metrics/metrics.service.ts) · [Media task worker](../backend/apps/media-worker/src/media-task-worker.ts) · [Cấu hình giám sát](../infra/monitoring/)
- Tạo kịch bản staging với API nhiều replica, PostgreSQL, Redis, media worker, Kafka, Event Relay và analytics consumer. Dùng Stage B cho phần API, bổ sung luồng Kafka và dùng CDN thử nghiệm nếu cấu hình sẽ được dùng khi triển khai. Nạp dữ liệu thử nghiệm, phiên đăng nhập riêng và HLS đã duyệt. Chạy riêng tải duyệt catalog, mở manifest, bắt đầu phát và ghi tiến độ khoảng 10 giây/lần, rồi chạy hỗn hợp cùng upload và transcode. Ghi riêng số phiên đăng nhập, RPS theo endpoint, lượt đọc HLS và số upload. Dùng script để tạo lượt đọc segment và một nhóm trình duyệt để đo trải nghiệm phát. [Stage B](../infra/compose/compose.stage-b.yaml) · [Kafka cho môi trường phát triển](../infra/compose/compose.yaml) · [Player web](../frontend/apps/web/src/components/player-shell.tsx)
- Đo baseline trước khi chỉnh thông số relay. Có thể bắt đầu với **100 → 500 → 1.000 phiên phát mô phỏng**, giữ mỗi mức khoảng **15 phút** và chạy giữ tải khoảng **60 phút** tại mức ứng viên. Đây là kịch bản khởi điểm. Ghi lại commit, cấu hình hạ tầng, hồ sơ tải, bộ dữ liệu, p95/5xx theo endpoint, outbox lag, Kafka lag và thời gian chờ chuyển mã. Mốc **10.000** trong tài liệu là mô hình egress dựa trên bitrate và tỷ lệ cache CDN. [Mô hình tải](architecture/capacity-planning-and-cost.md) · [SLO hiện có](adr/010-observability-slo-and-chaos-engineering.md)

**Nghiệm thu.** Chạy lại từ cùng cấu hình được, lỗi thu thập hiển thị riêng, và báo cáo chỉ ra mức tải đầu tiên mà độ trễ hoặc hàng đợi tăng liên tục.

### P0.2 — Tăng tốc Event Relay và xác minh cơ chế nhận lại sự kiện

- Đo throughput của một replica. Hiện mỗi lô lấy tối đa 50 sự kiện rồi chờ một giây sau khi xử lý xong. Đưa kích thước lô và thời gian chờ vào cấu hình. Thử xử lý thêm một số lô liên tiếp khi hàng chờ còn đầy và lùi nhịp khi PostgreSQL hoặc Kafka lỗi. So sánh throughput, số truy vấn và tải ghi trước khi quyết định tăng replica. [Event Relay](../backend/apps/event-relay/src/relay.ts) · [Cấu hình deployment](../infra/kubernetes/workers-deployment.yaml)
- Ghi thời điểm và mã định danh mỗi lần relay nhận một lô để tính hạn xử lý từ lần nhận. Chỉ lần nhận còn hiệu lực được đánh dấu đã gửi hoặc trả bản ghi về hàng chờ. Hiện logic nhận lại dựa trên tuổi bản ghi từ thời điểm tạo, nên kiểm thử riêng lô tồn lâu và tình huống hai relay cùng hoạt động. Kiểm chứng khử trùng lặp ở consumer khi relay dừng sau khi Kafka nhận lô nhưng trước khi cập nhật PostgreSQL. Triển khai migration trước, rồi chuyển các relay sang cơ chế nhận mới trong một lần thay phiên có kiểm soát. Kiểm tra phần tồn đọng trước và sau lần chuyển. [Nhận và xử lý sự kiện](../backend/packages/database/src/queries.ts) · [Thiết kế transactional outbox](adr/009-transactional-outbox-and-event-streaming.md)

**Nghiệm thu.** Khi dừng relay hoặc ngắt Kafka trong bài test có các `event_id` đã biết, relay xử lý hết các sự kiện sau khi phục hồi và projection chỉ ghi nhận mỗi ID một lần. Đo tốc độ xử lý và thời gian giải phóng hàng đợi ở tải ổn định lẫn tải tăng đột ngột. Nếu tăng replica, lặp lại cùng bài test với nhiều relay.

### P0.3 — Chốt mức tải đã xác nhận và cách rollback

- Chạy lại đúng hồ sơ P0.1 trên commit đã chỉnh. Đối chiếu catalog p95 **dưới 500 ms** theo ADR hiện có. Báo cáo tỷ lệ 5xx riêng theo kịch bản. ADR dùng **99,5% availability trong 30 ngày** để đánh giá vận hành dài hạn. Mốc staging là mức tải cao nhất mà độ trễ đáp ứng mục tiêu, hàng đợi ổn định và hệ thống xử lý hết phần dồn lại sau khi tải giảm. Dùng báo cáo để đặt ngưỡng cảnh báo và ngưỡng rollback cho cấu hình mới. [SLO hiện có](adr/010-observability-slo-and-chaos-engineering.md) · [Runbook rollback](runbooks/deployment-and-rollback.md)
- Nếu chuẩn bị tăng lưu lượng công khai, khôi phục bản sao PostgreSQL cùng dữ liệu bucket công khai và riêng tư trong môi trường cô lập. Xác minh HLS đã xuất bản, bản xem trước riêng và một lượt upload qua kiểm duyệt. Ghi thời điểm dữ liệu khôi phục được và thời điểm dịch vụ chạy lại để đối chiếu **RPO dưới 1 giờ** và **RTO dưới 30 phút**. Chạy lại bộ kiểm tra upload, review và phát từ CI sau các thay đổi. [Runbook phục hồi](runbooks/disaster-recovery-and-backup.md) · [CI hiện có](../.github/workflows/ci.yml)

**Nghiệm thu.** Báo cáo ghi rõ tải đã kiểm chứng, điểm giới hạn đầu tiên và cấu hình có thể quay về. Nếu các mục tiêu ở mức thử chưa đạt, đưa biện pháp sát nguyên nhân trong P2.4 lên xử lý và chạy lại cùng hồ sơ tải.

## P1 — Tăng khả năng khám phá nội dung

> Cập nhật P0 ngày 2026-11-25: đã đóng các bước nghiệm thu cục bộ còn mở về ngắt Kafka/relay, storage/moderation, build container chuẩn từ source sạch và chính sách rate limit của gateway. Diễn tập PostgreSQL 16/Kafka xử lý đủ 277 sự kiện, không thiếu projection; 19 ca storage/moderation mục tiêu đều pass. Mốc tải cao nhất đã đo vẫn là 1.000 phiên mô phỏng trong 60 phút ngày 2026-11-19; đợt này không chạy lại phép đo năng lực hay chứng nhận SLO production. Có thể chuyển sang P1.1; trước khi tăng lưu lượng công khai, kiểm chứng cấu hình triển khai thực theo runbook. Xem [báo cáo và bằng chứng](experiments/014-p0-staging-capacity.md#follow-up-verification--2026-11-25).

### P1.1 — “Đang thịnh hành” trên trang chủ

**Trạng thái ngày 2026-11-25.** Đã triển khai projection 7 ngày UTC, API giới hạn 10 mục, kiểm tra nội dung công khai còn phát được, danh sách mới xuất bản dự phòng và ghi nhận hiển thị/chọn/phát thực tế. Đã kiểm chứng 14 ca trình duyệt cho discovery, gồm luồng demo dùng API thật và phát HLS. Khi triển khai phải chạy migration `0010` trước API/consumer mới. Xem [báo cáo nghiệm thu](experiments/015-homepage-discovery.md) và [runbook](runbooks/homepage-discovery.md). P1.2 là hạng mục sản phẩm tiếp theo; baseline giữ chân sau 7 ngày chưa được thu thập.

**Phụ thuộc.** Có thể phát triển song song với P0. Dùng độ trễ đã đo ở P0.3 để quyết định thời điểm bật mục xếp hạng.

- Tổng hợp `playback.started` theo nội dung và ngày UTC trong cùng giao dịch khử trùng lặp của analytics consumer. MVP tính hôm nay và sáu ngày UTC trước đó. Thống kê này đo lượt bắt đầu phiên phát của tài khoản đăng nhập trên nội dung StreamFlow. Ghi rõ thời điểm bắt đầu thu thập. Chỉ bổ sung dữ liệu lịch sử nếu có đủ sự kiện và có thể chạy lại an toàn. [Luồng bắt đầu phát](../backend/apps/api/src/playback/playback.controller.ts) · [Projection hiện có](../backend/packages/database/src/queries.ts)
- Tạo API danh sách có giới hạn đề xuất **10 mục**. Xếp theo số lượt bắt đầu phát, dùng thời điểm xuất bản và ID để phân hạng khi bằng điểm. Dùng điều kiện hiển thị công khai và xác nhận nội dung còn phát được tại thời điểm đọc. Dùng một cờ cấu hình để bật mục trên trang chủ cho khách và tài khoản đăng nhập. Khi dữ liệu rỗng hoặc pipeline bị trễ quá ngưỡng đã chọn từ P0.3, hiện danh sách mới xuất bản với tiêu đề tương ứng. [Điều kiện hiển thị](../backend/packages/database/src/media-visibility.ts) · [Trang chủ catalog](../frontend/apps/web/src/components/catalog.tsx)
- Ghi lượt hiển thị, lượt chọn nội dung và lượt phát đã thực sự bắt đầu từ mục này. Theo dõi tỷ lệ lượt phát trên lượt hiển thị. Nếu dùng kết quả để quyết định đầu tư giữ chân người xem, ghi baseline tỷ lệ quay lại sau 7 ngày trước khi đặt mục tiêu cải thiện.

**Nghiệm thu.** Sự kiện gửi lại tính một lần, sự kiện ngoài cửa sổ bị loại và cửa sổ dịch đúng khi qua 00:00 UTC. Kết quả phân hạng ổn định khi bằng điểm và nội dung bị gỡ biến mất khỏi kết quả. Playwright kiểm chứng trang chủ khi có dữ liệu và khi dùng danh sách dự phòng.

### P1.2 — “Gợi ý cho bạn” từ lịch sử và mục yêu thích

**Phụ thuộc.** P1.1 cung cấp danh sách dự phòng và chỉ số để so sánh.

**Trạng thái ngày 2026-11-26.** Pilot đã có phân nhóm ổn định theo tài khoản, API riêng tư chỉ đọc lịch sử và mục yêu thích của tài khoản hiện tại, fallback về “Đang thịnh hành” hoặc nội dung mới, cùng số liệu aggregate theo cohort. Kiểm thử API, database/migration, contracts và frontend đều pass. Browser acceptance real-stack đã pass một ca với tài khoản tổng hợp thuộc treatment cohort không có tín hiệu; ca này xác minh fallback, impression, selection, playback thật và số liệu admin. Chưa bật cohort người dùng thật, nên chưa có số liệu so sánh hay baseline giữ chân 7 ngày. Xem [báo cáo kiểm chứng](experiments/016-browser-acceptance-follow-up.md) và [runbook thử nghiệm](runbooks/homepage-recommendations.md).

**Bổ sung nghiệm thu local ngày 2026-11-29.** Browser dùng API thật xác nhận hai tài khoản tổng hợp có favorite/history khác nhau nhận gợi ý tương ứng, đổi tài khoản thay danh sách, phát HLS ghi attribution và gỡ nội dung chuyển sang fallback. Bốn audio được upload/duyệt/xuất bản thật; nhãn phân loại chỉ được đặt riêng trên các bản thử để tách tín hiệu. Đây vẫn là kiểm chứng kỹ thuật local, chưa phải cohort người dùng thật. [Experiment 020](experiments/020-website-acceptance-and-history.md).

- Xếp hạng theo nhãn phân loại xuất hiện trong lịch sử xem gần đây và danh sách yêu thích. Giới hạn dữ liệu đầu vào và số mục trả về. Dùng chung điều kiện hiển thị công khai với P1.1. Khi khách hoặc tài khoản mới chưa có tín hiệu, dùng “Đang thịnh hành” hoặc danh sách mới xuất bản. [Library service](../backend/apps/api/src/library/library.service.ts) · [Nhãn phân loại](ui/automatic-classification.md)
- Chạy thử trên một nhóm tài khoản. Đo tỷ lệ phát từ mục gợi ý, độ trễ API và tỷ lệ phải dùng danh sách dự phòng. So với nhóm chỉ thấy “Đang thịnh hành” khi lưu lượng đủ để đánh giá.

**Nghiệm thu.** Hai tài khoản có lịch sử khác nhau nhận kết quả tương ứng, tài khoản mới có danh sách dùng được và nội dung bị gỡ bị loại. Kiểm thử xác nhận API chỉ đọc lịch sử của tài khoản đang đăng nhập.

## P2 — Chọn theo nhu cầu sử dụng hoặc giới hạn đã đo

Ưu tiên KKPhim nếu người xem thường xuyên quay lại tìm tập đã xem. Ưu tiên Creator Studio nếu lượng bản gửi tăng và creator cần biết kết quả kiểm duyệt hoặc hiệu quả nội dung. Khi P0 cho thấy hạ tầng đã ảnh hưởng mục tiêu phát, xử lý hạng mục liên quan trong P2.4 trước khi tăng lưu lượng.

### P2.1 — Lưu phim KKPhim và xem tiếp theo tập

**Trạng thái ngày 2026-11-26.** Đã thêm kho riêng theo tài khoản/provider, API xác thực để lưu/xóa phim và ghi tiến độ phiên phát, cùng mục KKPhim đã lưu trong thư viện. Playback HLS khôi phục theo episode slug; session mới vô hiệu hóa lần ghi từ session cũ. Kiểm thử API (213 pass, 1 skip, gồm 5 HTTP cases), contracts (75) và frontend (141) đều pass; typecheck và production build cũng pass. Browser acceptance real-provider đã pass cho lưu phim, tiếp tục đúng tập/vị trí và cách ly dữ liệu giữa hai tài khoản. Migration `0012` vẫn phải áp dụng ở môi trường triển khai trước API mới. Xem [báo cáo kiểm chứng](experiments/016-browser-acceptance-follow-up.md).

- Thêm danh sách lưu theo tài khoản và khóa nội dung theo `provider` cùng ID phim. Kiểm chứng định danh tập trên nhiều máy chủ trước khi chọn cách lưu. Dùng ánh xạ tập ổn định khi đổi máy chủ hoặc URL stream. [Tích hợp KKPhim](../README.md#kkphim-movies) · [Contract tập phim](../shared/contracts/src/kkphim.ts)
- Ghi tập đang xem và vị trí cho HLS phát trong player của StreamFlow. Với embed, giữ tập đã chọn và chỉ lưu vị trí khi nguồn cung cấp sự kiện phát ổn định. Giữ mục đã lưu khi một tập tạm thời mất nguồn và hiển thị trạng thái tương ứng. [Player KKPhim](../frontend/apps/web/src/components/kkphim-episode-player.tsx)

**Nghiệm thu.** Cùng tài khoản mở trên thiết bị khác thấy phim và tập đã lưu. Đổi thứ tự máy chủ hoặc thay URL vẫn tìm được tập đã ánh xạ. Hai tài khoản có dữ liệu riêng. Kiểm thử lại thư viện nội dung StreamFlow.

### P2.2 — Thông báo trong ứng dụng cho creator

**Trạng thái ngày 2026-11-26.** Đã triển khai thông báo duyệt/từ chối trong giao dịch review và thông báo xuất bản khi worker xác nhận HLS đã xuất bản. API chỉ trả dữ liệu của tài khoản đang đăng nhập; chủ bản gửi có thể đánh dấu đã đọc. Khóa sự kiện duy nhất chống trùng khi thao tác được retry. API integration (7 ca), web (143 ca), typecheck và browser demo flow upload → từ chối → sửa → duyệt/xuất bản đều pass. Migration `0013` cần được áp dụng trước khi deploy. Xem [báo cáo kiểm chứng](experiments/017-creator-notifications.md).

- Tạo thông báo sau khi ghi quyết định duyệt hoặc từ chối thành công. Tạo thông báo xuất bản ở bước xác nhận đã xuất bản. Dùng khóa chống trùng theo nội dung, phiên bản gửi và loại thông báo. Thêm danh sách đã đọc/chưa đọc trong “My uploads” với liên kết đến bản gửi. [Luồng kiểm duyệt và xuất bản](../backend/packages/database/src/review-repository.ts) · [Luồng creator](../README.md#creator-uploads-and-review)

**Nghiệm thu.** Chạy lại job không tạo thông báo trùng, duyệt thành công chưa phát thông báo xuất bản khi HLS vẫn đang xử lý, và lý do từ chối chỉ xuất hiện cho chủ nội dung hoặc người có quyền kiểm duyệt.

### P2.3 — Thống kê nội dung cho creator

**Trạng thái ngày 2026-11-29.** Đã nghiệm thu local API riêng tư, projection và giao diện My uploads cho số phiên phát bắt đầu trong 7/30 ngày UTC; có mốc bắt đầu thu thập và cảnh báo kỳ thiếu dữ liệu. Đã sửa dọn dữ liệu hết cửa sổ, chống tính lại sự kiện tương lai qua consumer group khác và tràn số đếm int32. Bộ kiểm chứng gồm database/migration, HTTP, consumer và luồng browser đối chiếu API với bảng, xóa nội dung, đổi tài khoản. Browser demo không chạy analytics nên chỉ kiểm chứng bảng số 0; số đếm khác 0 được kiểm chứng riêng ở database/consumer. Migration `0014` cần chạy trước API/consumer mới và phải dừng consumer cũ trước khi kích hoạt projection. Chỉ số là **phiên phát được tạo**, khác với lượt phát thực tế đã xác nhận của discovery; chưa mở thời gian xem. Xem [báo cáo](experiments/018-creator-analytics-and-local-release.md) và [quy trình migration/rollback](runbooks/expansion-release.md#future-deployment-apply-migrations-before-new-binaries).

**Bổ sung ngày 2026-12-21.** Đã triển khai ghi nhận **Watch Time thực tế** (wall-clock ms khi trình phát đang phát, loại trừ pause/buffering/seeking, giới hạn server theo `elapsed_ms + 5s` và `120s`, mốc bắt đầu riêng `creator_watch_time`, migration `0017`) và hiển thị cột 7/30 ngày trong Creator Analytics; chưa có dữ liệu người dùng thật. Xem [báo cáo](experiments/032-creator-watch-time.md).

**Phụ thuộc.** Tận dụng dữ liệu P1.1. Có thể triển khai độc lập với thông báo.

- Hiển thị lượt bắt đầu phát theo kỳ 7 và 30 ngày cho nội dung thuộc tài khoản creator. Giữ dữ liệu tổng hợp đủ 30 ngày và ghi rõ phạm vi lượt phát, ngày bắt đầu thu thập và kỳ còn thiếu dữ liệu. Định nghĩa thời gian xem theo khoảng trình phát thực sự đang phát trước khi mở chỉ số này. Hiện consumer cộng vị trí tuyệt đối từ mỗi lần lưu tiến độ, nên cần ghi chỉ số mới theo phiên và kiểm chứng với tua, tạm dừng, đổi tốc độ và retry. [Payload tiến độ](../backend/packages/database/src/playback-repository.ts) · [Phép tổng hợp hiện có](../backend/packages/database/src/queries.ts)

**Nghiệm thu.** Lượt phát khớp bộ sự kiện kiểm thử và creator chỉ đọc được số liệu nội dung mình sở hữu. Nếu đưa thời gian xem vào giao diện, số liệu mới phải khớp các phiên mẫu và có ngày bắt đầu đo riêng.

### P2.4 — Tăng năng lực ở phần chạm giới hạn

| Tín hiệu từ P0 | Việc làm trước | Cách xác nhận |
| --- | --- | --- |
| PostgreSQL chờ kết nối, khóa hoặc ghi chậm khi lưu tiến độ | Đo thời gian chờ và phân tích truy vấn. Điều chỉnh ngân sách kết nối trên toàn bộ replica, rồi tối ưu giao dịch gây chờ | Lặp lại tải P0.3. p95 giảm và tiến độ vẫn đúng khi tua, gửi lại hoặc dùng nhiều thiết bị |
| API chạm CPU trước PostgreSQL | Tinh chỉnh HPA API và ghi số replica thực tế trong bài test | Tải duy trì đạt mục tiêu p95/5xx, PostgreSQL còn dung lượng kết nối trong lúc tăng pod |
| Outbox hoặc Kafka lag tăng dù API đáp ứng mục tiêu | Đo riêng relay và consumer. Chọn tăng relay, tối ưu consumer hoặc điều chỉnh partition theo phần giới hạn | Tốc độ xử lý đủ cho lưu lượng đầu vào, backlog giảm sau đỉnh và phép tổng hợp vẫn khử trùng lặp |
| `media_tasks` có thời gian chờ dài | Đo tuổi job, CPU và dung lượng tạm. Thử tăng media worker trước khi tự động tăng theo độ dài hoặc tuổi hàng chờ | Thời gian chờ giảm, thời gian xử lý và tỷ lệ lỗi ổn định, upload và phát công khai vẫn đạt mục tiêu |
| Cache CDN thấp hoặc thời gian mở video cao | Kiểm tra cache theo manifest và segment, độ trễ origin và quy trình purge khi gỡ nội dung | Tỷ lệ byte phục vụ từ cache hoặc thời gian mở video cải thiện. Test gỡ nội dung xác nhận CDN đã cập nhật |
| Tìm kiếm chậm khi danh mục tăng | Đo kế hoạch truy vấn và số ID nghệ sĩ trả về. Tối ưu truy vấn trong PostgreSQL trước khi đánh giá search engine riêng | p95 truy vấn cải thiện trên tập dữ liệu lớn và kết quả tìm kiếm vẫn đúng |

[HPA API](../infra/kubernetes/hpa.yaml) · [Kubernetes worker](../infra/kubernetes/workers-deployment.yaml) · [Catalog repository](../backend/packages/database/src/catalog-repository.ts) · [Runbook gỡ nội dung](runbooks/user-media-moderation.md)

## P3 — Mở rộng phạm vi theo nhu cầu đã xác nhận

| Hướng | Tín hiệu để đưa lên roadmap triển khai |
| --- | --- |
| Subscription và thanh toán | Đã xác định nội dung hoặc quyền lợi trả phí, có nhu cầu từ người dùng và có phương án xử lý cấp quyền, hoàn tiền, webhook lặp |
| Ứng dụng native và offline | Có nhu cầu thiết bị hoặc tải ngoại tuyến mà bản web hiện tại chưa đáp ứng, kèm phạm vi nội dung được tải |
| Livestream | Có đối tượng phát cụ thể và yêu cầu về độ trễ, khôi phục luồng, kiểm duyệt và chi phí theo giờ phát |
| DRM | Có yêu cầu bảo vệ nội dung từ bên cấp quyền và danh sách trình duyệt, thiết bị phải hỗ trợ |
| Đa vùng | Phép đo cho thấy cần giảm độ trễ theo khu vực hoặc mục tiêu phục hồi yêu cầu vùng dự phòng |

## Lịch thực hiện đề xuất

1. **Tuần 1–2.** Kiểm tra số liệu, chạy baseline và điều chỉnh Event Relay. Thiết kế projection 7 ngày lúc đã có số liệu baseline đầu tiên.
2. **Tuần 3–4.** Chạy lại bài test tải, hoàn thiện API và trang chủ “Đang thịnh hành”, sau đó bật thử khi xác nhận độ trễ dữ liệu. Bắt đầu thu baseline tương tác.
3. **Tuần 5–6.** Hoàn thiện và thử “Gợi ý cho bạn”. Dùng báo cáo tải và tín hiệu sử dụng để chọn KKPhim hoặc Creator Studio cho đợt tiếp theo. Nếu giới hạn hạ tầng đang ảnh hưởng mục tiêu phát, xử lý phần tương ứng trong P2.4 trước khi tăng lưu lượng.
