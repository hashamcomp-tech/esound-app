#!/usr/bin/env bash
# Checks on a connected emulator that the shrunk release build starts, and
# plays a song shared from YouTube. The app's own tests use the debug build.
# YouTube refuses audio to most data centers. Its refusal passes too, because
# it shows that yt-dlp runs in this build.
set -euo pipefail
apk=$1
app=xyz.imbex.esound

adb install -r "$apk"
adb logcat -c
adb shell am start -W -n $app/.MainActivity -a android.intent.action.SEND -t text/plain \
  --es android.intent.extra.TEXT "https://youtu.be/A2VpR8HahKc"

tap() {
  local bounds
  for _ in $(seq 30); do
    adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || true
    bounds=$(adb shell cat /sdcard/ui.xml | grep -oE "text=\"$1\"[^>]*bounds=\"[^\"]*\"" | head -1 | grep -oE '[0-9]+' | tail -4 | tr '\n' ' ') || true
    if [ -n "$bounds" ]; then
      read -r x1 y1 x2 y2 <<< "$bounds"
      adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))
      return
    fi
    sleep 1
  done
  echo "\"$1\" is not on the screen" >&2
  return 1
}

tap "One More Time"
for _ in $(seq 90); do
  if adb shell dumpsys media_session | grep -A12 "$app" | grep -qE "state=(PLAYING|3)"; then
    echo "The release build plays"
    exit 0
  fi
  if adb logcat -d -s AudioFinder | grep -q "not a bot"; then
    echo "The release build asked YouTube for audio, and YouTube refused this computer"
    exit 0
  fi
  sleep 2
done
echo "The release build didn't play" >&2
exit 1
