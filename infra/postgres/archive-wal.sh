#!/bin/sh
# PostgreSQL archive_command: archive-wal.sh SRC WALNAME DESTDIR
set -eu
umask 077
export LC_ALL=C

die() { printf 'WAL archive: %s\n' "$*" >&2; exit 1; }
[ "$#" -eq 3 ] || die 'expected SRC WALNAME DESTDIR'
source_file=$1
wal_name=$2
archive_dir=$3
case "$wal_name" in ''|*[!A-Za-z0-9.]*) die 'invalid archive filename characters' ;; esac
printf '%s\n' "$wal_name" | grep -Eq '^([0-9A-F]{24}(\.[0-9A-F]{8}\.backup|\.partial)?|[0-9A-F]{8}\.history)$' || die 'invalid archive filename'
[ -f "$source_file" ] && [ -r "$source_file" ] && [ ! -L "$source_file" ] || die 'source must be a readable regular file'
case "$archive_dir" in /*) ;; *) die 'archive directory must be absolute' ;; esac
[ -d "$archive_dir" ] && [ ! -L "$archive_dir" ] || die 'archive directory must be an existing real directory'
archive_dir=$(cd -P "$archive_dir" && pwd)
[ "$archive_dir" != / ] || die 'refusing filesystem root as archive directory'
target=$archive_dir/$wal_name.gz
temporary_file=
compare_file=
cleanup() {
  [ -z "$temporary_file" ] || rm -f -- "$temporary_file"
  [ -z "$compare_file" ] || rm -f -- "$compare_file"
}
trap cleanup 0
trap 'exit 1' HUP INT TERM

identical_existing() {
  [ -f "$target" ] && [ ! -L "$target" ] || return 1
  gzip -t "$target" || return 1
  compare_file=$(mktemp "$archive_dir/.compare-$wal_name.XXXXXX")
  gzip -dc "$target" > "$compare_file" || return 1
  cmp -s "$source_file" "$compare_file" || return 1
  # PostgreSQL may retry after a crash; acknowledge only persisted identical bytes.
  sync
}

if [ -e "$target" ] || [ -L "$target" ]; then
  identical_existing || die 'existing archive is different, corrupt, or unsafe'
  exit 0
fi

temporary_file=$(mktemp "$archive_dir/.$wal_name.XXXXXX")
gzip -n -c "$source_file" > "$temporary_file" || die 'compression failed'
gzip -t "$temporary_file" || die 'compressed archive verification failed'
sync || die 'archive could not be persisted'
# A hard link is an atomic, no-clobber publication on this same filesystem.
if ln "$temporary_file" "$target"; then
  sync || die 'published archive could not be persisted'
else
  identical_existing || die 'archive publication failed or collided with different bytes'
fi
