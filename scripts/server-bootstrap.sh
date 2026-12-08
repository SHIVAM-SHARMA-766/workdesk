#!/usr/bin/env bash
# One-time setup of the Phoenix e2-micro-1 VM (Ubuntu 22.04, x86_64, 1 GB RAM).
# Idempotent: safe to re-run. Run from the laptop:
#
#   scp -i ~/.ssh/oci-ampere -r deploy scripts/server-bootstrap.sh ubuntu@129.146.47.130:/tmp/wd/
#   ssh -i ~/.ssh/oci-ampere ubuntu@129.146.47.130 'sudo bash /tmp/wd/server-bootstrap.sh /tmp/wd/deploy'
#
# (or simply: make bootstrap)
set -euo pipefail
DEPLOY_DIR=${1:?usage: server-bootstrap.sh <path-to-deploy-dir>}
[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
# needrestart (Ubuntu 22.04) otherwise restarts services mid-run, which can drop
# the SSH session driving this script. List only; reboot later if needed.
export NEEDRESTART_MODE=l
log() { printf '\n==> %s\n' "$*"; }

log "Timezone UTC, locale fix"
timedatectl set-timezone UTC
locale-gen en_IN.UTF-8 >/dev/null 2>&1 || true

log "2 GB swap (1 GB RAM is tight for Postgres + app + apt)"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
cat > /etc/sysctl.d/90-workdesk.conf <<'EOF'
vm.swappiness = 10
vm.vfs_cache_pressure = 50
EOF
sysctl --system >/dev/null

log "Base packages + unattended security upgrades"
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg lsb-release unattended-upgrades \
  debian-keyring debian-archive-keyring apt-transport-https netfilter-persistent iptables-persistent >/dev/null
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null

log "PostgreSQL 17 + pgvector (PGDG repo)"
if [ ! -f /etc/apt/sources.list.d/pgdg.list ]; then
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
fi

log "Caddy (official repo)"
if [ ! -f /etc/apt/sources.list.d/caddy-stable.list ]; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
fi
apt-get update -qq
apt-get install -y -qq postgresql-17 postgresql-17-pgvector caddy >/dev/null

install -m 0644 "$DEPLOY_DIR/postgresql-workdesk.conf" /etc/postgresql/17/main/conf.d/workdesk.conf
systemctl restart postgresql

log "workdesk OS user, directories"
id workdesk >/dev/null 2>&1 || useradd --system --home /var/lib/workdesk --shell /usr/sbin/nologin workdesk
install -d -o workdesk -g workdesk -m 0750 /var/lib/workdesk /var/lib/workdesk/files /var/lib/workdesk/backup
install -d -o root -g root -m 0755 /opt/workdesk /opt/workdesk/releases
install -d -o root -g root -m 0700 /etc/workdesk

log "Database role + db (peer auth over the Unix socket, no password)"
sudo -u postgres psql -qtc "SELECT 1 FROM pg_roles WHERE rolname='workdesk'" | grep -q 1 \
  || sudo -u postgres psql -qc "CREATE ROLE workdesk LOGIN"
sudo -u postgres psql -qtc "SELECT 1 FROM pg_database WHERE datname='workdesk'" | grep -q 1 \
  || sudo -u postgres psql -qc "CREATE DATABASE workdesk OWNER workdesk"
sudo -u postgres psql -q -d workdesk -c "CREATE EXTENSION IF NOT EXISTS vector"

log "Environment file"
if [ ! -f /etc/workdesk/workdesk.env ]; then
  sed "s|^WORKDESK_MASTER_KEY=.*|WORKDESK_MASTER_KEY=$(openssl rand -base64 32)|" \
    "$DEPLOY_DIR/workdesk.env.example" > /etc/workdesk/workdesk.env
  chmod 0600 /etc/workdesk/workdesk.env
  echo "!! Generated a new WORKDESK_MASTER_KEY in /etc/workdesk/workdesk.env."
  echo "!! Copy it into ~/shivam/creds/.env now — without it, 2FA seeds and mailbox passwords cannot be decrypted."
fi
[ -f /etc/workdesk/backup.env ] || { echo "BACKUP_PAR_URL=" > /etc/workdesk/backup.env; chmod 0640 /etc/workdesk/backup.env; chgrp workdesk /etc/workdesk/backup.env; }
chmod 0750 /etc/workdesk && chgrp workdesk /etc/workdesk

log "systemd units, backup script, Caddy config"
install -m 0644 "$DEPLOY_DIR/workdesk.service" "$DEPLOY_DIR/workdesk-backup.service" "$DEPLOY_DIR/workdesk-backup.timer" \
  "$DEPLOY_DIR/workdesk-restore-drill.service" "$DEPLOY_DIR/workdesk-restore-drill.timer" /etc/systemd/system/
install -m 0755 "$DEPLOY_DIR/backup.sh" /opt/workdesk/backup.sh
install -m 0755 "$DEPLOY_DIR/restore-drill.sh" /opt/workdesk/restore-drill.sh
install -m 0644 "$DEPLOY_DIR/Caddyfile" /etc/caddy/Caddyfile
install -d -o caddy -g caddy /var/log/caddy
systemctl daemon-reload
systemctl enable workdesk.service workdesk-backup.timer workdesk-restore-drill.timer >/dev/null
systemctl start workdesk-backup.timer workdesk-restore-drill.timer
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
chown -R caddy:caddy /var/log/caddy
systemctl reload caddy || systemctl restart caddy

log "Admin wrapper: sudo workdesk-admin <command> runs the binary as the workdesk user with its env"
cat > /usr/local/bin/workdesk-admin <<'EOF2'
#!/usr/bin/env bash
set -euo pipefail
[ "$(id -u)" -eq 0 ] || exec sudo "$0" "$@"
set -a; . /etc/workdesk/workdesk.env; set +a
cd /var/lib/workdesk
exec setpriv --reuid=workdesk --regid=workdesk --init-groups /opt/workdesk/current/workdesk "$@"
EOF2
chmod 0755 /usr/local/bin/workdesk-admin

log "Host firewall: allow 80/443 (OCI Ubuntu images REJECT everything but 22 by default)"
for port in 80 443; do
  iptables -C INPUT -p tcp -m state --state NEW --dport "$port" -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 5 -p tcp -m state --state NEW --dport "$port" -j ACCEPT
done
netfilter-persistent save >/dev/null

log "Done. Next: make deploy (from the laptop), then create the owner on the VM:"
echo "  sudo workdesk-admin user create -email you@example.com"
