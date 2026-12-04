#!/bin/sh
# Runs as postgres inside PostgreSQL 16, with a backup bind mount outside PGDATA.
# Usage: local-backup.sh ROOT YYYYMMDDTHHMMSSZ KEEP [create|prune]
set -eu
umask 077
export LC_ALL=C

die() { printf 'Local PostgreSQL backup: %s\n' "$*" >&2; exit 1; }
valid_id() { [ "${#1}" -eq 16 ] && printf '%s\n' "$1" | grep -Eq '^[0-9]{8}T[0-9]{6}Z$'; }
valid_wal() { [ "${#1}" -eq 24 ] && printf '%s\n' "$1" | grep -Eq '^[0-9A-F]{24}$'; }
[ "$#" -ge 3 ] && [ "$#" -le 4 ] || die 'expected ROOT ID KEEP [create|prune]'
root=$1
id=$2
keep=$3
action=${4:-create}
valid_id "$id" || die 'ID must be YYYYMMDDTHHMMSSZ'
case "$keep" in ''|*[!0-9]*) die 'KEEP must be an integer from 2 to 365' ;; esac
printf '%s\n' "$keep" | grep -Eq '^[1-9][0-9]{0,2}$' || die 'KEEP must be an integer from 2 to 365'
[ "$keep" -ge 2 ] && [ "$keep" -le 365 ] || die 'KEEP must be from 2 to 365'
case "$action" in create|prune) ;; *) die 'action must be create or prune' ;; esac
case "$root" in /*) ;; *) die 'backup root must be absolute' ;; esac
[ -d "$root" ] && [ ! -L "$root" ] || die 'backup root must be an existing real directory'
root=$(cd -P "$root" && pwd)
[ "$root" != / ] || die 'refusing filesystem root as backup directory'
if [ -n "${PGDATA:-}" ] && [ -d "$PGDATA" ]; then
  live_data=$(cd -P "$PGDATA" && pwd)
  case "$root/" in "$live_data/"*) die 'backup root must be outside PGDATA' ;; esac
  case "$live_data/" in "$root/"*) die 'backup root must not contain PGDATA' ;; esac
fi
sets=$root/database
wal_dir=$root/wal
for path in "$sets" "$wal_dir"; do
  [ ! -L "$path" ] || die 'backup directories cannot be symbolic links'
  mkdir -p "$path"
  [ -d "$path" ] || die 'invalid backup directory'
done
[ ! -L "$root/.database.lock" ] || die 'database lock cannot be a symbolic link'
exec 9>"$root/.database.lock"
flock -n 9 || die 'another database backup or retention run holds the lock'

list_file=
retained_file=
anchor_file=
success_file=
partial=
cleanup() {
  result=$?
  for temporary in "$list_file" "$retained_file" "$anchor_file" "$success_file"; do
    [ -z "$temporary" ] || rm -f -- "$temporary"
  done
  if [ "$result" -ne 0 ] && [ -n "$partial" ] && [ -d "$partial" ]; then
    printf 'Local PostgreSQL backup: incomplete set retained at %s\n' "$partial" >&2
  fi
}
trap cleanup 0
trap 'exit 1' HUP INT TERM

# Explicit local connection settings prevent ambient client variables choosing a server.
PGHOST=/var/run/postgresql
PGPORT=5432
PGUSER=${POSTGRES_USER:-postgres}
PGDATABASE=${POSTGRES_DB:-$PGUSER}
PGPASSWORD=${POSTGRES_PASSWORD:-}
export PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD
system_id=$(psql -X --no-psqlrc --tuples-only --no-align --command='SELECT system_identifier FROM pg_control_system()')
case "$system_id" in ''|*[!0-9]*) die 'invalid source cluster identifier characters' ;; esac
printf '%s\n' "$system_id" | grep -Eq '^[0-9]{1,20}$' || die 'invalid source cluster identifier'

metadata() {
  printf '{"version":1,"id":"%s","completedAt":"%s","startWalFile":"%s","systemIdentifier":"%s","verified":true}' "$1" "$2" "$3" "$4"
}
json_value() { sed -n 's/.*"'"$2"'":"\([^"]*\)".*/\1/p' "$1"; }
base_start_wal() { sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]*\))$/\1/p' "$1/backup_label"; }

validate_set() {
  candidate=$1
  candidate_id=$2
  [ -d "$candidate" ] && [ ! -L "$candidate" ] || die 'unsafe completed backup directory'
  for item in COMPLETE metadata.json base base/backup_label base/backup_manifest database.dump; do
    [ ! -L "$candidate/$item" ] || die 'completed backup artifacts cannot be symbolic links'
  done
  [ "$(cat "$candidate/COMPLETE")" = streamflow-local-backup-v1 ] || die 'invalid completed backup marker'
  [ -f "$candidate/metadata.json" ] && [ -f "$candidate/database.dump" ] || die 'incomplete backup artifacts'
  candidate_time=$(json_value "$candidate/metadata.json" completedAt)
  candidate_wal=$(json_value "$candidate/metadata.json" startWalFile)
  candidate_system=$(json_value "$candidate/metadata.json" systemIdentifier)
  valid_wal "$candidate_wal" || die 'invalid retained backup start WAL'
  [ "${#candidate_time}" -eq 20 ] || die 'invalid retained backup completion time length'
  printf '%s\n' "$candidate_time" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' || die 'invalid retained backup completion time'
  [ "$candidate_system" = "$system_id" ] || die 'retained backup belongs to a different database cluster'
  [ "$(cat "$candidate/metadata.json")" = "$(metadata "$candidate_id" "$candidate_time" "$candidate_wal" "$candidate_system")" ] || die 'invalid retained backup metadata'
  [ "$(base_start_wal "$candidate/base")" = "$candidate_wal" ] || die 'retained start WAL does not match its physical backup'
}

completed_at=
start_wal=
if [ "$action" = create ]; then
  destination=$sets/$id
  partial=$sets/.$id.partial
  [ ! -e "$destination" ] && [ ! -L "$destination" ] || die 'completed backup ID already exists'
  [ ! -e "$partial" ] && [ ! -L "$partial" ] || die 'incomplete backup ID already exists'
  mkdir "$partial"
  pg_basebackup --pgdata="$partial/base" --format=plain --wal-method=stream --checkpoint=fast --manifest-checksums=SHA256 --label="streamflow-local-$id" >&2
  pg_verifybackup --exit-on-error "$partial/base" >&2
  start_wal=$(base_start_wal "$partial/base")
  valid_wal "$start_wal" || die 'physical backup has no valid start WAL'
  pg_dump --format=custom --blobs --file="$partial/database.dump" >&2
  pg_restore --list "$partial/database.dump" >/dev/null
  completed_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  metadata "$id" "$completed_at" "$start_wal" "$system_id" > "$partial/metadata.json"
  printf '\n' >> "$partial/metadata.json"
  printf 'streamflow-local-backup-v1\n' > "$partial/COMPLETE"
  sync
  mv "$partial" "$destination"
  partial=
  sync
fi

# Only our exact generated directory IDs and completed markers are candidates.
# Unknown directories, partial sets and unmarked operator data are preserved.
list_file=$(mktemp "$root/.database-list.XXXXXX")
retained_file=$(mktemp "$root/.database-retained.XXXXXX")
anchor_file=$(mktemp "$root/.database-anchors.XXXXXX")
for candidate in "$sets"/*; do
  [ -d "$candidate" ] && [ ! -L "$candidate" ] || continue
  candidate_id=${candidate##*/}
  valid_id "$candidate_id" || continue
  [ -f "$candidate/COMPLETE" ] || continue
  validate_set "$candidate" "$candidate_id"
  printf '%s\n' "$candidate_id" >> "$list_file"
done
count=$(wc -l < "$list_file" | tr -d ' ')
[ "$count" -gt 0 ] || die 'no verified completed backup sets are available for retention'
tail -n "$keep" "$list_file" > "$retained_file"
retained_count=$(wc -l < "$retained_file" | tr -d ' ')
if [ "$action" = create ]; then
  grep -Fx "$id" "$retained_file" >/dev/null || die 'new backup ID is older than the retained window; refusing to prune or advance success'
fi
while IFS= read -r retained_id; do
  retained=$sets/$retained_id
  validate_set "$retained" "$retained_id"
  # Re-verify every retained base before deleting any old set or archived WAL.
  pg_verifybackup --exit-on-error "$retained/base" >&2
  pg_restore --list "$retained/database.dump" >/dev/null
  printf '%s %s\n' "${candidate_wal#????????}" "$candidate_wal" >> "$anchor_file"
done < "$retained_file"
oldest_wal=$(sort "$anchor_file" | head -n 1 | cut -d ' ' -f 2)
valid_wal "$oldest_wal" || die 'could not determine a safe WAL retention anchor'
# pg_archivecleanup compares the segment position independently of its timeline;
# history files are outside the tool's WAL filename pattern and are retained.
pg_archivecleanup -n -x .gz "$wal_dir" "$oldest_wal" >&2
pruned_count=$((count - retained_count))
if [ "$pruned_count" -gt 0 ]; then
  index=0
  while IFS= read -r obsolete_id; do
    index=$((index + 1))
    [ "$index" -le "$pruned_count" ] || break
    rm -rf -- "$sets/$obsolete_id"
  done < "$list_file"
fi
pg_archivecleanup -x .gz "$wal_dir" "$oldest_wal" >&2
sync
if [ "$action" = create ]; then
  success_file=$(mktemp "$sets/.last-success.XXXXXX")
  metadata "$id" "$completed_at" "$start_wal" "$system_id" > "$success_file"
  printf '\n' >> "$success_file"
  sync
  mv "$success_file" "$sets/last-success.json"
  success_file=
  sync
fi
printf '{"id":"%s","action":"%s","completedAt":"%s","startWalFile":"%s","systemIdentifier":"%s","retainedSets":%s,"prunedSets":%s,"oldestRetainedWal":"%s"}\n' "$id" "$action" "$completed_at" "$start_wal" "$system_id" "$retained_count" "$pruned_count" "$oldest_wal"
