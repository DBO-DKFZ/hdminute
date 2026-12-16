#!/bin/bash
# Installs or updates Heidelberg Prevention Minute on the Debian 12 VM.
# Run from a checkout of the repo:  sudo -E ./deploy/install.sh
# Safe to re-run: on later runs it updates the code and restarts the app; data in /var/lib/hdminute is never touched.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Run with sudo -E"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEP="$SRC/deploy"
APP=/opt/hdminute
DATA=/var/lib/hdminute
BACKUP=/var/lib/hdminute-backup

echo "== Proxy"
install -m 644 "$DEP/95proxy" /etc/apt/apt.conf.d/95proxy
install -m 644 "$DEP/proxy.sh" /etc/profile.d/proxy.sh
. /etc/profile.d/proxy.sh

echo "== Packages"
apt-get update
apt-get install -y nginx ssl-cert sqlite3 build-essential python3 curl rsync ca-certificates
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "== User and folders"
id hdminute >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin hdminute
mkdir -p "$APP" "$DATA" "$BACKUP"

echo "== Code"
rsync -a --delete --exclude .git --exclude node_modules --exclude data "$SRC/" "$APP/"
chown -R hdminute: "$APP" "$DATA" "$BACKUP"
cd "$APP"
rm -rf "$APP/node_modules"          # clean start, also clears leftovers of an aborted run
# HOME=$APP: npm keeps its cache in /opt/hdminute/.npm, not in the caller's home folder
sudo -u hdminute -E HOME="$APP" npm ci --omit=dev
sudo -u hdminute -E HOME="$APP" npm test

echo "== Service"
if [ ! -f /etc/systemd/system/hdminute.service ]; then
  # First install: keep the admin password out of the repo, ask for it here.
  read -rsp "Password for the first 'admin' account: " PW; echo
  sed "s|^Environment=ADMIN_PASSWORD=.*|Environment=ADMIN_PASSWORD=$PW|" "$DEP/hdminute.service" > /etc/systemd/system/hdminute.service
  chmod 600 /etc/systemd/system/hdminute.service
  echo "After logging in and changing the password, delete the ADMIN_PASSWORD line from /etc/systemd/system/hdminute.service"
fi
systemctl daemon-reload
systemctl enable hdminute
systemctl restart hdminute
sleep 2
curl -fsS -o /dev/null -w "App answers on :3000 with HTTP %{http_code}\n" http://127.0.0.1:3000/

echo "== Backup cron"
install -m 644 "$DEP/hdminute-backup.cron" /etc/cron.d/hdminute-backup

echo "== nginx"
# Own log folder for this site; logrotate deletes its logs after 7 days (privacy policy).
install -d -m 750 -o www-data -g adm /var/log/nginx/hdminute
install -m 644 "$DEP/logrotate-hdminute" /etc/logrotate.d/hdminute
install -m 644 "$DEP/nginx-hdminute.conf" /etc/nginx/sites-available/hdminute
CERT=$(awk '/ssl_certificate /{gsub(";","");print $2}' /etc/nginx/sites-available/hdminute)
if [ -f "$CERT" ]; then
  ln -sf /etc/nginx/sites-available/hdminute /etc/nginx/sites-enabled/hdminute
  rm -f /etc/nginx/sites-enabled/default
  if ! nginx -t; then
    # Put nginx back as it was, so a restart or reboot does not leave it unable to start.
    rm -f /etc/nginx/sites-enabled/hdminute
    [ -f /etc/nginx/sites-available/default ] && ln -sf /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default
    echo "nginx config test FAILED (see above): hdminute site disabled again, nothing reloaded."
    exit 1
  fi
  systemctl reload nginx
  echo "nginx is serving HTTPS."
else
  echo "nginx site NOT enabled yet: no certificate at $CERT."
  echo "Fix the certificate paths in deploy/nginx-hdminute.conf and re-run this script."
fi
curl -ksS -o /dev/null -w "nginx answers on https://127.0.0.1/ with HTTP %{http_code}\n" https://127.0.0.1/ || true

echo "== Done. Tell the IT Core Facility that the app is served over HTTPS on port 443 of this VM."
