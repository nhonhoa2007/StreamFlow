# Restoring StreamFlow from R2 in a fresh QEMU guest

On 2026-12-28, a QEMU/KVM guest recovered staging release `2ae265a` from
the encrypted Cloudflare R2 v2 snapshot starting with `04dc36266615`.
The guest passed the deployed API and browser checks in **226.309 seconds**
from the start of recovery. The physical host remained available throughout.
See the [sanitized results](artifacts/033-qemu-recovery/verification-summary.json)
and [replacement-host procedure](../runbooks/disaster-recovery-and-backup.md#32-playbook-b-total-hardware-failure-restore-from-r2-snapshot).

## Isolation and timing

The guest used four vCPUs, 4,864 MiB of RAM, an empty encrypted 18 GiB disk
and a separate Docker daemon. No staging volumes or Docker sockets were shared.
The staging host supplied the kernel, guest tools, deployment files, release
images and recovery credentials over local provisioning and SSH. The guest
fetched the data directly from R2 and ran Restic restore with verification.
Only the TLS directory path needed changing in the restored staging environment.

The clock started after guest provisioning and key transfer, before snapshot
lookup. Image loading had started and continued during recovery. These times
include operator steps and exclude acquiring a replacement machine, building
images from scratch and obtaining credentials without the staging host.

| Milestone | Time in UTC | Elapsed |
| --- | --- | --- |
| Start recovery | 03:25:20.668 | 0 s |
| Verified download recorded | 03:26:08.597 | 47.929 s |
| PostgreSQL recovery confirmed | 03:26:38.984 | 78.316 s |
| Both buckets verified by reading back from MinIO | 03:27:29.800 | 129.132 s |
| Web and API readiness returned HTTP 200 | 03:27:48.517 | 147.849 s |
| API smoke completed | 03:28:35.551 | 194.883 s |
| Browser acceptance completed | 03:29:06.977 | 226.309 s |

This sample met the 30-minute recovery time target in the prepared guest.
The snapshot was about 4 minutes 50 seconds old at the start. Database and
bucket captures were sequential. Without writes bracketing a simulated outage,
the one-hour recovery point target remains unverified.

## Checks before allowing application writes

1. Verify both PostgreSQL 16 base backups with `pg_verifybackup`. Start from
   `20261228T030304Z` in a fresh volume to exercise archive replay. Keep the
   bundled WAL, use `recovery.signal`, read the compressed archive from a
   read-only mount and let PostgreSQL replay to archive exhaustion on an
   isolated network. The five segments ending in `58` through `5C` restored
   successfully. PostgreSQL left recovery at LSN `0/5D000000`.
2. Restore the later `20261228T032026Z` logical dump in a second isolated
   database. All **33 public tables and 623 rows** matched the source counts.
   Per-table SHA-256 hashes of sorted JSON rows in UTC matched between the
   logical and physical restores. All 78 outbox events had consumer records.
3. Restore both buckets from `20261228T032029Z` and apply the staging bucket
   policies. The manifest matched the preflight digest. Every file read back
   from MinIO matched its recorded length and SHA-256 digest. The 66 public
   and 72 private objects totaled 52,133,370 bytes.

## Application acceptance

- All six restored videos had playback manifests. All 66 public objects
  matched their checksums over HTTPS. All 72 private objects denied anonymous
  access. A restored synthetic account could sign in and retrieve its saved
  favorite and exact history position.
- Guest API smoke passed 17 checks with zero failures. Three standard skips
  covered live KKPhim, real-user retention and the combined recovery/HPA
  check. This drill tested recovery separately. It did not test HPA.
- Both Chromium tests passed without retries. A host-side proxy restricted
  connections to SSH forwards for the guest HTTPS gateway and media ports.
  Chromium confirmed the guest-only fixture before exercising playback,
  resume, library isolation and mobile navigation.
- The analytics consumer restarted once while the fresh Kafka broker was
  creating its topic. It joined the group automatically. All 91 events had
  consumer records after smoke, including 13 new events. The active partition
  had zero lag and the two other partitions were empty. Redis and Kafka
  started empty. This exercise did not simulate outstanding unconsumed events.
- Deleting only the new guest fixture returned HTTP 404 on subsequent detail
  and master playlist requests. A cleanup task was still pending at shutdown.
  The final private-object sweep and external CDN purge were outside this run.

The original staging retained six titles, 138 assets and 78 outbox events.
Its readiness endpoint returned HTTP 200 after guest shutdown. The temporary
guest disk, forwards and browser proxy were removed. Recovery after losing
the physical host still requires independent access to images and the v2 kit.
