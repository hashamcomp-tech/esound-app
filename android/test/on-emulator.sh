#!/usr/bin/env bash
# Runs all tests that need a phone, on a connected emulator.
set -uo pipefail
cd "$(dirname "$0")/.."
out=build/phone-test
mkdir -p $out
adb logcat -c
failed=0
# A slow emulator shows "Pixel Launcher isn't responding" over the app.
adb shell settings put global hide_error_dialogs 1
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null

adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w xyz.imbex.esound.debug.test/xyz.imbex.esound.TestRunner | tee $out/result.txt
grep -q "^OK" $out/result.txt || failed=1
adb logcat -d > $out/debug.log
adb pull /sdcard/Android/data/xyz.imbex.esound.debug/files/screenshots $out || true
adb shell am force-stop xyz.imbex.esound.debug

# A failed test can leave the screen off
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard

bash test/release-smoke.sh "$1" || failed=1
adb logcat -d > $out/release.log
for log in $out/debug.log $out/release.log; do
  echo "== $log"
  grep -E "PhoneTest|AudioFinder|YtdlpUpdater|SongSaver|PlaybackService|E AndroidRuntime" $log | grep -v "	at " | cut -c1-400 | tail -80
done
exit $failed
