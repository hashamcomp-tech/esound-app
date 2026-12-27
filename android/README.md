# eSound for Android

The eSound website as an app. It shows the real website (https://music.imbex.xyz), so the account, the library and every page are the same, and a change to the website reaches the app without an update. Playing is the app's own, and needs neither the page nor the server:

- **`playback/PhonePlayer.kt`** has the queue, and plays on with the phone locked or the app's screen closed. For You and Discover go on with songs that YouTube Music recommends (`youtube/YouTubeMusic.kt`).
- **`assets/phone.js`** runs in the page before the website's own scripts. It passes what is tapped to the app's player and shows what that is playing. It relies on names in `public/app.js`, listed at its top, so check it when those change.
- **`site/Site.kt`** holds the page and handles its messages.
- **Audio** comes from the phone's own copy, or else straight from YouTube (`playback/SongAudio.kt`). The eSound server is the last resort for playing. YouTube songs are found with one direct request (`youtube/DirectLookup.kt`), which takes under a second and is also made ahead for the first songs of a list. When that fails, by `yt-dlp`, which runs on the phone through [youtubedl-android](https://github.com/yausername/youtubedl-android) (`youtube/AudioFinder.kt`). It first tries without JavaScript, which is much faster, then in full.
- **When YouTube changes** and songs stop loading, the app fetches a newer `yt-dlp` from its GitHub releases by itself, and checks once a day (`youtube/YtdlpUpdater.kt`).
- **Saved songs** are kept in the app's own storage and play without internet. They are copied from the server where it has them. Uninstalling the app deletes them.
- **Version 1** had no account. Its songs, playlists and history are moved into the account of the first person who signs in (`data/OldLibrary.kt`).

## Build

Needs JDK 17 or newer and the Android SDK (`ANDROID_HOME`).

```bash
./gradlew :app:testDebugUnitTest   # tests
./gradlew :app:assembleRelease     # app/build/outputs/apk/release/
```

Android only installs an update over an existing app when both are signed with the same key. Put the key's details in `keystore.properties` here (ignored by git): `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. Raise `versionCode` in `app/build.gradle.kts` for each update.

`test/on-emulator.sh` runs the website from this repository and uses the app with it on an emulator. GitHub runs it for every change in this folder or in `public/`.

youtubedl-android is licensed under GPL-3.0, so a copy of this app given to others has to come with its source code under the same license.
