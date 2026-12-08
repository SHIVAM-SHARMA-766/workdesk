#!/usr/bin/env bash
# Monthly restore drill: prove the newest backup actually restores.
# Takes a fresh backup, restores that dump into a scratch database, compares row counts
# of key tables with the live database, then drops the scratch database.
# Runs as root (systemd); uses the postgres superuser for create/drop.
set -euo pipefail
# Take a fresh backup first: this also exercises the upload path, and makes the
# row-count comparison meaningful.
systemctl start workdesk-backup.service
DUMP=$(find /var/lib/workdesk/backup -maxdepth 1 -name 'workdesk-*.dump' -printf '%T@ %p\n' | sort -rn | head -1 | cut -d' ' -f2-)
[ -n "$DUMP" ] || { echo "no local dump found"; exit 1; }
SCRATCH=workdesk_restore_drill
TMP=$(mktemp /tmp/drill-XXXXXX.dump)
trap 'rm -f "$TMP"; sudo -u postgres dropdb --if-exists "$SCRATCH" >/dev/null 2>&1 || true' EXIT
install -m 0644 "$DUMP" "$TMP"

sudo -u postgres dropdb --if-exists "$SCRATCH"
sudo -u postgres createdb "$SCRATCH"
sudo -u postgres pg_restore --no-owner --exit-on-error --dbname="$SCRATCH" "$TMP"

fail=0
for t in users mailboxes tickets messages attachments tags activity; do
  live=$(sudo -u postgres psql -tAc "SELECT count(*) FROM $t" workdesk)
  restored=$(sudo -u postgres psql -tAc "SELECT count(*) FROM $t" "$SCRATCH")
  # Live may have grown since the dump; restored must not exceed it and must not be empty when live is not.
  if [ "$restored" -gt "$live" ] || { [ "$live" -gt 0 ] && [ "$restored" -eq 0 ]; }; then
    echo "MISMATCH $t: live=$live restored=$restored"; fail=1
  else
    echo "ok $t: live=$live restored=$restored"
  fi
done
[ $fail -eq 0 ] && echo "restore drill passed: $(basename "$DUMP")" || { echo "restore drill FAILED"; exit 1; }
