package xyz.imbex.esound.playback

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject
import xyz.imbex.esound.data.Song

/**
 * Plays one song at a time, as the page asks. The page decides what comes next:
 * it hears how the song is going through [onState], and which buttons were used
 * on the lock screen through [onAction]. Use it on the main thread.
 */
@OptIn(UnstableApi::class)
class PhonePlayer(
    context: Context,
    private val audio: SongAudio,
    private val onState: (JSONObject) -> Unit,
    private val onAction: (action: String, position: Double?) -> Unit,
) {
    private val player = ExoPlayer.Builder(context)
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(context)
                .setDataSourceFactory(audio)
                // The page tries again too, with longer pauses
                .setLoadErrorHandlingPolicy(DefaultLoadErrorHandlingPolicy(1)),
        )
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            /* handleAudioFocus = */ true,
        )
        .setHandleAudioBecomingNoisy(true)
        // Keeps the phone awake while a song is looked up and loaded
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    /** For the lock screen, headphones and cars. */
    val remote: Player = Remote()

    // The player lets the phone sleep once a song has ended or failed, but the
    // page still has to start the next one.
    private val awake = context.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "eSound:next-song").apply { setReferenceCounted(false) }

    private val handler = Handler(Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            tell()
            handler.postDelayed(this, TICK_MS)
        }
    }
    private var song: Song? = null
    private var metadata = MediaMetadata.EMPTY
    private var load = 0L
    private var order = 0L

    init {
        player.addListener(Events())
    }

    /** True while another download could make the song that is playing stutter. */
    val needsNetwork: Boolean
        get() {
            if (!player.playWhenReady || player.playbackState !in listOf(Player.STATE_BUFFERING, Player.STATE_READY)) return false
            val loaded = player.duration != C.TIME_UNSET && player.bufferedPosition >= player.duration - 1_000
            return !loaded && player.totalBufferedDuration < SAFE_BUFFER_MS
        }

    /** Carries out one of the page's orders. */
    fun handle(message: JSONObject) {
        val type = message.getString("type")
        when (type) {
            "metadata" -> return describe(message)
            "volume" -> return run { player.volume = message.getDouble("volume").toFloat() }
            "clear" -> {
                song = null
                metadata = MediaMetadata.EMPTY
                player.stop()
                player.clearMediaItems()
                return
            }
        }
        if (type != "load" && message.getLong("load") != load) return
        order = message.getLong("order")
        when (type) {
            "play" -> player.play()
            "pause" -> player.pause()
            "seek" -> player.seekTo((message.getDouble("position") * 1000).toLong())
        }
        tell()
    }

    fun load(message: JSONObject, song: Song) {
        load = message.getLong("load")
        order = message.getLong("order")
        this.song = song
        player.setMediaItem(
            MediaItem.Builder().setMediaId(song.key).setUri(SongAudio.uriOf(song)).setMediaMetadata(metadata).build(),
            (message.getDouble("position") * 1000).toLong(),
        )
        player.playWhenReady = message.getBoolean("play")
        player.prepare()
        tell()
    }

    /** Pauses for good when the page is gone, because nothing would play next. */
    fun pause() = player.pause()

    private fun describe(message: JSONObject) {
        val new = MediaMetadata.Builder()
            .setTitle(message.optString("title"))
            .setArtist(message.optString("artist"))
            .setArtworkUri(message.optString("artwork").takeIf { it.startsWith("https://") }?.toUri())
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
            .build()
        if (new == metadata) return
        metadata = new
        val item = player.currentMediaItem ?: return
        player.replaceMediaItem(0, item.buildUpon().setMediaMetadata(new).build())
    }

    private fun tell() {
        if (song == null) return
        val duration = player.duration.takeIf { it != C.TIME_UNSET } ?: 0
        onState(
            JSONObject()
                .put("type", "player")
                .put("load", load)
                .put("order", order)
                .put("wanted", player.playWhenReady)
                .put("sounding", player.isPlaying)
                .put("ended", player.playbackState == Player.STATE_ENDED)
                .put("position", player.currentPosition / 1000.0)
                .put("duration", duration / 1000.0)
                .put("buffered", player.bufferedPosition / 1000.0)
                .put("error", player.playerError?.let { it.cause?.message ?: it.errorCodeName }),
        )
    }

    private inner class Events : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            handler.removeCallbacks(tick)
            val busy = player.playWhenReady && player.playbackState in listOf(Player.STATE_BUFFERING, Player.STATE_READY)
            if (busy) {
                if (awake.isHeld) awake.release()
                handler.postDelayed(tick, TICK_MS)
            } else if (player.playWhenReady && song != null) {
                awake.acquire(STAY_AWAKE_MS)
            }
            tell()
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.w(TAG, "Could not play ${song?.key}", error)
            song?.let(audio::reject)
        }
    }

    /** Passes the buttons that need the page's queue on to the page. */
    private inner class Remote : ForwardingSimpleBasePlayer(player) {
        override fun getState(): State = super.getState().let { state ->
            if (state.playlist.isEmpty()) return state
            state.buildUpon().setAvailableCommands(
                state.availableCommands.buildUpon().addAll(
                    Player.COMMAND_SEEK_TO_NEXT,
                    Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_TO_PREVIOUS,
                    Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
                ).build(),
            ).build()
        }

        override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
            // The page hears about a pause from the player itself
            if (playWhenReady) onAction("play", null)
            return super.handleSetPlayWhenReady(playWhenReady)
        }

        override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
            when (seekCommand) {
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> onAction("nexttrack", null)
                Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> onAction("previoustrack", null)
                else -> onAction("seekto", if (positionMs == C.TIME_UNSET) 0.0 else positionMs / 1000.0)
            }
            return Futures.immediateVoidFuture()
        }
    }

    private companion object {
        const val TAG = "PhonePlayer"
        const val TICK_MS = 500L
        const val SAFE_BUFFER_MS = 20_000L
        const val STAY_AWAKE_MS = 90_000L
    }
}
