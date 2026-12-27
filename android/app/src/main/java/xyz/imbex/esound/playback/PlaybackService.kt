package xyz.imbex.esound.playback

import android.app.PendingIntent
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.MainActivity

/** Shows what is playing on the lock screen, and keeps the app going while it isn't on screen. */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val openApp = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        session = MediaSession.Builder(this, (application as ESoundApp).site.player.remote).setSessionActivity(openApp).build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

    // The player stays: the page still needs it when this service is gone
    override fun onDestroy() {
        session?.release()
        session = null
        super.onDestroy()
    }
}
