#!/usr/bin/env bash
# Installs the Cloud Browser server on an Ubuntu or Debian VPS. Safe to run again.
set -euo pipefail
DIR=${CB_DIR:-/opt/cloud-browser}
URL=${CB_URL:-https://raw.githubusercontent.com/bgdugugu-dot/absbot1/cloud-browser/setup-vps.sh}

unpack() {
  mkdir -p "$DIR"
  rm -rf "$DIR/server" # Only program files; your data is in a Docker volume
  sed '1,/^__PAYLOAD__$/d' "$0" | base64 -d | tar -xz --no-same-owner -C "$DIR"
}

make_env() {
  [ -f .env ] && return 0
  (umask 077; sed -e "s|^ACCESS_TOKEN=.*|ACCESS_TOKEN=$(openssl rand -hex 32)|" .env.example > .env)
}

# The names this VPS can be reached by. Two, in case one cannot get a certificate.
find_names() {
  local ip name names
  ip=$(curl -4fsS --max-time 10 https://api.ipify.org || curl -4fsS --max-time 10 https://ifconfig.me/ip)
  [[ $ip =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "Could not find this VPS's public IPv4 address."; exit 1; }
  names="${ip//./-}.sslip.io"
  for name in "$(hostname -f 2>/dev/null || true)" "$(getent hosts "$ip" | awk '{print $2}')"; do
    if [[ $name == *.*.* && ", $names," != *", $name,"* ]] \
      && curl -fsS --max-time 10 "https://dns.google/resolve?name=$name&type=A" | grep -q "\"data\": *\"$ip\""; then names="$name, $names"; fi
  done
  grep -v '^SITES=' .env > .env.new || true
  echo "SITES=$names" >> .env.new
  chmod 600 .env.new
  mv .env.new .env
}

healthy() {
  for _ in $(seq 40); do curl -fsS http://127.0.0.1:8080/health >/dev/null 2>&1 && return 0; sleep 2; done
  return 1
}

# Looks for a new version every 2 minutes and installs it when nobody is using the browser.
auto_update() {
  cat > /usr/local/sbin/cloud-browser-update <<UPDATE
#!/usr/bin/env bash
set -euo pipefail
exec 9>/run/cloud-browser-update.lock
flock -n 9 || exit 0
work=\$(mktemp -d)
trap 'rm -rf "\$work"' EXIT
curl -fsS --max-time 60 -o "\$work/setup.sh" "$URL" || exit 0
new=\$(sha256sum < "\$work/setup.sh")
[ "\$new" != "\$(cat "$DIR/.installed" 2>/dev/null)" ] || exit 0
CB_DIR="\$work/check" bash "\$work/setup.sh" --unpack-only || { echo "Incomplete download"; exit 0; }
[ "\$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8080/idle || true)" != 503 ] || exit 0
echo "Installing a new version"
CB_AUTO=1 CB_DIR="$DIR" bash "\$work/setup.sh"
UPDATE
  chmod 755 /usr/local/sbin/cloud-browser-update
  cat > /etc/systemd/system/cloud-browser-update.service <<UNIT
[Unit]
Description=Update the Cloud Browser server
After=network-online.target docker.service
[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/usr/local/sbin/cloud-browser-update
TimeoutStartSec=30min
UNIT
  cat > /etc/systemd/system/cloud-browser-update.timer <<UNIT
[Unit]
Description=Look for Cloud Browser updates
[Timer]
OnBootSec=2min
OnUnitInactiveSec=2min
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now cloud-browser-update.timer
}

if [ "${1:-}" = "--unpack-only" ]; then unpack; exit; fi
[ "$(id -u)" = 0 ] || { echo "Run it with: sudo bash $0"; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "Google Chrome for Linux needs a 64-bit PC processor (x86_64)."; exit 1; }
command -v apt-get >/dev/null || { echo "This script needs Ubuntu or Debian."; exit 1; }
if [ "${1:-}" = "--no-auto-update" ]; then
  systemctl disable --now cloud-browser-update.timer 2>/dev/null || true
  rm -f /etc/systemd/system/cloud-browser-update.{timer,service} /usr/local/sbin/cloud-browser-update
  systemctl daemon-reload
  echo "Automatic updates are off."
  exit
fi

echo "== 1/4 Tools"
if [ -z "${CB_AUTO:-}" ]; then
  apt-get update -q
  apt-get install -yq curl ca-certificates openssl iproute2
fi
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
docker compose version >/dev/null 2>&1 || { echo "Docker is installed without the Compose plugin. Install docker-compose-plugin, then run this again."; exit 1; }

# Room for heavy pages: without swap, a VPS that runs out of memory stops answering.
if [ -z "$(swapon --noheadings --show)" ] && [ ! -e /swapfile ] && [ "$(df --output=avail -m / | tail -1)" -gt 6000 ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile \
    && echo '/swapfile none swap sw 0 0' >> /etc/fstab || { rm -f /swapfile; echo "No swap was added; carrying on."; }
fi
# Keeps the speed up on mobile networks that lose packets.
if modprobe tcp_bbr 2>/dev/null; then
  echo tcp_bbr > /etc/modules-load.d/cloud-browser.conf
  printf 'net.core.default_qdisc=fq\nnet.ipv4.tcp_congestion_control=bbr\n' > /etc/sysctl.d/61-cloud-browser-speed.conf
  sysctl -q -p /etc/sysctl.d/61-cloud-browser-speed.conf || true
fi

echo "== 2/4 Files"
unpack
sha256sum < "$0" > "$DIR/.installed" # Before the rest, so that a bad version is not tried again and again
cd "$DIR"
make_env
find_names
if [ -z "$(docker compose ps -q https 2>/dev/null)" ]; then
  used=$(ss -Hltnp '( sport = :80 or sport = :443 )')
  if [ -n "$used" ]; then
    echo "Another program already uses port 80 or 443, so nothing was started:"
    echo "$used"
    echo "Send these lines to Claude."
    exit 1
  fi
fi

echo "== 3/4 Browser (the first build takes a few minutes)"
docker compose build --build-arg "CHROME_MONTH=$(date +%Y-%m)" browser
docker compose up -d --force-recreate
if ! healthy; then
  docker compose logs --tail 30
  if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; then
    echo "If the log says 'No usable sandbox', this VPS blocks the feature that Chromium's sandbox needs."
    echo "Allowing it relaxes one Ubuntu protection for every program on this VPS."
    read -rp "Allow it? [y/N] " yes </dev/tty
    if [ "$yes" = y ]; then
      echo 'kernel.apparmor_restrict_unprivileged_userns=0' > /etc/sysctl.d/60-cloud-browser.conf
      sysctl -p /etc/sysctl.d/60-cloud-browser.conf
      docker compose restart
    fi
  fi
  healthy || { echo "The browser did not start. Send the log above to Claude."; exit 1; }
fi

docker image prune -f >/dev/null

echo "== 4/4 HTTPS certificate (up to 3 minutes)"
if command -v ufw >/dev/null && ufw status | grep -q "^Status: active"; then ufw allow 80,443/tcp; fi
ADDRESS=""
SITES=$(sed -n 's/^SITES=//p' .env)
for _ in $(seq 36); do
  for name in ${SITES//,/ }; do
    if curl -fsS --max-time 5 "https://$name/health" >/dev/null 2>&1; then ADDRESS="https://$name"; break 2; fi
  done
  sleep 5
done
if [ -z "$ADDRESS" ]; then
  docker compose logs --tail 40 https
  echo "No HTTPS certificate yet. Send the lines above to Claude."
  exit 1
fi

if [ "${1:-}" = "--auto-update" ]; then auto_update; fi
[ -z "${CB_AUTO:-}" ] || { echo "Updated"; exit 0; } # Keeps the token out of the system log

echo
echo "Done. Enter these two values in the app's Settings:"
echo
echo "Address: $ADDRESS"
echo "Token:   $(sed -n 's/^ACCESS_TOKEN=//p' .env)"
echo
echo "Keep the token secret: it is the only lock on your browser."
exit 0
__PAYLOAD__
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
d/e7+9397n53v7vf3e/u92m//w8+aXtPABgBAA==
