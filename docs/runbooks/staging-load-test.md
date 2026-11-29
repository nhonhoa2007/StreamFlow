# StreamFlow P0 staging load test

Run the benchmark with synthetic accounts and generated media. This runbook uses two API replicas behind NGINX, PostgreSQL, Redis, MinIO, the media worker, Kafka, Event Relay, the analytics consumer and Prometheus. The overlay starts a separate Compose project and publishes its endpoints on loopback. For a capacity result, record both the load generator host and the staging host. [Stage B overlay](../../infra/compose/compose.stage-b.load.yaml)

## Prepare the fixture

Run from the repository root with Docker Compose 2.24.4 or newer, Node.js 22+, FFmpeg and curl. The initial build needs access to image and dependency registries. Use a shell without existing deployment environment variables.

```bash
run_dir=$(mktemp -d /tmp/streamflow-p0.XXXXXX)
cat > "$run_dir/compose.env" <<'EOF'
POSTGRES_PASSWORD=streamflow-stage-db
JWT_SECRET=streamflow-local-stage-playback-benchmark
MINIO_ROOT_USER=streamflow-stage
MINIO_ROOT_PASSWORD=streamflow-stage-storage
STORAGE_ACCESS_KEY_ID=streamflow-stage
STORAGE_SECRET_ACCESS_KEY=streamflow-stage-storage
EOF
stage() {
  docker compose --env-file "$run_dir/compose.env" \
    -f infra/compose/compose.stage-b.yaml \
    -f infra/compose/compose.stage-b.load.yaml "$@"
}
stage config --services
stage up --build --detach --wait --wait-timeout 180
export STREAMFLOW_LOAD_API_URL=http://127.0.0.1:18080
export STREAMFLOW_LOAD_UPLOAD_ORIGIN=http://127.0.0.1:19100
curl --fail --silent --show-error "$STREAMFLOW_LOAD_API_URL/health/ready"
```

Create one synthetic account for the upload job. The first run promotes it in the isolated PostgreSQL database to approve the playback fixture. Reuse the account and a previously published media ID when comparing configurations.

```bash
export STREAMFLOW_LOAD_UPLOAD_EMAIL=load-owner@streamflow.test
export STREAMFLOW_LOAD_UPLOAD_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex") + "Aa1!"')"
node -e 'console.log(JSON.stringify({email: process.env.STREAMFLOW_LOAD_UPLOAD_EMAIL, password: process.env.STREAMFLOW_LOAD_UPLOAD_PASSWORD}))' |
  curl --fail --silent --show-error -o /dev/null -H 'Content-Type: application/json' \
    --data-binary @- "$STREAMFLOW_LOAD_API_URL/v1/auth/register"
stage exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d streamflow \
  -c "UPDATE users SET role = 'ADMIN' WHERE email = 'load-owner@streamflow.test'"

ffmpeg -v error -f lavfi -i testsrc2=size=640x360:rate=25 \
  -t 90 -c:v libx264 -preset ultrafast -pix_fmt yuv420p "$run_dir/fixture.mp4"
node scripts/perf/run-staging-uploads.mjs "$run_dir/fixture.mp4" --publish > "$run_dir/fixture.json"
export STREAMFLOW_LOAD_MEDIA_ID="$(node -p 'require(process.argv[1]).mediaId' "$run_dir/fixture.json")"
```

For a CDN run, configure `STORAGE_PUBLIC_URL` in the Compose environment to the CDN URL including any origin path prefix. Use the same media and rendition in each comparison. Record CDN byte-hit ratio from the provider alongside generator observations. A local MinIO run measures origin requests directly.

The overlay sets `API_RATE_LIMIT_MAX=20000` per API instance so simulated viewers arriving from a single proxy address can reach the application. It also replaces the public edge policy with `client-rate-limit.load.conf`, whose empty zone key explicitly bypasses NGINX admission. This bypass belongs only to this loopback-bound synthetic benchmark. Record both policies with each result. Set `API_RATE_LIMIT_MAX=300` in the Compose environment to measure the direct API default with the same workload. API limiter rejections now return HTTP 429 with `Retry-After` and count as observed errors in the runner report.

### Public gateway admission policy

The base Stage B stack mounts `infra/nginx/client-rate-limit.conf`: a shared NGINX zone limits each actual peer IP to 5 requests/second with a burst of 20. Both API replicas and private preview requests share that client budget, and excess requests return 429. `/nginx-health` remains outside the edge limiter. The API ports are not published; their 20,000 requests/minute/source/replica setting is an aggregate proxy guardrail, not the client policy. The standalone API default remains 300 requests/minute/source/replica.

This NGINX is the first public HTTP hop. It overwrites incoming `X-Forwarded-For` and `X-Real-IP` with the socket peer. The API leaves `trustProxy` disabled, so it cannot be made to select a new limiter key by spoofing a forwarding header. Do not publish API ports or mount the load bypass on a public gateway. If a CDN, load balancer or a different Kubernetes Ingress precedes this gateway, configure and test that edge's own client-IP trust allowlist and admission policy before deployment; this local Stage B verification does not certify those topologies. Multiple people behind one NAT share a budget; choose a different policy only after measuring that requirement. The NGINX shared zone is local to one gateway, not shared between gateway instances.

Run the real NGINX regression (Linux with Docker, loopback clients and two HTTP upstream fixtures):

```bash
RUN_NGINX_RATE_LIMIT_TESTS=1 node --test infra/nginx/nginx.test.mjs infra/nginx/rate-limit.integration.test.mjs
pnpm --filter @streamflow/api exec vitest run test/rate-limit.integration.test.ts --maxWorkers=1
```

The NGINX test validates the production and benchmark mounts, shared upstream budget, independent client IPs, spoofed headers, preview admission and gateway health. It is an admission-policy test, not a media-capacity benchmark. NGINX policy semantics are documented in the [official limit request module reference](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html).

## Measure a baseline and retest

1. Run a small smoke before collecting numbers. Increase viewer counts only after checking the report for errors. The suggested first smoke has two viewers for 30 seconds.

   ```bash
   node scripts/perf/run-staging-load.mjs --mode mixed --viewers 2 \
     --duration-seconds 30 --output "$run_dir/smoke.json"
   ```

2. Use `--mode api` for catalog, manifest and authenticated playback traffic. Use `--mode cdn` with `STREAMFLOW_LOAD_MANIFEST_URL` for HLS-only traffic. Use `--mode mixed` for both. Run each stage separately so a report covers a single target. A suggested ramp is 100, 500 and 1,000 simulated viewers with a 15-minute hold after ramp-up. The duration includes the ramp time. Run a 60-minute hold at the candidate level once the shorter runs stabilize. By default, the runner creates new synthetic accounts for each run. To reuse test users and keep dataset size closer between runs, supply `STREAMFLOW_LOAD_CREDENTIALS_FILE` with distinct test account credentials.

   ```bash
   node scripts/perf/run-staging-load.mjs --mode mixed --viewers 100 \
     --ramp-seconds 30 --duration-seconds 930 --output "$run_dir/mixed-100.json"
   ```

3. Add a concurrent upload workload and capture its elapsed times. Begin with a single uploader and verify that upload quotas and processing time fit the desired rate before increasing it. The following submits one MP4 at a time and leaves the results in the review queue. Run playback in parallel in the same shell, or export the same fixture and upload configuration in a second shell.

   ```bash
   node scripts/perf/run-staging-uploads.mjs "$run_dir/fixture.mp4" \
     --count 4 --interval-seconds 30 > "$run_dir/uploads.jsonl" &
   upload_pid=$!
   node scripts/perf/run-staging-load.mjs --mode mixed --viewers 100 \
     --duration-seconds 150 --output "$run_dir/mixed-100-uploads.json"
   wait "$upload_pid"
   ```

4. Take Kafka lag samples before the run, at steady state, after a burst and after recovery. Inspect lag per partition. During an outage, record the failed observation and resume sampling when the group is available.

   ```bash
   date -u +%FT%TZ
   stage exec -T kafka /opt/kafka/bin/kafka-consumer-groups.sh \
     --bootstrap-server kafka:9092 --describe --group streamflow-analytics-group
   ```

5. In Prometheus at `http://127.0.0.1:19090`, inspect request p95 and 5xx by route, `postgres_client_sessions`, `postgres_max_connections`, `media_tasks_count`, `media_tasks_oldest_age_seconds`, `outbox_events_count` and `outbox_events_oldest_age_seconds`. Each API reports the same database, so use `max` across replicas for the shared series. Read `metrics_collection_success` per replica and collector to detect failed scrapes of individual metrics. Record values during the ramp, hold and drain. The benchmark JSON supplies a client-side latency and error cross-check. For browser playback, record time from Play to first frame and any buffering with a small set of real browser sessions. Compare catalog p95 against the ADR target of 500 ms. [Existing SLOs](../adr/010-observability-slo-and-chaos-engineering.md)

6. Record commit, machine resources, fixture ID and rendition, actual request rates, durations, p95 and 5xx by route, Kafka lag, queue ages and drain times. Compare results before and after adjusting the relay under the same workload. `EVENT_RELAY_MAX_BATCHES_PER_POLL=1` with a 50-event batch and 1,000 ms poll approximates the old pacing while retaining the new claim logic. Use a separate checkout of the preceding revision if comparing the complete implementation. Determine the highest level observed with acceptable p95, stable queue ages and sufficient capacity to drain after a burst.

## Check recovery and migration

The repeatable relay gate can also run independently of the capacity stack. It creates its own PostgreSQL 16 container and a fresh Kafka 3.7.0 KRaft broker on random loopback ports, requires Java plus the PostgreSQL client tools `pg_isready` and `createdb`, and never connects to an existing deployment. Build the relay/consumer first and extract the Kafka runtime from the same pinned image used by Stage B:

```bash
pnpm --filter @streamflow/event-relay... --filter @streamflow/analytics-consumer... build
export DOCKER_HOST="${DOCKER_HOST:-unix:///var/run/docker.sock}"
docker pull apache/kafka:3.7.0
kafka_container=$(docker create apache/kafka:3.7.0)
docker cp "$kafka_container:/opt/kafka" "$run_dir/kafka"
docker rm "$kafka_container"
node scripts/perf/run-relay-recovery.mjs --postgres-mode docker \
  --kafka-home "$run_dir/kafka" --output "$run_dir/relay-recovery.json"
```

The harness exercises a real broker outage/restart, a killed relay holding a lease, Kafka-acknowledged messages whose PostgreSQL confirmation fails, and two relay processes. It checks every fixture event against the idempotent projection and waits for consumer lag to drain. Replay is expected; the assertion is one projection update per event ID. This functional gate uses synthetic committed outbox fixtures and does not replace the playback/load scenarios above.

- On the isolated stack, record the timestamp before a load run, stop Kafka for a short interval, and continue sending playback traffic. Restart Kafka and measure how long the relay and consumer take to drain. Repeat with `stage kill -s SIGKILL event-relay`, then `stage up -d event-relay`. Allow for lease expiry in the interruption test. Repeat with `--scale event-relay=2` if evaluating multiple replicas.
- Verify every test event reached the consumer after recovery. Query `outbox_events` by `aggregate_id` and the test interval, then left-join `processed_events` by `event_id` and `consumer_group = 'streamflow-analytics-group'`. Require zero unfinished or missing events after drain. For a fresh fixture with no other traffic, compare `media_playback_stats.play_count` with the fixture’s count of `playback.started` events. Check the integration tests for the controlled case where the relay stops after Kafka receives the event and before PostgreSQL records publication. [Relay tests](../../backend/apps/event-relay/test/relay.test.ts)
- For an existing deployment, stop old relay replicas before applying migration `0009_event_relay_leases` and starting the new version. API writes can continue into the outbox while the relay is down. Record queue size and age before and after the switch. If rollback is needed, stop the new replicas before starting the prior version and keep the additive schema changes. [Rollback runbook](deployment-and-rollback.md)
- For a public expansion, verify restore on a separate database and restore both storage buckets. Smoke-test published streaming, the private preview and a fresh review workflow. Record RPO, RTO and object recovery separately. [Recovery runbook](disaster-recovery-and-backup.md)

Use `stage down` after the run to stop the project and preserve the fixture. Keep the reports under `$run_dir` with the capacity result.
