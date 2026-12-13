#!/bin/bash

# eSound Cloud Tunnel Setup
# Creates a persistent Cloudflare tunnel so you can access eSound from anywhere

PLIST_PATH="$HOME/Library/LaunchAgents/com.esound.tunnel.plist"
LOG_DIR="$HOME/esound"

echo "Setting up eSound cloud tunnel..."

mkdir -p "$HOME/Library/LaunchAgents"

cat << EOF > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.esound.tunnel</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/local/bin/cloudflared</string>
        <string>tunnel</string>
        <string>--url</string>
        <string>http://localhost:3000</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardErrorPath</key>
    <string>$LOG_DIR/tunnel.log</string>
    <key>StandardOutPath</key>
    <string>$LOG_DIR/tunnel.log</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null
launchctl load "$PLIST_PATH"

echo "✅ Tunnel service started!"
echo ""
echo "Fetching your public URL (wait a few seconds)..."
sleep 5

# Read the URL from the log
TUNNEL_URL=$(grep -o 'https://[a-zA-Z0-9-]*\.trycloudflare\.com' "$LOG_DIR/tunnel.log" | tail -1)

if [ -n "$TUNNEL_URL" ]; then
    echo ""
    echo "=========================================="
    echo "  Your eSound public URL:"
    echo "  $TUNNEL_URL"
    echo "=========================================="
    echo ""
    echo "Open this URL on your phone from ANYWHERE!"
    echo "Bookmark it or add it to your home screen."
else
    echo ""
    echo "URL not ready yet. Check it with:"
    echo "  grep 'trycloudflare.com' ~/esound/tunnel.log"
fi
