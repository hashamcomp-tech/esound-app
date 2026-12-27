#!/usr/bin/env bash
# Checks on a connected emulator that the shrunk release build signs in to the
# website, plays, and asks YouTube for the songs of the library. The other tests use
# the debug build. YouTube refuses audio to most data centers. Its refusal passes
# too, because it shows that yt-dlp runs in this build.
set -euo pipefail
apk=$1
app=xyz.imbex.esound

adb install -r "$apk"
adb logcat -c
adb shell am start -W -n $app/.MainActivity -a android.intent.action.SEND -t text/plain \
  --es android.intent.extra.TEXT "https://youtu.be/A2VpR8HahKc"

# Taps the last thing on the screen that matches
tap() {
  local bounds
  for _ in $(seq 30); do
    adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || true
    bounds=$(adb shell cat /sdcard/ui.xml | grep -oE "<node[^>]*$1[^>]*>" | tail -1 | grep -oE 'bounds="[^"]*"' | grep -oE '[0-9]+' | tr '\n' ' ') || true
    if [ -n "$bounds" ]; then
      read -r x1 y1 x2 y2 <<< "$bounds"
      adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))
      return
    fi
    sleep 1
  done
  echo "$1 is not on the screen" >&2
  adb shell cat /sdcard/ui.xml >&2
  return 1
}

tap 'resource-id="login-username"'
adb shell input text listener
tap 'resource-id="login-password"'
adb shell input text secret123
adb shell input keyevent KEYCODE_ENTER

tap 'text="Uploaded"'
playing=
for _ in $(seq 20); do
  adb shell dumpsys media_session | grep -A20 "package=$app" | grep -qE "state=(PLAYING|3)" && playing=yes && break
  sleep 1
done
[ -n "$playing" ] || { echo "The release build didn't play" >&2; exit 1; }
echo "The release build plays"

for _ in $(seq 60); do
  if adb logcat -d -s AudioFinder | grep -qE "Found |not a bot|This video is unavailable"; then
    echo "The release build signed in, and asked YouTube for a song of the library"
    exit 0
  fi
  sleep 2
done
echo "The release build didn't ask YouTube for a song" >&2
exit 1
