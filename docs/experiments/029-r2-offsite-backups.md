# Encrypted Cloudflare R2 off-site backups

On **2026-12-04**, StreamFlow staging began copying its completed PostgreSQL
base/logical sets, archived WAL and both completed bucket snapshots to a
dedicated Cloudflare R2 Restic repository. The configured prefix is
`streamflow-backups/staging/restic-v1`; application media objects and bucket
policies were not changed. Restic encrypts and deduplicates the data client-side
before upload. The snapshot also includes the protected staging environment and
TLS configuration under that encryption; the dedicated R2 credential and
Restic password stay outside the backed-up tree.

## Implementation

The host wrapper reads the existing R2 settings without printing their values,
stores a dedicated R2 environment file and random Restic password under the
protected state directory with mode `0600`, and creates a recovery note there.
The image is built from digest-pinned Node and Restic images. A Dockerfile-local
ignore file exposes only the runner and its source selector to the build.
Backup jobs acquire the local backup lock before an independent off-site lock
while reading source files; repository-only maintenance, checking and restores
use only the off-site lock. Restore does not mount the local backup root,
staging environment or TLS directory.

| Job | Schedule | Policy |
| --- | --- | --- |
| Encrypted upload | Every 15 minutes, persistent systemd user timer | Completed-only DB and object snapshots plus finalized WAL; requires fresh local success markers |
| Integrity and retention | Daily at 03:10 UTC | Full read-data check before and after prune; keep snapshots within 30 days and at least one |

This timer cadence is not an RPO guarantee. The host, local backup source,
Docker and R2 must remain available, and the database and object stores are
captured sequentially rather than at one atomic recovery point.

## Verification evidence

- `docker build --pull -f infra/docker/offsite-backup.Dockerfile -t streamflow-offsite-backup:handoff-verify .` built successfully with the scoped build context.
- Biome passed on the off-site source and tests; **34/34** focused off-site tests passed. A combined run of the off-site, local backup, WAL and Compose tests passed **59/59**. The CI workflow now runs the off-site suite; no hosted CI result for this change is claimed.
- The real pinned Restic binary initialized an isolated local encrypted repository with networking disabled. A fixture backup, full read-data check and exact-snapshot restore passed, and both database/object fixture files were verified after restore.
- R2 repository initialization succeeded at **2026-12-04 13:34:38Z**. The first upload completed at **13:35:08Z** with snapshot `404c5a5b5e88485b41f2c0893f2bb90977299ec3d168e96cb936dd7dcb1fa77d`, covering **2 database sets and 11 object snapshots** (3,884 files; 483,724,783 bytes processed). The full repository read-data check completed at **13:35:32Z**.
- The exact initial R2 snapshot restored at **13:36:21Z** into a new private directory. SHA-256 checks matched across the selected database sets, 11 object snapshots and all nine archived WAL segments; the temporary partial-WAL marker was absent. The temporary restore tree was removed after comparison.
- Manual retention maintenance completed at **13:44:01Z**. Both persistent systemd user timers were enabled. The upload timer's first scheduled run completed at **13:45:05Z** as snapshot `d3990f4bb2783c6d50082c8e8191e51b0470edcff80e20c734694f01855fbde4`; all 3,884 source files were unchanged and the run added 1,020 bytes before packing. Service results were successful.
- A later scheduled upload completed at **14:03:05Z** after the 14:00Z local object snapshot. It covered **2 database sets and 12 object snapshots** across 3,978 files. Both off-site timers remained enabled and active at the final status check.
- Local backup status remained enabled with WAL archiving on and zero recorded archive failures at checks performed during setup. No source container or volume recreation was performed.

The scheduled upload confirms timer execution; long-term timer reliability and
RPO compliance still require operational monitoring. The live restore ran on
the same host into a fresh directory, not on a replacement host. Before
claiming host-loss recovery, copy `repository.json`, `r2.env`, and
`restic-password` from `~/.local/share/streamflow-staging/offsite` to
independent secure storage and test recovery on another host. The password is
not stored in R2; losing it makes the repository unrecoverable. The `r2.env`
file contains the R2 API credential. Neither recovery file is committed to Git.

The scheduling collisions found on the next day, their fix and the subsequent
successful maintenance run are recorded in
[Experiment 030](030-backup-scheduling-recovery.md).
