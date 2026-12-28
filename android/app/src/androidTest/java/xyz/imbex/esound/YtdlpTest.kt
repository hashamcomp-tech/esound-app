package xyz.imbex.esound

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import okhttp3.OkHttpClient
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNoException
import org.junit.Test
import org.junit.runner.RunWith
import xyz.imbex.esound.youtube.DirectLookup
import xyz.imbex.esound.youtube.YouTubeAudioFinder

/** Runs the real yt-dlp on the phone against the real YouTube. */
@RunWith(AndroidJUnit4::class)
class YtdlpTest {
    @Test
    fun findsAudioOnYouTube() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as ESoundApp
        val location = try {
            // The direct request never works here, which leaves it to yt-dlp
            val unreachable = OkHttpClient.Builder().addInterceptor { throw IOException("Off for the test") }.build()
            YouTubeAudioFinder(app, app.updater, DirectLookup(unreachable), app.youTubeAccount).find("A2VpR8HahKc")
        } catch (e: IOException) {
            // yt-dlp worked, but YouTube doesn't trust this computer. That says nothing about a phone.
            if (e is DirectLookup.NotTrusted) assumeNoException(e)
            throw e
        }
        Log.i(TAG, "Found audio in format ${location.format}, ${location.size} bytes")
        assertTrue(location.url.contains("googlevideo.com"))
    }
}
