#!/bin/bash

# Puts eSound on your own domain through a free, permanent Cloudflare tunnel.
# macOS only. With Docker, see "Use your own domain" in README.md.
#
#   ./setup-domain.sh music.example.com
#
# It runs next to the temporary trycloudflare.com tunnel, which keeps working.

set -e

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
LABEL="com.esound.domain"
PLIST_PATH="$HOME/Library/LaunchAgents/$LABEL.plist"
TOKEN_FILE="$DIR/.tunnel-token"
LOG_FILE="$DIR/domain-tunnel.log"
HOST="$1"

if ! [[ "$HOST" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
    echo "Usage: ./setup-domain.sh <address>, for example ./setup-domain.sh music.example.com"
    exit 1
fi

CLOUDFLARED="$(command -v cloudflared || true)"
if [ -z "$CLOUDFLARED" ]; then
    echo "cloudflared is not installed. Install it with: brew install cloudflared"
    exit 1
fi
if ! "$CLOUDFLARED" tunnel run --help 2>&1 | grep -q -- "--token-file"; then
    echo "Your cloudflared is too old. Update it with: brew upgrade cloudflared"
    exit 1
fi

if [ ! -s "$TOKEN_FILE" ]; then
    echo "Paste the tunnel token from Cloudflare, or the whole install command it shows."
    echo "It stays hidden as you paste. Then press Return."
    read -rs PASTED
    TOKEN="$(printf '%s' "$PASTED" | grep -oE 'eyJ[A-Za-z0-9+/_=-]{50,}' | head -1 || true)"
    if [ -z "$TOKEN" ]; then
        echo "That doesn't contain a tunnel token. It is a long text starting with eyJ."
        exit 1
    fi
    # Anyone with this token can run the tunnel, so only you may read it.
    (umask 077 && printf '%s' "$TOKEN" > "$TOKEN_FILE")
fi

mkdir -p "$HOME/Library/LaunchAgents"
cat << EOF > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>$CLOUDFLARED</string>
        <string>tunnel</string>
        <string>--no-autoupdate</string>
        <string>run</string>
        <string>--token-file</string>
        <string>$TOKEN_FILE</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardErrorPath</key>
    <string>$LOG_FILE</string>
    <key>StandardOutPath</key>
    <string>$LOG_FILE</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load "$PLIST_PATH"
echo "$HOST" > "$DIR/.domain"

echo "Checking https://$HOST ..."
for _ in $(seq 1 15); do
    if curl -fs --max-time 5 "https://$HOST/api/status" > /dev/null; then
        echo "✅ eSound is live at https://$HOST"
        exit 0
    fi
    sleep 2
done

echo "The tunnel is set up, but https://$HOST doesn't answer yet. Check that:"
echo "  - the domain is Active in Cloudflare (this can take up to 24 hours)"
echo "  - the tunnel has a route from $HOST to http://localhost:3000"
echo "  - $LOG_FILE shows no errors"
exit 1
