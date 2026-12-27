package xyz.imbex.esound.playback

import android.app.PendingIntent
import android.content.Intent
import android.net.ConnectivityManager
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.MainActivity
import xyz.imbex.esound.data.Song

/** Plays the queue, also while the phone is locked or the app is swiped away. */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val app get() = application as ESoundApp
    private lateinit var player: ExoPlayer
    private var session: MediaSession? = null
    private var retried: String? = null
    private var skipped = 0
    private var extending: Job? = null
    private var extendingAfter: String? = null

    override fun onCreate() {
        super.onCreate()
        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(app.audio))
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
                /* handleAudioFocus = */ true,
            )
            .setHandleAudioBecomingNoisy(true)
            // Keeps the phone awake while the next song is looked up and loaded
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        player.addListener(Events())
        val openApp = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        session = MediaSession.Builder(this, player).setSessionActivity(openApp).setCallback(Callback()).build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

    override fun onDestroy() {
        scope.cancel()
        session?.release()
        session = null
        player.release()
        super.onDestroy()
    }

    private inner class Events : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) = extendRadio()

        override fun onTimelineChanged(timeline: androidx.media3.common.Timeline, reason: Int) {
            if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) extendRadio()
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState == Player.STATE_READY) {
                retried = null
                skipped = 0
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            val id = player.currentMediaItem?.mediaId ?: return
            Log.w(TAG, "Could not play $id", error)
            if (!isOnline()) return
            app.audio.reject(id)
            if (retried != id) {
                retried = id
                player.prepare()
            } else if (player.hasNextMediaItem() && player.playWhenReady && skipped < MAX_SKIPS) {
                // One song YouTube won't give shouldn't end the music. When it
                // gives none, stop instead of running through the whole queue.
                skipped++
                player.seekToNextMediaItem()
                player.prepare()
            }
        }
    }

    /** Adds similar songs before a queue that came from YouTube runs out. */
    private fun extendRadio() {
        val last = lastItem()?.takeIf { it.isRadio } ?: return
        val remaining = player.mediaItemCount - 1 - player.currentMediaItemIndex
        if (remaining >= RADIO_MARGIN || (extendingAfter == last.mediaId && extending?.isActive == true)) return
        // A search for an earlier queue is of no use to this one
        extending?.cancel()
        extendingAfter = last.mediaId
        extending = scope.launch {
            // A phone often loses its connection for a moment, which shouldn't end the music.
            for (pause in RADIO_RETRY_MS) {
                val songs = similarTo(last.mediaId)
                if (lastItem()?.mediaId != last.mediaId) return@launch
                val queued = (0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }.toSet()
                val fresh = songs.filter { it.id !in queued }
                if (fresh.isNotEmpty()) {
                    val ended = player.playbackState == Player.STATE_ENDED && player.playWhenReady
                    player.addMediaItems(fresh.map { it.toMediaItem(app.library, radio = true) })
                    if (ended) player.seekToNextMediaItem()
                    return@launch
                }
                delay(pause)
            }
        }
    }

    private suspend fun similarTo(id: String): List<Song> = try {
        withContext(Dispatchers.IO) { app.youTube.upNext(id) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "Found nothing to play after $id", e)
        emptyList()
    }

    private fun lastItem() = if (player.mediaItemCount == 0) null else player.getMediaItemAt(player.mediaItemCount - 1)

    private fun isOnline() = getSystemService(ConnectivityManager::class.java).activeNetwork != null

    private inner class Callback : MediaSession.Callback {
        // Addresses don't survive the trip from the app's screen to this service.
        override fun onAddMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: List<MediaItem>,
        ): ListenableFuture<List<MediaItem>> =
            Futures.immediateFuture(mediaItems.map { it.buildUpon().setUri(SongAudio.uriOf(it.mediaId)).build() })
    }

    private companion object {
        const val TAG = "PlaybackService"
        const val RADIO_MARGIN = 2
        val RADIO_RETRY_MS = longArrayOf(2_000, 5_000, 15_000, 30_000, 60_000, 60_000)
        const val MAX_SKIPS = 2
    }
}
