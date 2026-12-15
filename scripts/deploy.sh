#!/usr/bin/env bash
# Ship a release binary to the Phoenix VM with health check and automatic rollback.
#
#   ./scripts/deploy.sh dist/workdesk-linux-amd64 <version>     (normally via: make deploy)
#
# Steps: upload → pre-deploy backup → install into releases/<version> → switch
# the `current` symlink → restart → poll /healthz → roll back the symlink if
# the new version is unhealthy. Migrations run on start, so they must stay
# backward compatible (expand first, contract in a later release).
set -euo pipefail

BIN=${1:?usage: deploy.sh <binary> <version>}
VERSION=${2:?usage: deploy.sh <binary> <version>}
HOST=${WORKDESK_HOST:-ubuntu@129.146.47.130}
KEY=${WORKDESK_SSH_KEY:-$HOME/.ssh/oci-ampere}
# A dead link ends the deploy after a minute instead of hanging it.
SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "$HOST")

[ -f "$BIN" ] || { echo "no binary at $BIN (run make release)"; exit 1; }
case "$VERSION" in *dirty*) echo "!! deploying a dirty tree ($VERSION)";; esac

echo "==> upload $VERSION"
# The link to the VM drops long transfers now and then: rsync resumes a
# partial upload (compressed), retried a few times before giving up.
for try in 1 2 3 4 5; do
  if rsync -z --partial --timeout=60 -e "ssh -i $KEY -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15" \
      "$BIN" "$HOST:/tmp/workdesk-$VERSION"; then
    break
  fi
  [ "$try" = 5 ] && { echo "!! upload failed 5 times"; exit 1; }
  echo "   upload interrupted; retrying ($try/5)"
  sleep 3
done

"${SSH[@]}" sudo bash -s -- "$VERSION" <<'REMOTE'
set -euo pipefail
# In a function, so a script cut short on the way runs nothing at all.
main() {
VERSION=$1
REL=/opt/workdesk/releases/$VERSION
PREV=""
[ -L /opt/workdesk/current ] && PREV=$(readlink -f /opt/workdesk/current)

if grep -q '^BACKUP_PAR_URL=.\+' /etc/workdesk/backup.env 2>/dev/null && [ -n "$PREV" ]; then
  echo "==> pre-deploy backup"
  systemctl start workdesk-backup.service
fi

echo "==> install $REL"
install -d -m 0755 "$REL"
install -m 0755 "/tmp/workdesk-$VERSION" "$REL/workdesk"
rm -f "/tmp/workdesk-$VERSION"
ln -sfn "$REL" /opt/workdesk/current.new && mv -T /opt/workdesk/current.new /opt/workdesk/current

echo "==> restart"
systemctl restart workdesk
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8080/healthz 2>/dev/null | grep -q "\"$VERSION\""; then
    echo "==> healthy: $VERSION"
    # Keep the five newest releases.
    ls -1dt /opt/workdesk/releases/*/ | tail -n +6 | xargs -r rm -rf --
    exit 0
  fi
  sleep 1
done

echo "!! $VERSION failed health check; last logs:"
journalctl -u workdesk -n 30 --no-pager || true
if [ -n "$PREV" ]; then
  echo "==> rolling back to $PREV"
  ln -sfn "$PREV" /opt/workdesk/current.new && mv -T /opt/workdesk/current.new /opt/workdesk/current
  systemctl restart workdesk
fi
exit 1
}
main "$@"
REMOTE

echo "==> public check"
curl -fsS --max-time 10 https://desk.dev2ops.in/healthz && echo || echo "!! public URL not answering yet (DNS/TLS/OCI ingress?)"
