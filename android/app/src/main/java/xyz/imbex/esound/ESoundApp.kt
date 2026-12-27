package xyz.imbex.esound

import android.app.Application
import android.util.Log
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import xyz.imbex.esound.data.OldLibrary
import xyz.imbex.esound.data.Songs
import xyz.imbex.esound.playback.PhonePlayer
import xyz.imbex.esound.playback.SongAudio
import xyz.imbex.esound.site.Site
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.DirectLookup
import xyz.imbex.esound.youtube.YouTubeAudioFinder
import xyz.imbex.esound.youtube.YouTubeMusic
import xyz.imbex.esound.youtube.YtdlpUpdater

open class ESoundApp : Application() {
    /** The eSound website. */
    open val address = BuildConfig.WEBSITE

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    // Tries all addresses of a computer almost at once. Otherwise a home network
    // that can't reach YouTube over IPv6 waits for that to fail first.
    private val http by lazy {
        OkHttpClient.Builder().fastFallback(true).connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS).build()
    }
    private val direct by lazy { DirectLookup(http.newBuilder().readTimeout(5, TimeUnit.SECONDS).build()) }
    val updater by lazy { YtdlpUpdater(this) }
    open val finder: AudioFinder by lazy { YouTubeAudioFinder(this, updater, direct) }
    open val youTube = YouTubeMusic()
    val songs by lazy { Songs(this) }
    val oldLibrary by lazy { OldLibrary(this) }
    val audio by lazy { SongAudio(this, address, songs, finder, http) }
    val player by lazy { PhonePlayer(this, scope, songs, audio, youTube) }
    val site by lazy { Site(this, address) }

    override fun onCreate() {
        super.onCreate()
        scope.launch(Dispatchers.IO) {
            try {
                direct.warmUp()
            } catch (e: IOException) {
                Log.i("ESoundApp", "YouTube can't be reached now", e)
            }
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
