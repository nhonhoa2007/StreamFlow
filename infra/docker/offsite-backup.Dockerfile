FROM restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a AS restic
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
WORKDIR /app
COPY scripts/offsite-backup-core.mjs scripts/offsite-backup-core.mjs
COPY infra/backups/offsite-runner.mjs infra/backups/offsite-runner.mjs
ENTRYPOINT ["node", "infra/backups/offsite-runner.mjs"]
