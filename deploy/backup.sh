#!/usr/bin/env bash
# Nightly backup: Postgres custom-format dump + attachments tarball, uploaded to
# OCI Object Storage through a write-only pre-authenticated request (PAR).
# The PAR cannot list or read, so a compromised VM cannot fetch old backups.
# Retention is a bucket lifecycle rule (see scripts/oci-phoenix-setup.sh).
#
# Env (from /etc/workdesk/backup.env): BACKUP_PAR_URL — bucket PAR ending in /o/
set -euo pipefail

: "${BACKUP_PAR_URL:?BACKUP_PAR_URL not set}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=/var/lib/workdesk/backup
LOCAL_KEEP=3
mkdir -p "$WORK"
cd "$WORK"

DB="workdesk-$STAMP.dump"
pg_dump --format=custom --compress=6 --no-owner --dbname=workdesk --file="$DB"
pg_restore --list "$DB" > /dev/null   # fail now if the dump is unreadable

FILES=""
if [ -d /var/lib/workdesk/files ] && [ -n "$(ls -A /var/lib/workdesk/files 2>/dev/null)" ]; then
  FILES="files-$STAMP.tar.gz"
  tar -C /var/lib/workdesk -czf "$FILES" files
fi

upload() {
  local f=$1
  curl --fail --silent --show-error --retry 3 --retry-delay 5 \
    --upload-file "$f" "${BACKUP_PAR_URL%/}/daily/$f"
  echo "uploaded $f ($(du -h "$f" | cut -f1))"
}
upload "$DB"
if [ -n "$FILES" ]; then upload "$FILES"; fi

# Keep a few local copies for fast restores; older ones live only in the bucket.
prune() { find . -maxdepth 1 -name "$1" -printf '%T@ %p\n' | sort -rn | tail -n +$((LOCAL_KEEP + 1)) | cut -d' ' -f2- | xargs -r rm -f --; }
prune 'workdesk-*.dump'
prune 'files-*.tar.gz'
echo "backup $STAMP done"
