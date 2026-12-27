# Standalone staging on the current machine

This deployment uses Docker context `default`, Compose project
`streamflow-staging`, and `infra/compose/compose.staging.yaml`. Its volumes,
network, credentials and application containers are separate from
`streamflow-stage-b-load`. The load overlay is not used.

The first deployment and its smoke/recovery results on 2026-12-03 are recorded
in [Experiment 024](../experiments/024-isolated-local-staging-acceptance.md),
including the application revision, image IDs and remaining scope limits.
[Experiment 025](../experiments/025-private-object-cleanup.md) subsequently
closed the final private-object sweep for the isolated restore fixture.
[Experiment 026](../experiments/026-binary-rollback.md) records the later
binary rollback and return to the original application release.

| Surface | URL |
| --- | --- |
| Web and API gateway | `https://127.0.0.1:18443` |
| Public HLS and signed uploads | `https://127.0.0.1:19443` |
| Prometheus | `http://127.0.0.1:19091` |
| Alertmanager operator inbox | `http://127.0.0.1:19093` |

Only these loopback ports are published. PostgreSQL, authenticated Redis, Kafka
and raw MinIO remain internal. Production API settings preserve Secure,
HttpOnly refresh cookies. The gateway uses the regular admission policy and
suppresses signed private-preview/storage request logs. Recommendations remain
disabled for the initial smoke.

## Protected configuration and images

```bash
bash scripts/local-staging.sh init
```

Initialization preserves existing secrets. It creates a mode-0600
`~/.local/share/streamflow-staging/staging.env`, a local self-signed TLS
certificate/key in its `tls` directory, and protected `backups`/`evidence`
directories. The designated administrator email/password are stored in that env
file; smoke-account passwords and tokens also appear in the private
`smoke-state.json` generated later. Keep these files outside Git. The default
state directory can be changed through `STREAMFLOW_STAGING_STATE_DIR`.

Build both artifacts from the selected clean release checkout. Image tags are
frozen in the protected env file; preserve the previous image IDs/configuration
when preparing a later release, and assign new tags before rebuilding it.

```bash
staging_env="$HOME/.local/share/streamflow-staging/staging.env"
staging_app_image=$(node --env-file="$staging_env" -p 'process.env.STREAMFLOW_APP_IMAGE')
staging_web_image=$(node --env-file="$staging_env" -p 'process.env.STREAMFLOW_WEB_IMAGE')
docker --context default buildx build --builder default --load \
  -f infra/docker/api.Dockerfile -t "$staging_app_image" .
docker --context default buildx build --builder default --load \
  --build-arg NEXT_PUBLIC_API_BASE_URL=https://127.0.0.1:18443 \
  -f infra/docker/web.Dockerfile -t "$staging_web_image" .
bash scripts/local-staging.sh compose config --quiet
```

The web origin is embedded during its production build. Trust the local
certificate explicitly for CLI checks with `--cacert` or `NODE_EXTRA_CA_CERTS`;
the dedicated browser smoke accepts this local certificate without changing
system trust.

## Initial installation and migration order

```bash
bash scripts/local-staging.sh compose up -d --wait postgres redis minio kafka alertmanager prometheus
```

Before migration, save a PostgreSQL dump and both buckets to the protected
backup location. For a brand-new installation these are empty; retain that
fact in the release record. For an upgrade, follow the existing consumer/relay
cutover and representative restore procedure in
[expansion release](expansion-release.md). Never point this helper at the load
project or change its volumes.

```bash
bash scripts/local-staging.sh compose up --no-deps --exit-code-from migrate migrate
bash scripts/local-staging.sh compose up --no-deps --exit-code-from createbuckets createbuckets
bash scripts/local-staging.sh bootstrap
bash scripts/local-staging.sh compose up -d --no-deps --wait analytics-consumer
bash scripts/local-staging.sh compose up -d --no-deps --wait media-worker api-1 api-2
bash scripts/local-staging.sh compose up -d --no-deps --wait event-relay
bash scripts/local-staging.sh compose up -d --no-deps --wait web nginx
bash scripts/local-staging.sh status
```

`bootstrap` provisions only the designated synthetic staging administrator. The
migration service must complete successfully before starting the new
application generation. On later releases, wait for readiness after replacing
each API, then reload NGINX so its upstream DNS resolves the replacement.

## Deployed-service smoke and evidence

```bash
bash scripts/local-staging.sh smoke
bash scripts/local-staging.sh browser
```

The API smoke registers two synthetic ordinary accounts and retains a generated
30-second video for browser review. It verifies private upload/preview,
rejection/resubmission/approval/publication, HLS playlists and a real segment,
notification ownership/read state, library/playlist/progress boundaries,
discovery attribution, aggregate access rules and eventual creator analytics
through the relay/Kafka/consumer pipeline. Requests are paced for the actual
gateway limit. An empty catalog cannot pass playback validation.

The separate browser config targets the running production web and never runs
`make demo`. It verifies native HLS playback and `/playing`, persisted progress,
resume, favorite/library visibility, logout/account replacement and a mobile
guest layout. Password forms and network traces are not retained. Sanitized API
and browser reports are written to the protected `evidence` directory.

Capture migration journal state, image IDs, both upstreams' readiness, pipeline
freshness, rolling-restart results and an isolated restore of the database and
both buckets separately. Live KKPhim availability, CDN purge, off-site backup
scheduling and a real-user D+7 comparison require their own evidence. The local
HTTPS deployment does not establish those results.

Stopping this staging with `bash scripts/local-staging.sh compose down` retains
its volumes. Do not remove volumes to perform an ordinary restart or binary
rollback.


## Automatic local backups and WAL

The optional PostgreSQL backup overlay and persistent host timers are documented
in [the recovery runbook](disaster-recovery-and-backup.md#21-automatic-local-staging-backups).
After `node scripts/local-backup.mjs init`, this helper includes the overlay in
all `compose` commands while the protected `backups/automated/enabled` marker
exists. The data volume is preserved; enabling WAL archiving initially requires
recreating only PostgreSQL with `up -d --no-deps --pull never --wait postgres`.
Existing app image references and protected credentials are unchanged.

Default jobs create verified physical/logical DB backups daily at 00:00 UTC,
archive compressed WAL with a 300-second timeout, and snapshot both buckets
every 30 minutes. The backup tree lives outside PGDATA under the protected
state directory. Check `node scripts/local-backup.mjs status` and both systemd
user timers after reboot. [Experiment 028](../experiments/028-automatic-local-backups-and-wal.md)
records installation and isolated PITR verification. Encrypted off-site copies
of completed database/WAL and bucket snapshots use a separate Cloudflare R2
runner. Check the last upload with `node scripts/offsite-backup.mjs status` and
the persistent timers with `systemctl --user list-timers 'streamflow-offsite-*'
--all`. Uploads run at minutes 05/20/35/50, and maintenance also catches up ten
minutes after the user manager starts. Jobs wait for shared locks and ready
dependencies; failures retry every five minutes without a three-start cap.
The encrypted snapshot also contains the staging environment and TLS
configuration; the dedicated R2 credential and Restic password remain separate
in the recovery kit. Store that kit independently and test recovery from another
host before claiming host-loss protection. See [the DR runbook](disaster-recovery-and-backup.md#24-encrypted-cloudflare-r2-redundancy)
and [Experiment 029](../experiments/029-r2-offsite-backups.md). Copies remain
sequential rather than an atomic application/object recovery point.


## Local alert inbox

Standalone staging sends firing Prometheus rules to the Alertmanager inbox at
`http://127.0.0.1:19093`. Open the Alerts page to inspect grouped alerts and use
Silences for planned maintenance. The receiver has no email, webhook or other
outbound notification integration; an operator must check this local inbox.
Alertmanager clustering is disabled. Its project-scoped volume preserves
silences and notification state across ordinary service recreation. Prometheus
resends active alerts after an Alertmanager restart.

Apply monitoring configuration changes without changing application containers:

```bash
bash scripts/local-staging.sh compose up -d --no-deps --wait alertmanager
bash scripts/local-staging.sh compose up -d --no-deps --force-recreate --wait prometheus
curl --fail --silent http://127.0.0.1:19093/-/ready
curl --fail --silent http://127.0.0.1:19091/api/v1/alertmanagers
curl --fail --silent http://127.0.0.1:19093/api/v2/alerts
```

Prometheus must list `http://alertmanager:9093/api/v2/alerts` in
`activeAlertmanagers`; the Alertmanager API lists active, received alerts.
The UI and API are bound to loopback with no authentication and must remain
local. For an isolated restore project, set `STREAMFLOW_STAGING_ALERTS_PORT`
alongside the other port overrides to avoid a conflict; the default is 19093.

The shared Prometheus configuration uses an optional file-discovery glob.
Only standalone staging mounts its `alertmanager:9093` target file, so Stage B
and its load overlay gain no Alertmanager dependency or alert destination.
The local backup overlay preserves this route and continues loading its
optional backup scrape and alert rules.
