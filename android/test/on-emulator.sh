#!/usr/bin/env bash
# Runs all tests that need a phone, on a connected emulator. The website runs on
# this computer, from this repository (needs `npm ci` there and curl).
set -uo pipefail
cd "$(dirname "$0")/.."
out=build/phone-test
mkdir -p $out
site=http://localhost:3123
failed=0

data=$(mktemp -d)
(cd .. && exec env PORT=3123 ESOUND_DATA_DIR="$data" node server.js) > $out/website.log 2>&1 &
website=$!
trap 'kill $website 2> /dev/null; rm -rf "$data"' EXIT
curl -sf --retry 20 --retry-connrefused --retry-delay 1 $site/api/status > /dev/null
token=$(curl -sf $site/api/auth/signup -H 'Content-Type: application/json' \
  -d '{"username":"listener","email":"listener@example.com","password":"secret123"}' | grep -oE '"token":"[^"]+"' | cut -d'"' -f4)
curl -sf $site/api/upload -H "Authorization: Bearer $token" -F title=Uploaded -F artist=Someone -F duration=60 \
  -F audio=@app/src/androidTest/assets/song.m4a > /dev/null || { echo "Could not fill the website"; exit 1; }
curl -sf $site/api/auth/signup -H 'Content-Type: application/json' \
  -d '{"username":"collector","email":"collector@example.com","password":"secret123"}' > /dev/null
node test/fill-website.js "$data" collector app/src/androidTest/assets/song.m4a || { echo "Could not fill the website"; exit 1; }
adb reverse tcp:3123 tcp:3123

adb logcat -c
# A slow emulator shows "Pixel Launcher isn't responding" over the app.
adb shell settings put global hide_error_dialogs 1
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null

run() {
  adb shell am instrument -w -e class "$1" xyz.imbex.esound.debug.test/xyz.imbex.esound.TestRunner | tee -a $out/result.txt | tee $out/last.txt
  grep -q "^OK" $out/last.txt || failed=1
  # A failed test can leave the screen off
  adb shell input keyevent KEYCODE_WAKEUP
  adb shell wm dismiss-keyguard
}

adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
run xyz.imbex.esound.YtdlpTest
run xyz.imbex.esound.BigLibraryTest
adb shell pm clear xyz.imbex.esound.debug > /dev/null
run xyz.imbex.esound.PhoneTest
if [ $failed = 0 ]; then
  adb reverse --remove tcp:3123
  run xyz.imbex.esound.OfflineTest
  adb reverse tcp:3123 tcp:3123
fi
adb logcat -d > $out/debug.log
adb pull /sdcard/Android/data/xyz.imbex.esound.debug/files/screenshots $out || true
adb shell am force-stop xyz.imbex.esound.debug

bash test/release-smoke.sh "$1" || failed=1
adb logcat -d > $out/release.log
for log in $out/debug.log $out/release.log; do
  echo "== $log"
  grep -E " (PhoneTest|AudioFinder|YtdlpUpdater|Song[A-Z][a-z]+|PhonePlayer|ESoundApp|AppViewModel|YouTubeSource|MediaFocusControl) *:|E AndroidRuntime" $log | grep -v "	at " | cut -c1-600 | tail -90
done
# Small copies of the screenshots, for whoever can only read this log
for picture in $out/screenshots/*.png; do
  echo "picture $(basename "$picture" .png) $(convert "$picture" -resize 400x -quality 45 jpg:- | base64 -w0)"
done
exit $failed
