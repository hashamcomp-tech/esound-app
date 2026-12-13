#!/bin/bash

# Find the absolute paths
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
NODE_PATH=$(which node)
PLIST_PATH="$HOME/Library/LaunchAgents/com.esound.server.plist"

echo "Setting up eSound to run automatically in the background..."

# Ensure the LaunchAgents directory exists
mkdir -p "$HOME/Library/LaunchAgents"

# Create the launchd property list file
cat << EOF > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.esound.server</string>
    <key>ProgramArguments</key>
    <array>
        <string>$NODE_PATH</string>
        <string>$DIR/server.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$DIR</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardErrorPath</key>
    <string>$DIR/server-error.log</string>
    <key>StandardOutPath</key>
    <string>$DIR/server-output.log</string>
</dict>
</plist>
EOF

# Reload the service
launchctl unload "$PLIST_PATH" 2>/dev/null
launchctl load "$PLIST_PATH"

echo "✅ Success!"
echo "The eSound server is now running silently in the background."
echo "It will automatically start whenever you log into your Mac."
echo ""
echo "To stop it in the future, run:"
echo "launchctl unload ~/Library/LaunchAgents/com.esound.server.plist"
