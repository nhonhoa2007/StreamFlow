# StreamFlow — Advanced Backend & Distributed Systems Lab

StreamFlow is a Video on Demand (VOD) and media streaming platform built as an engineering laboratory for **Backend Engineering, Distributed Systems, High Performance, and Reliability (SRE)** using end-to-end TypeScript.

For the full 24-week engineering curriculum, see [StreamFlow Advanced Roadmap](./StreamFlow_Advanced_Roadmap%20(3).md).

For current product progress, use the [expansion roadmap](docs/streamflow-expansion-roadmap.md) and [local acceptance/release procedure](docs/runbooks/expansion-release.md). This iteration is local only; remote deployment and a real-user recommendation experiment remain future work.

---

## 3-Minute Executive Overview

- **Architecture:** Modular Monolith using `pnpm` workspaces and Turborepo. Core modules communicate via typed interfaces; CPU-heavy and asynchronous tasks run as independent services (BullMQ, Kafka).
- **Core Invariants:**
  - **Zero Dual-Write Hazard:** Domain operations write business state and outbox events in a single PostgreSQL ACID transaction. The asynchronous **Event Relay** guarantees at-least-once delivery to Kafka.
  - **Thundering Herd Immunity:** Cache misses under concurrency are coalesced via **Singleflight in-flight promise deduplication**: 100 simultaneous misses trigger exactly 1 database query.
  - **High Availability & Fail-Open:** All cache operations fail-open gracefully to PostgreSQL during Redis outages with 0 HTTP 500 errors. NGINX L7 proxy provides passive failover across stateless replicas.
- **Kubernetes Deployment Configuration:** Manifests define `maxSurge: 1, maxUnavailable: 0`, separate readiness/liveness probes and HPA. Actual cluster scaling and rollout acceptance remain to be verified.
- **Measured Local Load:** 1,000 simulated viewers sustained for 60 minutes on an isolated local Stage B stack. See [P0 capacity experiment and limitations](./docs/experiments/014-p0-staging-capacity.md). The 10,000-viewer / 3 Mbps scenario is a capacity model, not a measured result (30 Gbps raw peak, or 1.5 Gbps origin under the assumed 95% CDN byte cache hit rate).

---

## 1. Architecture Overview (Milestones 01–12)

StreamFlow is structured as a **Modular Monolith** using `pnpm` workspaces and `Turborepo`:

```text
StreamFlow/
├── backend/
│   ├── apps/
│   │   ├── api/                    # NestJS 11 + Fastify adapter (Port 3000)
│   │   ├── media-worker/           # [M05+] FFmpeg & BullMQ worker
│   │   ├── event-relay/            # [M09+] Transactional Outbox to Kafka
│   │   └── analytics-consumer/     # [M09+] Kafka consumer projections
│   └── packages/
│       ├── config/                 # Fail-fast Zod environment configuration
│       ├── database/               # Drizzle ORM schema, migrations, connection pool
│       ├── logger/                 # Pino structured JSON logging with request ID
│       └── testing/                # [Later] Test fixtures & shared helpers
├── frontend/
│   └── apps/
│       └── web/                    # Next.js 15 App Router web client (Port 3001)
├── shared/
│   └── contracts/                  # Shared Zod schemas & DTOs (Single source of truth)
├── infra/
│   ├── compose/                    # Docker Compose local infrastructure
│   ├── nginx/                      # [M08+] Reverse proxy & load balancing
│   ├── kubernetes/                 # [M11+] Helm / K8s manifests
│   ├── monitoring/                 # [M10+] Prometheus / Grafana / Loki / Tempo
│   └── terraform/                  # [M12+] Infrastructure as Code
└── docs/                           # Architecture diagrams, ADRs, and experiment logs
```

---

## 10-Minute Engineering Deep Dive

### 1. Dual-Write Elimination: The Transactional Outbox Pattern
When a user begins playback (`POST /v1/playback/:id/start`), updating relational state in PostgreSQL and publishing a notification to Apache Kafka directly introduces the classic **dual-write hazard**. If the network to Kafka fails after database commit, the event is permanently lost.
- **StreamFlow's Solution:** The API commits both the `playback_sessions` row and an `outbox_events` record inside a single PostgreSQL ACID transaction.
- **Autonomous Event Relay (`backend/apps/event-relay`):** An independent worker daemon continuously claims pending outbox rows using non-blocking row-level locks (`SELECT ... FOR UPDATE SKIP LOCKED`), batches them to Kafka with `aggregateId` (`mediaId`) partition keys, and marks them `PUBLISHED`.
- **Idempotent Projections (`backend/apps/analytics-consumer`):** The consumer group processes messages and atomically inserts into an inbox table (`processed_events (event_id, consumer_group)`). If a consumer crashes before committing its Kafka partition offset, redelivered events conflict on the inbox key and skip projection increments, achieving **exact-once business semantics**.
- Detailed specification: [ADR-009](./docs/adr/009-transactional-outbox-and-event-streaming.md) & [Outbox Sequence Diagram](./docs/architecture/outbox-sequence.md).

### 2. Cache Stampede & Thundering Herd Defense (Singleflight + Jitter)
When a hot media item expires from Redis, hundreds of simultaneous requests can hit PostgreSQL at once.
- **Singleflight Promise Coalescing:** Implemented in `@streamflow/cache`. When a cache miss occurs, the first request creates an in-memory Promise stored in an active flight map. All 99 concurrent requests await the identical Promise. Exactly **1 SQL query** executes against PostgreSQL, and all 100 requests return identical cached data simultaneously.
- **TTL with Jitter:** All cache writes add a pseudo-random jitter factor of $\pm 15\%$ (51–69 seconds on a 60-second base TTL), breaking synchronized mass expiration cycles.
- **Fail-Open Resilience:** If Redis crashes or experiences network failure, all cache methods catch the error transparently and fall back directly to PostgreSQL with 0 HTTP 500 errors.
- Detailed specification: [ADR-006](./docs/adr/006-cache-aside-and-stampede-mitigation.md) & [Experiment 006](./docs/experiments/006-cache-aside-and-stampede.md).

### 3. Asynchronous Adaptive Bitrate (ABR) Video Pipeline
- **Memory Isolation:** Uploads bypass the Node.js API process completely via direct-to-storage presigned S3 URLs (`POST /v1/admin/uploads/init`), keeping API heap memory flat (<50MB) during multi-gigabyte uploads.
- **Transcode Worker Separation (`backend/apps/media-worker`):** CPU-intensive FFmpeg transcoding is completely decoupled from the Fastify HTTP event loop into a BullMQ-backed consumer pool.
- **Deterministic Deduplication:** Job IDs are derived deterministically: `transcode_${mediaId}_${sourceAssetId}_${profileVersion}`. Concurrent or repeated upload completions enqueue exactly 1 worker execution.
- **Atomic Staging & Poison Quarantine:** Transcodes are generated into a private staging directory (`tmp_${jobId}`), verified for segment and playlist non-zero byte completeness, and atomically promoted to `READY`. Corrupted video headers throw `UnrecoverableError` and quarantine immediately without wasting retry attempts.
- Detailed specification: [ADR-005](./docs/adr/005-hls-adaptive-streaming-architecture.md) & [ADR-007](./docs/adr/007-job-idempotency-and-retry-strategy.md).

### 4. Stateless Multi-Replica API & NGINX L7 Failover
- **True Statelessness:** API replicas hold zero in-memory session or user state. JWT access tokens verify statelessly across any replica; refresh tokens and revocations reside in PostgreSQL; catalog cache resides in Redis.
- **Passive Failover:** The NGINX gateway uses `proxy_next_upstream error timeout http_502 http_503;` to retry eligible requests on another replica. Retry behavior depends on request type and failure timing; the configuration does not establish a production availability guarantee.
- **Connection Reuse:** HTTP/1.1 `keepalive 32` upstream connection pooling eliminates TCP three-way handshake latency between NGINX and the API cluster.
- Detailed specification: [ADR-008](./docs/adr/008-nginx-reverse-proxy-and-stateless-failover.md) & [Deployment Architecture](./docs/architecture/deployment.md).

### 5. Cloud-Native Kubernetes Scaling & Disaster Recovery
- **Autoscaling Configuration:** The HPA targets 70% CPU with a range of 2–10 API pods. The existing scaling experiment simulates that policy; real cluster evidence is still required.
- **Rolling Update Configuration:** Pods define `maxSurge: 1, maxUnavailable: 0` with HTTP `/health/live` and `/health/ready` probes. Verify readiness isolation and rollout/rollback on the chosen cluster.
- **Disaster Recovery Objectives:** RPO < 1 hour and RTO < 30 minutes are targets. `scripts/dr-backup-restore-drill.mjs` verifies an isolated logical database restore; backup scheduling, WAL delivery, off-site copies and representative object-store recovery need deployment verification.
- Detailed specification: [ADR-011](./docs/adr/011-kubernetes-adoption-tradeoffs.md) & [Disaster Recovery Runbook](./docs/runbooks/disaster-recovery-and-backup.md).

---

## 2. Quickstart (From Clean Checkout)

### Prerequisites
- Node.js >= 22 (tested on Node v22/v26)
- pnpm >= 10 (`corepack enable pnpm` or `npm install -g pnpm`)
- Docker & Docker Compose

### Step 1: Install Dependencies
```bash
pnpm install
```

### Step 2: Initialize Database & Seed Sample Media
```bash
make init
```
This command starts PostgreSQL 16 via Docker Compose, waits for its healthcheck (`pg_isready`), executes Drizzle migrations, and seeds 10 metadata-only drafts (5 audio, 5 video).

### Step 3: Run Development Servers
```bash
make dev
```
Runs both **API (http://127.0.0.1:3000)** and **Web (http://127.0.0.1:3001)** concurrently via Turborepo.

### Playable local demo

Run `make demo` with Docker Compose, curl, FFmpeg (with libx264 and libmp3lame), and FFprobe installed. The command starts an isolated PostgreSQL, Redis, and MinIO project, builds and runs the API and media worker, and starts the web app at [127.0.0.1:13001](http://127.0.0.1:13001). It generates two short samples, uploads them to the private bucket, approves them through the review API, and verifies both published HLS playlists.

The demo binds to loopback on ports `13000`, `13001`, `15432`, `16379`, and `19000`. Free these ports if a service reports an address conflict. Press Ctrl-C to stop the application processes and run `make demo-down` to stop the containers. Subsequent runs reuse the demo volumes and samples. The public demo bucket is readable on the loopback interface. The private bucket stores the original uploads and review assets. To sign in to Studio, launch with `STREAMFLOW_DEMO_ADMIN_PASSWORD` set to a local test password and use `demo-admin@streamflow.test`.

The first run builds the demo storage image from pinned MinIO and `mc` source releases. Docker needs access to its base images and the Go module proxy for this build. [MinIO source release](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z)

### Creator uploads and review

Sign in and open **My uploads** to submit an audio or video file. The upload form shows the server's file size limits. Open a processed submission to preview it privately. Administrators use **Review queue** to approve or reject it. Owners can edit and resubmit a rejected upload. Approval schedules publication of HLS derivatives to the public bucket.

Provision two distinct buckets before deploying this flow. Allow browser PUT requests from the web origin on the private bucket and anonymous playback reads on the public bucket. Set `STORAGE_PUBLIC_ENDPOINT` if browsers use a different S3 endpoint from the API, and set `STORAGE_PUBLIC_URL` for the public CDN. Use the Cloudflare purge settings when the public domain caches media.

The moderation migration preserves legacy metadata and library relations. Previously published rows require a verified private upload and review. Inventory existing public objects and CDN URLs before rollout so the operator can decide which objects to migrate or remove.

See the [moderation runbook](docs/runbooks/user-media-moderation.md) for local setup, storage permissions, and task recovery.

**My uploads** also displays private approval/rejection/publication notifications and creator statistics for signed-in playback-session starts over seven and thirty UTC dates. The statistics show when collection began and flag incomplete windows; they do not measure watch time or confirmed discovery conversions. Apply migrations through `0014` before running the matching API/worker/consumer. Follow the [release cutover procedure](docs/runbooks/expansion-release.md#future-deployment-apply-migrations-before-new-binaries) to pause old consumers before projection activation.

### Homepage discovery

The homepage shows **Trending now** for public, playable StreamFlow media ranked by authenticated playback-session starts across today and the preceding six UTC dates. When no ranking data exists or eligible playback events remain unconsumed longer than `TRENDING_MAX_LAG_SECONDS` (default `60`), it shows **Recently published** instead. KKPhim titles are outside this ranking. Set `TRENDING_ENABLED=false` on the API to hide discovery for guests and accounts.

Run database migration `0010` before starting the updated API and analytics consumer. Collection begins at migration time; old events are not backfilled. The normal Kafka, Event Relay and analytics consumer services populate the ranking. The local demo runs without that pipeline and exercises the recent-publication fallback.

Rail impressions, selections and authenticated native playback confirmations are separate, idempotent counters. Administrators can read their seven-date totals at `GET /v1/admin/discovery/metrics`. See the [discovery runbook](docs/runbooks/homepage-discovery.md) for configuration, verification and rollback.

Authenticated accounts can also receive **For you** recommendations from classification labels in their recent viewing history and favorites. The pilot is off by default: apply migrations through `0015`, then set `RECOMMENDATIONS_ENABLED=true`, `RECOMMENDATIONS_ROLLOUT_PERCENT=10`, and freeze `RECOMMENDATIONS_EXPERIMENT_VERSION` for the comparison period. Other accounts use ordinary discovery; accounts without useful signals or matches also get the trending/recent fallback. Requests and conversions by cohort are available at `GET /v1/admin/discovery/recommendations/metrics`; aggregate-only D+7 cohorts are available at `GET /v1/admin/discovery/recommendations/retention`. The local measurement validates synthetic UTC semantics only; a real-user baseline needs a completed observation period. See the [recommendation pilot runbook](docs/runbooks/homepage-recommendations.md).

### KKPhim Movies

Open [Phim KKPhim](http://localhost:3001/kkphim) from the navigation or the home page to browse newly updated movies, search by title, and open movie details with server/episode selection. Posters, metadata, and playback links come from KKPhim through the StreamFlow API. The episode player uses HLS, with the provider's embedded player available as a fallback when supplied.

The default upstream is `https://phimapi.com`; no API key or movie import is required. The API server needs outbound HTTPS access to that host, and viewers need access to the image and streaming hosts returned by the provider. Optional backend settings:

```dotenv
KKPHIM_API_BASE_URL=https://phimapi.com
KKPHIM_TIMEOUT_MS=10000
```

KKPhim metadata uses the existing Redis cache and singleflight behavior. Upstream failures show retryable errors. Authenticated accounts can save KKPhim movies from their details page and find them in **Your library**. Saved provider IDs and episode progress use a separate store from local favorites, playlists, and playback history. Apply migration `0012` with `pnpm --filter @streamflow/database db:migrate` before deploying the updated API. Native HLS playback resumes by provider episode slug across server and stream URL changes; embedded playback keeps the selected episode but does not report a position. A temporarily unavailable episode does not remove its saved movie.

Run the live browser check with `STREAMFLOW_KKPHIM_LIVE=1 pnpm --filter @streamflow/web exec playwright test kkphim-live.e2e.ts`. Set `STREAMFLOW_KKPHIM_LIVE_SLUG` to a title with two servers and both HLS and embed URLs when the default title changes upstream.

---

## 3. Infrastructure & Storage Commands

StreamFlow separates the database from optional object storage:

| Command | Action |
|---|---|
| `make up` | Starts **only** PostgreSQL 16 container (`127.0.0.1:5432`) |
| `make up-storage` | Starts PostgreSQL + **MinIO** local S3 emulation (`127.0.0.1:9000` / Console `9001`) with automatic bucket creation |
| `make down` | Stops all local containers |

> **Note on Cloudflare R2:** StreamFlow supports Cloudflare R2 as an S3-compatible object-storage provider. Configure R2 credentials in `.env` without modifying backend code. The recorded acceptance work is local; it does not verify a production or cloud-staging R2 deployment.

---

## 4. Key Endpoints

### Swagger / OpenAPI

With the API running, open [Swagger UI](http://localhost:3000/docs) to browse and
try the endpoints. Download [OpenAPI JSON](http://localhost:3000/docs-json) for
Postman or other OpenAPI tools. Adjust the port if `PORT` is not `3000`.

Swagger is enabled by default in development/test and disabled in production.
Set `ENABLE_SWAGGER=true` or `ENABLE_SWAGGER=false` to override this, then restart
the API. Disabling Swagger removes the UI, its assets, and the JSON route. When
enabled, the documentation itself is accessible without login.

To try protected endpoints:

1. Execute `POST /v1/auth/login` (or register) in Swagger with your credentials.
2. Copy `accessToken` from the response, click **Authorize**, and paste the token
   into the **bearer** field, without the `Bearer ` prefix.
3. Call the protected endpoint. Admin operations require an account with the
   `ADMIN` role.

Login/register also set the HttpOnly `refresh_token` cookie. On the same API
origin, the browser sends it automatically to refresh/logout; do not paste it
into the cookie authorization field. After refreshing, replace the bearer token
in **Authorize**. In production the refresh cookie requires HTTPS. Swagger does
not persist the bearer token across page reloads.

The documented request/response shapes reuse `shared/contracts` Zod schemas.
Cross-field refinements (such as matching upload MIME type and media type),
ownership checks, and runtime quotas are still enforced by the API. Private
preview issuance returns expiring capability URLs for GET/HEAD playback; its
wildcard streaming transport is omitted from Swagger.

### Public & Catalog Endpoints
- **Web App:** [http://localhost:3001](http://localhost:3001) (Catalog with Keyset pagination & Auth modal)
- **API Catalog (Keyset Cursor):** `GET http://localhost:3000/v1/media?limit=20&cursor=...`
- **Media Detail (with Album & Artists):** `GET http://localhost:3000/v1/media/:id`
- **Search:** `GET http://localhost:3000/v1/search?q=query`
- **KKPhim Latest Movies:** `GET http://localhost:3000/v1/kkphim/movies?page=1`
- **KKPhim Search:** `GET http://localhost:3000/v1/kkphim/search?q=query&page=1`
- **KKPhim Details & Episodes:** `GET http://localhost:3000/v1/kkphim/movies/:slug`
- **Saved KKPhim Movies:** `GET`, `PUT`, and `DELETE http://localhost:3000/v1/library/kkphim/movies[/:movieId]`
- **Start KKPhim Episode:** `POST http://localhost:3000/v1/library/kkphim/movies/:movieId/playback`
- **KKPhim Episode Progress:** `PUT http://localhost:3000/v1/library/kkphim/playback-sessions/:sessionId/progress`
- **Liveness Probe:** `GET http://localhost:3000/health/live` (Process uptime, no DB dependency)
- **Readiness Probe:** `GET http://localhost:3000/health/ready` (Verifies database pool connectivity; returns 503 if DB is down)
- **Event Loop Experiment (Dev Only):** `GET http://localhost:3000/test/cpu-block` (Demonstrates single-threaded starvation)

### Authentication Endpoints (`/v1/auth`)
- **Register:** `POST http://localhost:3000/v1/auth/register` (Argon2id hashing, sets HttpOnly refresh cookie)
- **Login:** `POST http://localhost:3000/v1/auth/login` (Rate-limited, sets HttpOnly refresh cookie)
- **Token Rotation:** `POST http://localhost:3000/v1/auth/refresh` (Rotates token; revokes all sessions on reuse detection)
- **Logout:** `POST http://localhost:3000/v1/auth/logout` (Revokes session and clears cookie)
- **Current User Profile:** `GET http://localhost:3000/v1/auth/me` (Protected by `AuthGuard`, requires Bearer token)

### Library, Playlists & Playback Telemetry (`/v1/library`, `/v1/playlists`, `/v1/playback`)
- **Favorites:** `POST` / `DELETE http://localhost:3000/v1/media/:id/favorite` (Idempotent)
- **User Library:** `GET http://localhost:3000/v1/library/favorites`, `GET http://localhost:3000/v1/library/continue` & `GET http://localhost:3000/v1/library/history`
- **Playlists CRUD:** `POST` / `GET` / `PATCH` / `DELETE http://localhost:3000/v1/playlists` and `GET http://localhost:3000/v1/playlists/:id`
- **Playlist Items:** `POST` / `DELETE http://localhost:3000/v1/playlists/:id/items`
- **Atomic Reorder (OCC):** `PATCH http://localhost:3000/v1/playlists/:id/items/reorder` (Requires `expectedVersion`)
- **Start Playback:** `POST http://localhost:3000/v1/playback/:id/start` (Returns session and resume position)
- **Playback Manifest (HLS ABR):** `GET http://localhost:3000/v1/playback/:id/manifest` (Returns master playlist URL and renditions)
- **Playback Thumbnail:** `GET http://localhost:3000/v1/playback/:id/thumbnail`
- **Progress Telemetry:** `PUT http://localhost:3000/v1/playback/sessions/:id/progress` (Monotonic sequence protection)

### Administrative Endpoints (`/v1/admin/*`, protected by `@Roles('ADMIN')`)
- **Direct Upload Init:** `POST http://localhost:3000/v1/admin/uploads/init` (Allocates object key, signs PUT URL)
- **Direct Upload Complete:** `POST http://localhost:3000/v1/admin/uploads/:id/complete` (S3 HeadObject verification, idempotent)
- **Upload Session Detail:** `GET http://localhost:3000/v1/admin/uploads/:id`
- **Expired Sessions Cleanup:** `POST http://localhost:3000/v1/admin/uploads/cleanup`
- **Create Media Draft:** `POST http://localhost:3000/v1/admin/media`
- **List All Media (Drafts + Ready):** `GET http://localhost:3000/v1/admin/media`
- **Publish / Update:** `PATCH http://localhost:3000/v1/admin/media/:id`
- **Delete:** `DELETE http://localhost:3000/v1/admin/media/:id`
- **Trigger Transcode:** `POST http://localhost:3000/v1/admin/media/:id/transcode` (BullMQ idempotent enqueue)
- **Transcode Job Detail:** `GET http://localhost:3000/v1/admin/transcode-jobs/:id`
- **Media Transcode Jobs:** `GET http://localhost:3000/v1/admin/media/:id/transcode-jobs`

---

## 5. Verification & Testing

```bash
# Code formatting, linting & import sorting via Biome
pnpm check

# Fix Biome issues automatically
pnpm check:fix

# TypeScript strict type checking
pnpm typecheck

# Run unit and integration tests (against real PostgreSQL)
pnpm test --concurrency=1 -- --maxWorkers=3

# Build all applications and packages
pnpm build

# Check repository documentation and infrastructure layout
node --test scripts/acceptance.test.mjs

# Install Chromium and run acceptance tests against the isolated demo stack
pnpm --filter @streamflow/web exec playwright install chromium
pnpm --filter @streamflow/web test:e2e

# Seed 10,000 synthetic records for SQL benchmark
pnpm --filter @streamflow/database db:seed-10k

# Run Keyset Cursor vs. OFFSET benchmark
node scripts/perf/run-pagination-benchmark.mjs

# Run Concurrency OCC & Monotonic Telemetry experiment
node scripts/perf/run-concurrency-experiment.mjs

# Run Direct Upload Memory Isolation experiment
node scripts/perf/run-upload-memory-experiment.mjs

# Run HLS Transcoding & ABR experiment
node scripts/perf/run-transcode-experiment.mjs

# Run Redis Cache-Aside & Stampede benchmark
node scripts/perf/run-cache-benchmark.mjs

# Run BullMQ Robust Transcode Queue experiment
node scripts/perf/run-transcode-queue-experiment.mjs

# Run NGINX Stateless Failover experiment
node scripts/perf/run-nginx-failover-experiment.mjs

# Run Transactional Outbox & Kafka experiment
node scripts/perf/run-outbox-kafka-experiment.mjs

# Run Chaos Resiliency & Observability experiment
node scripts/perf/run-chaos-resiliency-experiment.mjs

# Simulate Kubernetes Autoscaling & Rolling Update policy (no cluster)
node scripts/perf/run-k8s-scaling-experiment.mjs

# Run Capstone Capacity & Security experiment
node scripts/perf/run-capstone-capacity-experiment.mjs

# Run Disaster Recovery Backup & Restoration drill
node scripts/dr-backup-restore-drill.mjs
```

---

## 6. Architecture Documentation & Experiments

- [C4 System Context Diagram](./docs/architecture/context.md)
- [C4 Container Diagram](./docs/architecture/container.md)
- [C4 Deployment Diagram (Stage B Multi-Replica)](./docs/architecture/deployment.md)
- [Capacity Planning & Bandwidth Cost Model](./docs/architecture/capacity-planning-and-cost.md)
- [Transactional Outbox & Event-Driven Analytics Sequence](./docs/architecture/outbox-sequence.md)
- [STRIDE Threat Model & Security Hardening Architecture](./docs/security/threat-model-and-hardening.md)
- [Runbook: Deployment, Rolling Restart & Rollback](./docs/runbooks/deployment-and-rollback.md)
- [Runbook: Incident Response & Golden Signals Triage](./docs/runbooks/incident-response.md)
- [Runbook: Database Disaster Recovery & Backup Restoration](./docs/runbooks/disaster-recovery-and-backup.md)
- [ADR-001: Modular Monolith Architecture](./docs/adr/001-modular-monolith.md)
- [ADR-002: Token & Session Management Strategy](./docs/adr/002-token-and-session-strategy.md)
- [ADR-003: Concurrency Control Strategy: Optimistic Locking & Monotonic Sequences](./docs/adr/003-concurrency-control-strategy.md)
- [ADR-004: Direct-to-Storage Media Upload Architecture](./docs/adr/004-direct-object-storage-architecture.md)
- [ADR-005: HLS Adaptive Streaming Architecture & Origin Decoupling](./docs/adr/005-hls-adaptive-streaming-architecture.md)
- [ADR-006: Redis Cache-Aside Strategy & Stampede Mitigation](./docs/adr/006-cache-aside-and-stampede-mitigation.md)
- [ADR-007: BullMQ Asynchronous Processing, Idempotency & Retry Strategy](./docs/adr/007-job-idempotency-and-retry-strategy.md)
- [ADR-008: NGINX Reverse Proxy, Stateless Architecture & Passive Failover](./docs/adr/008-nginx-reverse-proxy-and-stateless-failover.md)
- [ADR-009: Transactional Outbox Pattern, Kafka Event Streaming & Idempotent Projections](./docs/adr/009-transactional-outbox-and-event-streaming.md)
- [ADR-010: Observability Strategy, Service Level Objectives (SLOs) & Chaos Engineering](./docs/adr/010-observability-slo-and-chaos-engineering.md)
- [ADR-011: Kubernetes Adoption Tradeoffs & Runtime Topology](./docs/adr/011-kubernetes-adoption-tradeoffs.md)
- [ADR-012: Capstone Architecture Evolution & System Retrospective](./docs/adr/012-capstone-architecture-evolution.md)
- [Postmortem 001: Redis Cache Outage & Fail-Open Degradation](./docs/postmortems/001-redis-outage-cache-degradation.md)
- [Postmortem 002: Media Worker Failure & Queue Backlog Draining](./docs/postmortems/002-transcode-worker-backlog-and-recovery.md)
- [Postmortem 003: Database Saturation & Readiness Probe Load Shedding](./docs/postmortems/003-database-saturation-and-readiness-tripping.md)
- [Experiment 001: Event Loop Starvation & Healthcheck Semantics](./docs/experiments/001-event-loop-and-healthchecks.md)
- [Experiment 002: Keyset (Cursor) Pagination vs. OFFSET Benchmark (10,000 Records)](./docs/experiments/002-keyset-pagination-benchmark.md)
- [Experiment 003: Concurrency Control (OCC) & Monotonic Playback Telemetry](./docs/experiments/003-concurrency-and-telemetry.md)
- [Experiment 004: Direct-to-Storage Upload & Process Memory Isolation](./docs/experiments/004-direct-upload-memory.md)
- [Experiment 005: Video Transcoding Performance & Adaptive Bitrate (ABR) Switching](./docs/experiments/005-hls-transcoding-and-abr.md)
- [Experiment 006: Redis Cache-Aside, Stampede Defense & Fail-Open Resilience](./docs/experiments/006-cache-aside-and-stampede.md)
- [Experiment 007: BullMQ, Robust Transcode Jobs & Idempotency Defense](./docs/experiments/007-robust-transcode-jobs.md)
- [Experiment 008: NGINX Load Balancing, Stateless Failover & Zero-Downtime Resilience](./docs/experiments/008-nginx-stateless-failover.md)
- [Experiment 009: Transactional Outbox, Kafka Streaming & Idempotent Projections](./docs/experiments/009-transactional-outbox-and-kafka.md)
- [Experiment 010: Chaos Engineering, Resilience Under Outages & Log Redaction](./docs/experiments/010-chaos-and-observability.md)
- [Experiment 011: Kubernetes Horizontal Pod Autoscaler (HPA) & Rolling Updates](./docs/experiments/011-kubernetes-hpa-and-rolling-updates.md)
- [Experiment 012: Capstone Capacity Planning, Security Hardening & Disaster Recovery](./docs/experiments/012-capstone-capacity-and-security.md)
