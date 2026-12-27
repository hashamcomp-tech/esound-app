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
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import xyz.imbex.esound.data.Song
import xyz.imbex.esound.data.Songs
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.youtube.YouTubeMusic

/**
 * The app's own player and queue. It needs neither the page nor the server to
 * play on. Use it on the main thread.
 */
@OptIn(UnstableApi::class)
class PhonePlayer(
    context: Context,
    private val scope: CoroutineScope,
    private val songs: Songs,
    private val audio: SongAudio,
    private val youTube: YouTubeMusic,
) {
    val player: ExoPlayer = ExoPlayer.Builder(context)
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

    /** Called whenever [describe] has something new to say. */
    var onChange: () -> Unit = {}

    /** Called when a song can't be played, with the reason and whether the next one is tried. */
    var onProblem: (track: Track, reason: String, skipped: Boolean) -> Unit = { _, _, _ -> }

    private val network = context.getSystemService(ConnectivityManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            needsNetwork = lacksMusic()
            onChange()
            handler.postDelayed(this, TICK_MS)
        }
    }
    private val tracks = HashMap<String, Track>()
    private var source: String? = null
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

    /** Starts a new queue. [source] says where it came from: a page or a playlist. */
    fun play(tracks: List<Track>, index: Int, source: String) {
        if (index !in tracks.indices) return
        this.source = source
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

    fun pause() = player.pause()

    fun next() {
        player.seekToNextMediaItem()
        resume()
    }

    fun previous() {
        player.seekToPrevious()
        if (player.playbackState == Player.STATE_IDLE) player.prepare()
    }

    fun seekTo(seconds: Double) = player.seekTo((seconds * 1000).toLong())

    fun setVolume(volume: Double) {
        player.volume = volume.toFloat()
    }

    fun setShuffle(on: Boolean) {
        player.shuffleModeEnabled = on
    }

    fun remove(id: String) {
        val index = queued().indexOfFirst { it.id == id }
        if (index >= 0) player.removeMediaItem(index)
    }

    /** Takes over a fresh copy of the list the queue came from, without touching the song that is playing. */
    fun sync(source: String, tracks: List<Track>) {
        if (source != this.source || player.mediaItemCount == 0) return
        val old = queued()
        if (old.map { it.id } == tracks.map { it.id }) return
        val current = player.currentMediaItemIndex
        val position = tracks.indexOfFirst { it.id == old[current].id }
        val (before, after) = if (position >= 0) {
            tracks.take(position) to tracks.drop(position + 1)
        } else {
            // The song is gone from the list: go on with the one that came after it
            val left = old.take(current).map { it.id }.toSet()
            tracks.partition { it.id in left }
        }
        player.removeMediaItems(current + 1, player.mediaItemCount)
        player.removeMediaItems(0, current)
        player.addMediaItems(after.map(::item))
        player.addMediaItems(0, before.map(::item))
    }

    /** What is playing, for the page. */
    fun describe(): JSONObject = JSONObject()
        .put("track", player.currentMediaItem?.track?.toJson())
        .put("source", source)
        .put("playing", player.playWhenReady && player.playbackState != Player.STATE_IDLE)
        .put("sounding", player.isPlaying)
        .put("position", player.currentPosition.coerceAtLeast(0) / 1000.0)
        .put("duration", player.duration.takeIf { it != C.TIME_UNSET }?.let { it / 1000.0 })
        .put("buffered", player.bufferedPosition / 1000.0)
        .put("shuffled", player.shuffleModeEnabled)

    private fun queued(): List<Track> = List(player.mediaItemCount) { player.getMediaItemAt(it).track }

    private fun item(track: Track): MediaItem {
        tracks[track.id] = track
        val song = song(track)
        return MediaItem.Builder()
            .setMediaId(track.id)
            .setUri(SongAudio.uriOf(song))
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(track.title)
                    .setArtist(track.artist)
                    .setArtworkUri((track.thumbnail ?: track.video?.let { "https://img.youtube.com/vi/$it/mqdefault.jpg" })?.toUri())
                    .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                    .setIsPlayable(true)
                    .setIsBrowsable(false)
                    .build(),
            )
            .build()
    }

    private fun song(track: Track) = Song(track.file, track.video, onServer = track.file?.let(songs::find)?.onServer == true)

    private val MediaItem.track: Track get() = tracks.getValue(mediaId)

    private inner class Events : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            needsNetwork = lacksMusic()
            handler.removeCallbacks(tick)
            if (player.playWhenReady && player.playbackState in listOf(Player.STATE_BUFFERING, Player.STATE_READY)) {
                handler.postDelayed(tick, TICK_MS)
            }
            if (events.containsAny(Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_TIMELINE_CHANGED)) extendRadio()
            onChange()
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
            Log.w(TAG, "Could not play ${track.id}", error)
            if (network.activeNetwork == null) return onProblem(track, "You are offline", false)
            audio.reject(song(track))
            if (retried != track.id) {
                retried = track.id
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

    /** For You and Discover never run out: adds similar songs before the queue ends. */
    private fun extendRadio() {
        if (source !in RADIO_SOURCES || player.mediaItemCount == 0) return
        val last = player.getMediaItemAt(player.mediaItemCount - 1).track
        val video = last.video ?: return
        val remaining = player.mediaItemCount - 1 - player.currentMediaItemIndex
        if (remaining >= RADIO_MARGIN || (extendingAfter == last.id && extending?.isActive == true)) return
        // A search for an earlier queue is of no use to this one
        extending?.cancel()
        extendingAfter = last.id
        extending = scope.launch {
            // A phone often loses its connection for a moment, which shouldn't end the music.
            for (pause in RADIO_RETRY_MS) {
                val similar = similarTo(video)
                val queued = queued()
                if (queued.lastOrNull()?.id != last.id) return@launch
                val fresh = similar.filter { new -> queued.none { it.video == new.video } }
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
        val RADIO_SOURCES = listOf("foryou", "discover")
        val RADIO_RETRY_MS = longArrayOf(2_000, 5_000, 15_000, 30_000, 60_000, 60_000)
    }
}
