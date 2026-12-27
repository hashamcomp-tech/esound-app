#!/bin/bash

# Runs eSound on a rented Ubuntu server, such as an Oracle Cloud free one.
#
#   sudo bash setup-server.sh           Install eSound, start it and keep it updated
#   sudo bash setup-server.sh tunnel    Connect it to your own domain
#   sudo bash setup-server.sh home      Show the key for setup-home.sh, which makes
#                                       a Mac fetch the songs YouTube blocks here
#
# Nothing is opened to the internet: eSound listens on the server itself, and
# visitors arrive through the Cloudflare tunnel.

set -euo pipefail

REPO="${ESOUND_REPO:-https://github.com/hashamcomp-tech/esound-app.git}"
DIR="/opt/esound"
ENV_FILE="$DIR/.env"

if [ "$(id -u)" != 0 ]; then
    echo "Run this with sudo."
    exit 1
fi

wait_until_up() {
    curl -fsS -o /dev/null --retry 30 --retry-delay 2 --retry-all-errors http://127.0.0.1:3000/api/status
}

# Replaces one line of .env and keeps the rest
set_env() {
    touch "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    { grep -v "^$1=" "$ENV_FILE" || true; echo "$1=$2"; } > "$ENV_FILE.new"
    chmod 600 "$ENV_FILE.new"
    mv "$ENV_FILE.new" "$ENV_FILE"
}

install_esound() {
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y ca-certificates curl git
    docker compose version > /dev/null 2>&1 || apt-get install -y docker.io docker-buildx docker-compose-v2
    systemctl enable --now docker

    [ -d "$DIR/.git" ] || git clone "$REPO" "$DIR"
    cd "$DIR"
    set_env BIND_ADDRESS 127.0.0.1
    docker compose up -d --build
    wait_until_up

    cat > /etc/systemd/system/esound-update.service << EOF
[Unit]
Description=Update eSound and yt-dlp
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/bash $DIR/setup-server.sh update
EOF
    cat > /etc/systemd/system/esound-update.timer << EOF
[Unit]
Description=Update eSound every night

[Timer]
OnCalendar=*-*-* 22:30 UTC
Persistent=true

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --now esound-update.timer
    echo "eSound is running on this server."
}

update_esound() {
    cd "$DIR"
    git pull --ff-only
    docker tag esound esound:previous
    YTDLP_REFRESH="$(date +%F)" docker compose build --pull
    docker compose up -d
    if ! wait_until_up; then
        echo "The new version doesn't answer, so the previous one is being put back."
        docker tag esound:previous esound
        docker compose up -d --no-build
        wait_until_up
        exit 1
    fi
    docker image prune -f > /dev/null
}

connect_tunnel() {
    echo "Paste the tunnel token from Cloudflare, or the whole install command it shows."
    echo "It stays hidden as you paste. Then press Return."
    local pasted token
    read -rs pasted
    token="$(printf '%s' "$pasted" | grep -oE 'eyJ[A-Za-z0-9+/_=-]{50,}' | head -1 || true)"
    if [ -z "$token" ]; then
        echo "That doesn't contain a tunnel token. It is a long text starting with eyJ."
        exit 1
    fi
    cd "$DIR"
    set_env TUNNEL_TOKEN "$token"
    set_env COMPOSE_PROFILES domain
    docker compose up -d
    echo "Connected. Cloudflare should show the tunnel as Healthy within a minute."
}

show_home_key() {
    cd "$DIR"
    docker compose exec -T -u node esound node scripts/home-key.js
}

case "${1:-install}" in
    install) install_esound ;;
    update)  update_esound ;;
    tunnel)  connect_tunnel ;;
    home)    show_home_key ;;
    *)       echo "Usage: sudo bash setup-server.sh [tunnel|home|update]"; exit 1 ;;
esac
