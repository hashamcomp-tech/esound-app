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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.MainActivity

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
        val last = player.takeIf { it.mediaItemCount > 0 }?.getMediaItemAt(player.mediaItemCount - 1) ?: return
        val remaining = player.mediaItemCount - 1 - player.currentMediaItemIndex
        if (!last.isRadio || remaining >= RADIO_MARGIN || extending?.isActive == true) return
        extending = scope.launch {
            val songs = try {
                withContext(Dispatchers.IO) { app.youTube.upNext(last.mediaId) }
            } catch (e: Exception) {
                Log.w(TAG, "Found nothing to play after ${last.mediaId}", e)
                return@launch
            }
            // Something else was started meanwhile
            if (player.mediaItemCount == 0 || player.getMediaItemAt(player.mediaItemCount - 1).mediaId != last.mediaId) return@launch
            val queued = (0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }.toSet()
            player.addMediaItems(songs.filter { it.id !in queued }.map { it.toMediaItem(app.library, radio = true) })
        }
    }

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
        const val MAX_SKIPS = 2
    }
}
