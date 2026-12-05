# Backup lock waiting, startup ordering and maintenance retries

On **2026-12-05**, a live audit found collisions between local object snapshots
and R2 uploads at minutes 00/30. Persistent timers also launched together before
Docker was ready after boot. Maintenance exhausted its three starts and did not
retry on the next boot because the calendar activation had already been consumed.
The repository remained readable, but those scheduling paths were unreliable.

## Change

- Local backups and R2 operations now use shared bounded lock waiting:
  15 minutes per lock, with the local source lock acquired before the repository
  lock for uploads. Timeouts remain failed operations; work is never reported as
  complete merely because another process owns a lock.
- Before locking, local jobs wait for Docker and healthy source containers.
  R2 jobs wait for Docker, endpoint DNS and fresh producer success records.
  The overall readiness deadline is five minutes; subprocess probes have
  ten-second timeouts and receive cancellation when the deadline expires.
- When queued together, user units order database, objects, upload and
  maintenance. Readiness checks also cover timers enqueued separately. The
  Restic runner still rechecks source/upload freshness inside the operation.
- R2 uploads run at minutes **05/20/35/50 UTC**. Maintenance runs daily at
  **03:10 UTC** and **ten minutes after the user manager starts**.
- All four services use `Restart=on-failure`, `RestartSec=300` and
  `StartLimitIntervalSec=0`. The 90-minute start timeout covers readiness,
  lock waiting and execution. Readiness and lock failures now advance durable
  failure markers without replacing the last successful outcome.

## Verification

The combined runtime, local backup, WAL, Compose and off-site regression suite
passed **86/86** tests. The new tests first failed against the previous behavior,
then passed with waiting locks, readiness cancellation, fresh prerequisites and
durable failure tracking. `pnpm check` checked 476 files without changes, and
`git diff --check` passed. All eight generated live unit files passed
`systemd-analyze --user verify`.

An isolated transient systemd fixture used the same retry policy with a
one-second test interval and an explicit three-start burst. It failed four
times, restarted automatically four times, and succeeded on the fifth attempt.
The fixture was removed afterward; production job failures were not injected.

The four real jobs were queued together at **10:51:15 UTC**, exercising the
ordering needed by boot catch-up without rebooting the host:

| Service | Start UTC | Success UTC | Result |
| --- | --- | --- | --- |
| Local database | 10:51:15 | 10:51:19 | Exit 0, no restart |
| Local objects | 10:51:19 | 10:51:20 | Exit 0, no restart |
| R2 upload | 10:51:20 | 10:51:28 | Exit 0, no restart |
| R2 maintenance | 10:51:28 | 10:51:41 | Exit 0, no restart |

The upload covered **4 database sets and 21 object snapshots**, processing
7,674 files / 932,716,165 bytes. R2 snapshot discovery returned 16 snapshots and
matched the new success record:
`27230a02ab099439c54d080738f0b4c6fe752133b3a19caead9b6a53438810ee`.
Maintenance completed its full checks and retention operation. An additional
full read-data check passed at **10:52:30 UTC**.

At **10:52:50 UTC**, all four timers were enabled and active; all four services
reported successful exits with zero restarts. Loaded properties confirmed
five-minute retries, disabled start-rate limits and 90-minute timeouts. Local
WAL archiving remained enabled with zero recorded archive failures. Previous
unit files were retained outside Git under the protected user state directory.

## Limits

This verifies lock behavior, the loaded scheduling policy, retry behavior in an
isolated systemd fixture and an ordered real backup/maintenance run. The host
was not rebooted, and long-term daily execution has not yet been observed under
the new policy. Timers cannot create recovery points while the host is powered
off. Recovery-kit export and a replacement-host restore were skipped at the
user's request and remain unverified.
