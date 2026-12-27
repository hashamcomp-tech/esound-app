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
import xyz.imbex.esound.youtube.YtdlpAudioFinder
import xyz.imbex.esound.youtube.YtdlpUpdater

open class ESoundApp : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    open val youTube = YouTubeMusic()
    val library by lazy { Library(this) }
    open val finder: AudioFinder by lazy { YtdlpAudioFinder(this, updater) }
    val audio by lazy { SongAudio(this, library, finder) }
    val saver by lazy { SongSaver(scope, library, audio) }
    val updater by lazy { YtdlpUpdater(this) }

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
