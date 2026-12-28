package xyz.imbex.esound.playback

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.youtube.DirectLookup
import xyz.imbex.esound.youtube.YouTubeMusic

/** What the player is doing. */
data class Now(
    val track: Track? = null,
    /** The music is on, or will be as soon as it has loaded. */
    val playing: Boolean = false,
    /** Waiting for the song's audio. */
    val loading: Boolean = false,
    val shuffled: Boolean = false,
    val repeatMode: Int = Player.REPEAT_MODE_ALL,
    val durationMs: Long = 0,
)

/** The app's player and queue. Use it on the main thread. */
@OptIn(UnstableApi::class)
class PhonePlayer(
    context: Context,
    private val scope: CoroutineScope,
    private val audio: SongAudio,
    private val youTube: YouTubeMusic,
) {
    val player: ExoPlayer = ExoPlayer.Builder(context)
        // Sounds as soon as there is a moment of music, and then gathers more
        .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(50_000, 50_000, 250, 1_000).build())
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(context)
                .setDataSourceFactory(audio)
                // A lookup can take long, so rather look again in another way than repeat it
                .setLoadErrorHandlingPolicy(DefaultLoadErrorHandlingPolicy(1)),
        )
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            /* handleAudioFocus = */ true,
        )
        .setHandleAudioBecomingNoisy(true)
        // Keeps the phone awake while the next song is looked up and loaded
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    private val state = MutableStateFlow(Now())
    val now: StateFlow<Now> get() = state

    /** Where the song is. It moves without telling. */
    val positionMs: Long get() = player.currentPosition.coerceAtLeast(0)

    /** Called when a song can't be played, with the reason and whether the next one is tried. */
    var onProblem: (track: Track, reason: String, skipped: Boolean) -> Unit = { _, _, _ -> }

    /** Called when YouTube refuses the app a song, which can then play in YouTube's own player. */
    var onRefused: (track: Track) -> Unit = {}

    private val network = context.getSystemService(ConnectivityManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            needsNetwork = lacksMusic()
            handler.postDelayed(this, TICK_MS)
        }
    }
    private val tracks = HashMap<String, Track>()
    private var radio = false
    private var retried: String? = null
    private var skipped = 0
    private var asked = 0L // When a song was picked that hasn't started yet
    private var extending: Job? = null
    private var extendingAfter: String? = null

    init {
        player.repeatMode = Player.REPEAT_MODE_ALL
        // Has the start of the next song ready, so skipping to it is immediate
        player.preloadConfiguration = ExoPlayer.PreloadConfiguration(PRELOAD_US)
        player.addListener(Events())
        network.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            // Goes on with a song that stopped because the phone was offline
            override fun onAvailable(network: Network) {
                handler.post { if (player.playerError != null && player.playWhenReady) player.prepare() }
            }
        })
    }

    /** True while another download could slow down the song that is playing. Can be read on any thread. */
    @Volatile var needsNetwork = false
        private set

    private fun lacksMusic(): Boolean {
        if (!player.playWhenReady || player.playbackState !in listOf(Player.STATE_BUFFERING, Player.STATE_READY)) return false
        val loaded = player.duration != C.TIME_UNSET && player.bufferedPosition >= player.duration - 1_000
        return !loaded && player.totalBufferedDuration < SAFE_BUFFER_MS
    }

    /** Starts a new queue. A [radio] queue goes on with similar songs. */
    fun play(tracks: List<Track>, index: Int, radio: Boolean = false) {
        if (index !in tracks.indices) return
        this.radio = radio
        retried = null
        skipped = 0
        asked = SystemClock.elapsedRealtime()
        player.setMediaItems(tracks.map(::item), index, 0)
        player.prepare()
        player.play()
    }

    fun resume() {
        if (player.playbackState == Player.STATE_IDLE) {
            retried = null
            skipped = 0
            player.prepare()
        }
        player.play()
    }

    fun toggle() = if (state.value.playing) player.pause() else resume()

    fun next() {
        player.seekToNextMediaItem()
        resume()
    }

    fun previous() {
        player.seekToPrevious()
        if (player.playbackState == Player.STATE_IDLE) player.prepare()
    }

    fun seekTo(positionMs: Long) = player.seekTo(positionMs)

    fun toggleShuffle() {
        player.shuffleModeEnabled = !player.shuffleModeEnabled
    }

    fun cycleRepeat() {
        player.repeatMode = when (player.repeatMode) {
            Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
            Player.REPEAT_MODE_ONE -> Player.REPEAT_MODE_OFF
            else -> Player.REPEAT_MODE_ALL
        }
    }

    fun clear() {
        player.stop()
        player.clearMediaItems()
    }

    fun remove(key: String) {
        val index = queued().indexOfFirst { it.key == key }
        if (index >= 0) player.removeMediaItem(index)
    }

    private fun show() {
        state.value = Now(
            track = player.currentMediaItem?.track,
            playing = player.playWhenReady && player.playbackState in listOf(Player.STATE_BUFFERING, Player.STATE_READY),
            loading = player.playWhenReady && player.playbackState == Player.STATE_BUFFERING,
            shuffled = player.shuffleModeEnabled,
            repeatMode = player.repeatMode,
            durationMs = player.duration.takeIf { it != C.TIME_UNSET } ?: ((player.currentMediaItem?.track?.duration ?: 0) * 1000L),
        )
    }

    private fun queued(): List<Track> = List(player.mediaItemCount) { player.getMediaItemAt(it).track }

    private fun item(track: Track): MediaItem {
        tracks[track.key] = track
        return MediaItem.Builder()
            .setMediaId(track.key)
            .setUri(SongAudio.uriOf(track))
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(track.title)
                    .setArtist(track.artist)
                    .setArtworkUri(track.cover?.toUri())
                    .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                    .setIsPlayable(true)
                    .setIsBrowsable(false)
                    .build(),
            )
            .build()
    }

    private val MediaItem.track: Track get() = tracks.getValue(mediaId)

    private inner class Events : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            needsNetwork = lacksMusic()
            handler.removeCallbacks(tick)
            if (player.playWhenReady && player.playbackState in listOf(Player.STATE_BUFFERING, Player.STATE_READY)) {
                handler.postDelayed(tick, TICK_MS)
            }
            if (events.containsAny(Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_TIMELINE_CHANGED)) extendRadio()
            show()
        }

        // A phone can stop the music by itself, so its log should tell why
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            Log.i(TAG, "${if (playWhenReady) "Playing" else "Paused"}, reason $reason")
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState != Player.STATE_READY) return
            retried = null
            skipped = 0
            if (asked > 0) Log.i(TAG, "Started ${SystemClock.elapsedRealtime() - asked} ms after the tap")
            asked = 0
        }

        override fun onPlayerError(error: PlaybackException) {
            val track = player.currentMediaItem?.track ?: return
            Log.w(TAG, "Could not play ${track.key}", error)
            if (network.activeNetwork == null) return onProblem(track, "You are offline", false)
            if (generateSequence(error.cause) { it.cause }.any { it is DirectLookup.NotTrusted } && track.video != null) {
                // Every other song would be refused too
                player.pause()
                return onRefused(track)
            }
            audio.reject(track)
            if (retried != track.key) {
                retried = track.key
                player.prepare()
                return
            }
            // One song YouTube won't give shouldn't end the music. When it gives
            // none, stop instead of running through the whole queue.
            val goesOn = player.playWhenReady && player.mediaItemCount > 1 && skipped < MAX_SKIPS
            onProblem(track, reason(error), goesOn)
            if (goesOn) {
                skipped++
                player.seekToNextMediaItem()
                player.prepare()
            } else {
                player.pause()
            }
        }
    }

    private fun reason(error: PlaybackException) =
        generateSequence(error.cause) { it.cause }.filterIsInstance<IOException>().firstOrNull()?.message ?: error.errorCodeName

    /** A radio queue never runs out: adds similar songs before the queue ends. */
    private fun extendRadio() {
        if (!radio || player.mediaItemCount == 0) return
        val last = player.getMediaItemAt(player.mediaItemCount - 1).track
        val video = last.video ?: return
        val remaining = player.mediaItemCount - 1 - player.currentMediaItemIndex
        if (remaining >= RADIO_MARGIN || (extendingAfter == last.key && extending?.isActive == true)) return
        // A search for an earlier queue is of no use to this one
        extending?.cancel()
        extendingAfter = last.key
        extending = scope.launch {
            // A phone often loses its connection for a moment, which shouldn't end the music.
            for (pause in RADIO_RETRY_MS) {
                val similar = similarTo(video)
                val queued = queued()
                if (queued.lastOrNull()?.key != last.key) return@launch
                val fresh = similar.filter { new -> queued.none { it.key == new.key } }
                if (fresh.isNotEmpty()) {
                    player.addMediaItems(fresh.map(::item))
                    return@launch
                }
                delay(pause)
            }
        }
    }

    private suspend fun similarTo(video: String): List<Track> = try {
        withContext(Dispatchers.IO) { youTube.upNext(video) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "Found nothing to play after $video", e)
        emptyList()
    }

    private companion object {
        const val TAG = "PhonePlayer"
        const val TICK_MS = 500L
        const val SAFE_BUFFER_MS = 20_000L
        const val PRELOAD_US = 10_000_000L
        const val MAX_SKIPS = 2
        const val RADIO_MARGIN = 2
        val RADIO_RETRY_MS = longArrayOf(2_000, 5_000, 15_000, 30_000, 60_000, 60_000)
    }
}
