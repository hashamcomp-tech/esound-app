package xyz.imbex.esound

import android.app.Application
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import xyz.imbex.esound.data.Library
import xyz.imbex.esound.playback.SongAudio
import xyz.imbex.esound.playback.SongSaver
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.YouTubeMusic
import xyz.imbex.esound.youtube.YtdlpUpdater

class ESoundApp : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    val youTube = YouTubeMusic()
    val library by lazy { Library(this) }
    val finder by lazy { AudioFinder(this, updater) }
    val audio by lazy { SongAudio(this, library, finder) }
    val saver by lazy { SongSaver(scope, library, audio) }
    private val updater by lazy { YtdlpUpdater(this) }

    override fun onCreate() {
        super.onCreate()
        scope.launch {
            library.load()
            saver.resume()
        }
        // Get yt-dlp ready before the first song is asked for.
        scope.launch(Dispatchers.IO) {
            try {
                updater.prepare()
                updater.updateIfOld()
            } catch (e: Exception) {
                Log.e("ESoundApp", "Could not set up yt-dlp", e)
            }
        }
    }
}
