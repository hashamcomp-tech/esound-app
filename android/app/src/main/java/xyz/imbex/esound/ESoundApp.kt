package xyz.imbex.esound

import android.app.Application
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import xyz.imbex.esound.data.OldLibrary
import xyz.imbex.esound.data.Songs
import xyz.imbex.esound.playback.PhonePlayer
import xyz.imbex.esound.playback.SongAudio
import xyz.imbex.esound.site.Site
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.YouTubeMusic
import xyz.imbex.esound.youtube.YtdlpAudioFinder
import xyz.imbex.esound.youtube.YtdlpUpdater

open class ESoundApp : Application() {
    /** The eSound website. */
    open val address = BuildConfig.WEBSITE

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    val updater by lazy { YtdlpUpdater(this) }
    open val finder: AudioFinder by lazy { YtdlpAudioFinder(this, updater) }
    open val youTube = YouTubeMusic()
    val songs by lazy { Songs(this) }
    val oldLibrary by lazy { OldLibrary(this) }
    val audio by lazy { SongAudio(this, address, songs, finder) }
    val player by lazy { PhonePlayer(this, scope, songs, audio, youTube) }
    val site by lazy { Site(this, address) }

    override fun onCreate() {
        super.onCreate()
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
