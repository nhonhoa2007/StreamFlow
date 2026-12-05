# Backup scheduling recovery implementation plan

**Goal:** Resolve observed local/R2 lock collisions, order boot catch-up work, and retry failed maintenance until it succeeds.

**Design:** Keep the existing Node CLIs, user timers, encrypted repository and retention policy. Local jobs share one bounded, waiting lock; uploads acquire that lock before the independent repository lock. Readiness checks happen before locks so pending producers can run. Local database, objects, upload and maintenance services declare that order when queued together, while freshness checks also protect uploads and maintenance if timers arrive separately. Uploads move to minutes 05/20/35/50; maintenance additionally runs after user-manager startup. Failed services retry every five minutes without the former three-start limit.

**Approaches:** Shifting schedules alone cannot resolve simultaneous persistent timers after boot. Replacing timers with a new scheduler would add another operations surface. The selected implementation combines bounded lock waiting, actual dependency probes, existing user-unit ordering and durable retries.

**Tech stack:** Node.js built-ins, util-linux flock, systemd user units, existing Docker/Restic image.

**Constraints:** Preserve source backups, encrypted R2 data, credentials and retention settings. Do not reboot the host or perform the independent-host restore the user skipped. The user has authorized installing and verifying the scheduling fix; no additional design approval is needed.

## 1. Shared locking and readiness

- [x] Add `scripts/backup-runtime.test.mjs` reproducing a held lock followed by a waiting job, timeout without child execution, nested lock serialization, child failure propagation and delayed/unavailable readiness.
- [x] Implement `runWithLocks(lockPaths, executable, args, options)` in `scripts/backup-runtime.mjs` with `flock -w 900 -E 75` per lock and caller-preserved acquisition order; reject duplicate paths.
- [x] Implement `waitForReadiness(probe, options)` with a five-minute deadline, five-second polling, cancellation and safe diagnostic text. Probes must not hold source/repository locks.
- [x] Run `node --test scripts/backup-runtime.test.mjs` and retain the failing/passing evidence.

## 2. Integrate both wrappers and generated units

- [x] Test the new waiting behavior through `runLocked`, source freshness at boot, dependency ordering, unlimited five-minute retries and displaced upload calendar.
- [x] Update `scripts/local-backup.mjs` and its tests: probe Docker and source containers before acquiring the shared lock, order object jobs after database jobs, remove the start limit and allow sufficient total runtime.
- [x] Update `scripts/offsite-backup.mjs` and its tests: use the shared lock helper; wait for Docker, endpoint DNS and fresh producer markers before taking locks; order uploads after local jobs and maintenance after upload.
- [x] Keep freshness enforcement inside the Restic runner as the final authority. Keep credentials out of all diagnostics; persist safe readiness/lock failure markers.
- [x] Generate upload activations at `*-*-* *:05,20,35,50:00 UTC`; add `OnStartupSec=10min` to maintenance. Set all services to `RestartSec=300`, `StartLimitIntervalSec=0`, `TimeoutStartSec=5400`.
- [x] Add the shared runtime suite to `.github/workflows/ci.yml`.

## 3. Verify and install

- [x] Run the combined runtime/local backup/WAL/Compose/off-site tests with PostgreSQL's `pg_archivecleanup` on PATH, then `pnpm check` and `git diff --check`.
- [x] Review changes independently. Install both regenerated unit sets and verify them with `systemd-analyze --user verify`.
- [x] Start all four jobs together to exercise boot catch-up ordering without rebooting. Confirm fresh durable success markers, remote snapshot discovery and full repository check.
- [x] Exercise retry beyond the former three-attempt cap in an isolated systemd fixture; do not inject failure into production backups.
- [x] Re-enable all four timers and record actual results and limitations in the DR runbook/experiment.

**Delivery:** Create and push one Conventional Commit after verification; report its actual commit ID and push result in the final response.
