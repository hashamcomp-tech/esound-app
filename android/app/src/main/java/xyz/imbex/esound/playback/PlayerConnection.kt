package xyz.imbex.esound.playback

import android.content.ComponentName
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import xyz.imbex.esound.data.Library
import xyz.imbex.esound.data.Song

data class PlayerState(
    val song: Song? = null,
    val isPlaying: Boolean = false,
    val isLoading: Boolean = false,
    val shuffle: Boolean = false,
    val repeatMode: Int = Player.REPEAT_MODE_OFF,
    val failed: Boolean = false,
)

/** The screen's link to [PlaybackService]. */
class PlayerConnection(private val context: Context, private val library: Library) {
    var state by mutableStateOf(PlayerState())
        private set

    private var future: ListenableFuture<MediaController>? = null
    private var player: MediaController? = null

    fun connect() {
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        val connecting = MediaController.Builder(context, token).buildAsync()
        future = connecting
        connecting.addListener({
            if (connecting.isCancelled) return@addListener
            player = connecting.get().also { it.addListener(listener) }
            refresh()
        }, MoreExecutors.directExecutor())
    }

    fun disconnect() {
        player?.removeListener(listener)
        player = null
        future?.let(MediaController::releaseFuture)
        future = null
    }

    val positionMs: Long get() = player?.currentPosition?.coerceAtLeast(0) ?: 0

    val durationMs: Long
        get() = player?.duration?.takeIf { it != C.TIME_UNSET && it > 0 } ?: ((state.song?.durationSeconds ?: 0) * 1000L)

    fun play(songs: List<Song>, index: Int, radio: Boolean = false) = with(player) {
        this ?: return@with
        setMediaItems(songs.map { it.toMediaItem(library, radio) }, index, 0)
        prepare()
        play()
    }

    fun togglePlay() = with(player) {
        this ?: return@with
        when {
            isPlaying || (playWhenReady && playbackState == Player.STATE_BUFFERING) -> pause()
            else -> {
                if (playbackState == Player.STATE_IDLE) prepare()
                if (playbackState == Player.STATE_ENDED) seekToDefaultPosition(0)
                play()
            }
        }
    }

    fun next() { player?.seekToNext() }

    fun previous() { player?.seekToPrevious() }

    fun seekTo(ms: Long) { player?.seekTo(ms) }

    fun toggleShuffle() { player?.let { it.shuffleModeEnabled = !it.shuffleModeEnabled } }

    fun cycleRepeat() {
        player?.let {
            it.repeatMode = when (it.repeatMode) {
                Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                else -> Player.REPEAT_MODE_OFF
            }
        }
    }

    private fun refresh() {
        val player = player ?: return
        state = PlayerState(
            song = player.currentMediaItem?.toSong(),
            isPlaying = player.isPlaying,
            isLoading = player.playWhenReady && player.playbackState == Player.STATE_BUFFERING,
            shuffle = player.shuffleModeEnabled,
            repeatMode = player.repeatMode,
            failed = player.playerError != null,
        )
    }

    private val listener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) = refresh()

        override fun onPlayerErrorChanged(error: PlaybackException?) = refresh()
    }
}
