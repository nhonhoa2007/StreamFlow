# Cloudflare R2 off-site backup plan

**Goal:** Add encrypted off-site recovery copies of the existing local database sets, archived WAL and both bucket snapshots using the Cloudflare R2 credentials already in the repository .env. Keep existing application objects and local automation intact.

**Approach:** Use restic 0.20.0 with its S3 backend, R2 region auto, and a dedicated prefix `streamflow-backups/staging/restic-v1` in the configured bucket. Restic performs authenticated client-side encryption and deduplication. Use a digest-pinned Node/restic image with only read-only access to the completed local backup source and private runtime/config mounts. Uploads acquire the local retention lock before the independent off-site lock; repository-only operations need no local source. Include completed DB/object sets, finalized archive files and required staging/TLS configuration. Exclude temporary/incomplete files and keep the dedicated R2 credential and Restic password outside the backed-up tree.

**Schedule and retention:** persistent systemd user timer every 15 minutes; daily maintenance/check and 30-day snapshot retention, retaining at least one successful snapshot. Snapshot grouping uses stable host/tags rather than changing file paths. Maintenance requires a fresh successful upload and checks the repository before pruning. Local retention remains independent; stale local source markers fail closed rather than creating a misleading success.

**Secrets:** Read the existing STORAGE_* values without logging them; write a dedicated mode-0600 R2 credential file, immutable repository configuration, and a random restic password under a mode-0700 offsite state directory outside Git. Keep the password out of the backed-up tree. Record a recovery kit path for the operator to copy to another secure location. Do not initialize a different remote prefix silently or modify bucket access/lifecycle policy.

## Tasks

- [x] Write and run failing behavior tests for R2 validation, completed-source selection, shared locking, unit generation and failure-safe success metadata.
- [x] Implement core selection, isolated restic runner, protected host CLI and persistent timers; add CI tests.
- [x] Verify encrypted local fixture backup/restore and failure behavior with the real restic binary.
- [x] Initialize the dedicated R2 repository, run first upload and full read-data check, restore into a fresh protected target and verify the restored database bases plus bucket checksums.
- [x] Enable timers, trigger installed service and record sanitized off-site evidence, source preservation, freshness and limitations.
- [x] Update DR/local-staging runbooks and Experiment 029, wire regression tests into CI, run appropriate tests/lint, and create a Conventional Commit and push.

**Limits:** R2 API availability and transfer time affect actual off-site lag. A 15-minute timer is not an RPO guarantee. Copies remain sequential across DB and object stores. Encryption key recovery and an independent credential remain necessary after host loss; a local-only key cannot be recovered from its own encrypted repository. The staged environment and TLS files are included only inside the client-side encrypted Restic snapshots.
