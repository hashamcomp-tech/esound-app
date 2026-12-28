# eSound for Android

eSound as an app of its own, with its own screens. It uses the accounts of the website (https://music.imbex.xyz), so both show the same songs and playlists.

- **The server** keeps logins, the list of saved songs, playlists and the list of played songs, and gives audio (`data/Server.kt`). A song saved in the app is saved in the account, so it shows on the website, and songs saved on the website show in the app within a minute. The phone has its own copy of those lists (`data/Library.kt`), so the app opens at once and without internet.
- **Search, suggestions and For You** ask YouTube Music from the phone (`youtube/YouTubeMusic.kt`, `youtube/Recommender.kt`).
- **Audio** comes from the phone's own copy, or else from the eSound server, the same way the website gets it: the server's copy, or what the server gets from YouTube, itself or through the computer at home (`playback/SongAudio.kt`). Only when the server can't give a song does the phone ask YouTube itself, in pieces (`playback/YouTubeSource.kt`).
- **Finding a song on YouTube** takes one direct request (`youtube/DirectLookup.kt`). When that fails, `yt-dlp` does it, which runs on the phone through [youtubedl-android](https://github.com/yausername/youtubedl-android) (`youtube/AudioFinder.kt`) and is much slower. When YouTube asks to "sign in to confirm you're not a bot" and the person has signed in to YouTube in Settings (`youtube/YouTubeAccount.kt`), yt-dlp finds the song with that account's cookies, as the Mac's yt-dlp does with its browser's. Otherwise the app does not try to get around that check. It leaves YouTube alone for ten minutes and plays the song in YouTube's own embedded player instead (`ui/YouTubeScreen.kt`), following [YouTube's rules for it](https://developers.google.com/youtube/terms/required-minimum-functionality): video visible, nothing over it, stops when the app is left. To be asked less, the app only looks up the song that is tapped and the next one in the queue.
- **`playback/PhonePlayer.kt`** has the queue, and plays on with the phone locked or the app's screen closed. For You and Discover go on with recommended songs.
- **When YouTube changes** and songs stop loading, the app fetches a newer `yt-dlp` from its GitHub releases by itself, and checks once a day (`youtube/YtdlpUpdater.kt`).
- **Saved songs** are kept in the app's own storage, by default only over Wi-Fi (`playback/SongKeeper.kt`). Uninstalling the app deletes them.
- **Older versions:** the login of version 2, which showed the website, is taken over (`data/Account.kt`). The library of version 1, which had no account, is moved into the account of the first person who signs in (`data/OldLibrary.kt`).

## Build

Needs JDK 17 or newer and the Android SDK (`ANDROID_HOME`).

```bash
./gradlew :app:testDebugUnitTest   # tests
./gradlew :app:assembleRelease     # app/build/outputs/apk/release/
```

Android only installs an update over an existing app when both are signed with the same key. Put the key's details in `keystore.properties` here (ignored by git): `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. Raise `versionCode` in `app/build.gradle.kts` for each update.

`test/on-emulator.sh` runs the server from this repository and uses the app with it on an emulator. GitHub runs it for every change in this folder.

youtubedl-android is licensed under GPL-3.0, so a copy of this app given to others has to come with its source code under the same license.
