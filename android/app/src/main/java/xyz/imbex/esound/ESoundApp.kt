package xyz.imbex.esound

import android.app.Application
import android.content.ComponentName
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Log
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import xyz.imbex.esound.data.Account
import xyz.imbex.esound.data.Library
import xyz.imbex.esound.data.LibraryContent
import xyz.imbex.esound.data.OldLibrary
import xyz.imbex.esound.data.PhoneSongs
import xyz.imbex.esound.data.Server
import xyz.imbex.esound.data.Settings
import xyz.imbex.esound.playback.PhonePlayer
import xyz.imbex.esound.playback.PlaybackService
import xyz.imbex.esound.playback.SongAudio
import xyz.imbex.esound.playback.SongKeeper
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.DirectLookup
import xyz.imbex.esound.youtube.YouTubeAccount
import xyz.imbex.esound.youtube.YouTubeAudioFinder
import xyz.imbex.esound.youtube.YouTubeMusic
import xyz.imbex.esound.youtube.YtdlpUpdater

open class ESoundApp : Application() {
    /** The eSound server. */
    open val address = BuildConfig.WEBSITE

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    // Tries all addresses of a computer almost at once. Otherwise a home network
    // that can't reach YouTube over IPv6 waits for that to fail first.
    private val http by lazy {
        OkHttpClient.Builder().fastFallback(true).connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS).build()
    }
    private val direct by lazy { DirectLookup(http.newBuilder().readTimeout(5, TimeUnit.SECONDS).build()) }
    val updater by lazy { YtdlpUpdater(this) }
    val youTubeAccount by lazy { YouTubeAccount(this) }
    open val finder: AudioFinder by lazy { YouTubeAudioFinder(this, updater, direct, youTubeAccount) }
    open val youTube by lazy { YouTubeMusic(http) }
    val settings by lazy { Settings(this) }
    val account by lazy { Account(this, address) }
    val server by lazy { Server(http, address, account) }
    val library by lazy { Library(this, server, account, OldLibrary(this)) }
    val songs by lazy { PhoneSongs(this) }
    val audio by lazy { SongAudio(this, address, songs, finder, http, ::streamPath) { settings.audioSources.value } }
    val player by lazy { PhonePlayer(this, scope, audio, youTube) }
    val keeper by lazy { SongKeeper(scope, songs, audio, mayLoad = { !player.needsNetwork }, mayFill = ::mayFill) }

    /** Where the server streams a song that isn't saved. */
    protected open fun streamPath(video: String) = server.streamPath(video)

    private val onWifi = MutableStateFlow(false)
    private var controller: ListenableFuture<MediaController>? = null

    override fun onCreate() {
        super.onCreate()
        watchNetwork()
        scope.launch(Dispatchers.IO) {
            try {
                direct.warmUp()
            } catch (e: IOException) {
                Log.i(TAG, "YouTube can't be reached now", e)
            }
        }
        scope.launch {
            account.takeOverFromWebsite()
            account.user.collect { library.open() }
        }
        scope.launch {
            player.now.map { it.playing }.distinctUntilChanged().collect { if (it) connect() }
        }
        scope.launch { keepLibrary() }
        // Unpacking and updating yt-dlp is heavy, and it is only the backup
        scope.launch(Dispatchers.IO) {
            // A song that needs it may be tapped soon
            delay(KEEP_AFTER_MS)
            try {
                updater.prepare()
                delay(QUIET_START_MS)
                updater.updateIfOld()
            } catch (e: Exception) {
                Log.e(TAG, "Could not set up yt-dlp", e)
            }
        }
    }

    /** Keeps the app going while it plays, with its controls on the lock screen. */
    private fun connect() {
        if (controller != null) return
        controller = MediaController.Builder(this, SessionToken(this, ComponentName(this, PlaybackService::class.java)))
            .setListener(object : MediaController.Listener {
                override fun onDisconnected(controller: MediaController) {
                    this@ESoundApp.controller = null
                }
            })
            .buildAsync()
    }

    /** Keeps the saved songs on the phone, and drops those that were deleted. */
    private suspend fun keepLibrary() {
        var before: LibraryContent? = null
        delay(KEEP_AFTER_MS) // The first tap comes first
        combine(library.content, settings.keepSongs, settings.wifiOnly, onWifi) { content, _, _, _ -> content }.collect { content ->
            if (content != null) before?.songs?.filter { content.find(it.key) == null }?.forEach { keeper.forget(it.key) }
            before = content
            keeper.keep(if (mayFill()) content?.songs.orEmpty() else emptyList())
        }
    }

    private fun mayFill() = settings.keepSongs.value && (onWifi.value || !settings.wifiOnly.value)

    private fun watchNetwork() {
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                onWifi.value = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            }

            override fun onLost(network: Network) {
                onWifi.value = false
            }
        })
    }

    private companion object {
        const val TAG = "ESoundApp"
        const val QUIET_START_MS = 30_000L
        const val KEEP_AFTER_MS = 3_000L
    }
}
