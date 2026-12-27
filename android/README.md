# eSound for Android

An app that finds, plays and saves songs on the phone itself. It doesn't use the eSound server, account or library: the website and the app are separate.

- **Search, recommendations and "what plays next"** ask YouTube Music directly (`youtube/YouTubeMusic.kt`).
- **Audio** comes from `yt-dlp`, which runs on the phone through [youtubedl-android](https://github.com/yausername/youtubedl-android) (`youtube/AudioFinder.kt`). It first tries without JavaScript, which is much faster, then in full.
- **When YouTube changes** and songs stop loading, the app fetches a newer `yt-dlp` from its GitHub releases by itself, and checks once a day (`youtube/YtdlpUpdater.kt`).
- **Playback** is a media service, so it goes on with the phone locked or the app swiped away (`playback/PlaybackService.kt`).
- **Saved songs** are in the app's own storage. Uninstalling the app deletes them.

## Build

Needs JDK 17 or newer and the Android SDK (`ANDROID_HOME`).

```bash
./gradlew :app:testDebugUnitTest   # tests
./gradlew :app:assembleRelease     # app/build/outputs/apk/release/
```

Android only installs an update over an existing app when both are signed with the same key. Put the key's details in `keystore.properties` here (ignored by git): `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. Raise `versionCode` in `app/build.gradle.kts` for each update.

`test/on-emulator.sh` searches, plays and saves with the real YouTube on an emulator. GitHub runs it for every change in this folder.

youtubedl-android is licensed under GPL-3.0, so a copy of this app given to others has to come with its source code under the same license.
