#!/bin/bash

# Makes this Mac fetch the songs YouTube won't give your eSound server.
#
#   ./setup-home.sh https://music.example.com
#
# It asks for the key, which `sudo bash setup-server.sh home` shows on the server.

set -euo pipefail

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
SERVER="${1:-}"
SETTINGS="$DIR/.home-worker.json"
PLIST_PATH="$HOME/Library/LaunchAgents/com.esound.home.plist"

if ! [[ "$SERVER" =~ ^https://[A-Za-z0-9.-]+/?$ ]]; then
    echo "Usage: ./setup-home.sh https://music.example.com"
    exit 1
fi

echo "Paste the key from the server. It stays hidden. Then press Return."
read -rs KEY
if ! [[ "$KEY" =~ ^[0-9a-f]{64}$ ]]; then
    echo "That isn't a key. It is 64 letters and numbers."
    exit 1
fi

( umask 077; printf '{ "server": "%s", "key": "%s" }\n' "$SERVER" "$KEY" > "$SETTINGS.new" )
mv "$SETTINGS.new" "$SETTINGS"

NODE_PATH="$(command -v node)"
mkdir -p "$HOME/Library/LaunchAgents"
cat << PLIST > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.esound.home</string>
    <key>ProgramArguments</key>
    <array>
        <string>$NODE_PATH</string>
        <string>$DIR/home-worker.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$DIR</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>$(dirname "$NODE_PATH"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardErrorPath</key>
    <string>$DIR/home-worker.log</string>
    <key>StandardOutPath</key>
    <string>$DIR/home-worker.log</string>
</dict>
</plist>
PLIST

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load "$PLIST_PATH"

echo "This Mac now fetches blocked songs for $SERVER whenever it is on and you are logged in."
echo "To stop it: launchctl unload $PLIST_PATH"
