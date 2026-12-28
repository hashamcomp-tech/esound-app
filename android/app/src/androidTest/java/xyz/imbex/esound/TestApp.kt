package xyz.imbex.esound

import android.app.Application
import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnitRunner
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import xyz.imbex.esound.data.AudioSources
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.AudioLocation
import xyz.imbex.esound.youtube.DirectLookup
import xyz.imbex.esound.youtube.YouTubeMusic

@Suppress("unused") // Named in build.gradle.kts
class TestRunner : AndroidJUnitRunner() {
    override fun newApplication(loader: ClassLoader, name: String, context: Context): Application =
        super.newApplication(loader, TestApp::class.java.name, context)
}

/**
 * The app with the server from this repository, which test/on-emulator.sh
 * starts, and a one-minute test recording for every YouTube song.
 */
class TestApp : ESoundApp() {
    override val address = BuildConfig.TEST_WEBSITE

    override fun onCreate() {
        // The test server gets songs from YouTube itself, which YouTube refuses for GitHub's computers,
        // so the tests ask the phone's YouTube (a recording here) before the server.
        settings.setAudioSources(AudioSources(youTubeFirst = true))
        super.onCreate()
    }

    /** The id of a song whose audio can't be found. */
    @Volatile var broken: String? = null

    /** The id of a song that YouTube refuses with its check for bots. */
    @Volatile var refused: String? = null

    /** The songs that were looked up on YouTube. */
    val lookedUp: MutableSet<String> = ConcurrentHashMap.newKeySet()

    val recording by lazy { InstrumentationRegistry.getInstrumentation().context.assets.open("song.m4a").use { it.readBytes() } }

    private val youTubeAudio by lazy {
        MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = reply(request.getHeader("Range"))
            }
            start()
        }
    }

    /** "Similar one" follows every song. */
    override val youTube by lazy { YouTubeMusic { _, _ ->
        """{"playlistPanelVideoRenderer": {"videoId": "ggggggggggg", "title": {"runs": [{"text": "Similar one"}]},
            "longBylineText": {"runs": [{"text": "Someone"}]}, "lengthText": {"runs": [{"text": "1:00"}]}}}"""
    } }

    // The server of the tests can't reach YouTube, so the phone's own way is tested instead
    override fun streamPath(video: String): String = throw IOException("The test server doesn't stream")

    override val finder = object : AudioFinder {
        override fun find(id: String, format: String?): AudioLocation {
            lookedUp += id
            if (id == broken) throw IOException("Broken for the test")
            if (id == refused) throw DirectLookup.NotTrusted()
            return AudioLocation(youTubeAudio.url("/$id").toString(), emptyMap(), "140", recording.size.toLong(), Long.MAX_VALUE)
        }

        override fun prepare(id: String, format: String?) = Unit

        override fun reject(id: String) = Unit
    }

    private fun reply(range: String?): MockResponse {
        val (from, to) = range?.removePrefix("bytes=")?.split("-") ?: listOf("0", "")
        val start = from.toInt()
        val end = minOf(to.toIntOrNull() ?: Int.MAX_VALUE, recording.size - 1)
        return MockResponse()
            .setBody(Buffer().write(recording, start, end - start + 1))
            .setHeader("Accept-Ranges", "bytes")
            .throttleBody(64 * 1024, 200, TimeUnit.MILLISECONDS)
            .apply { if (range != null) setResponseCode(206).setHeader("Content-Range", "bytes $start-$end/${recording.size}") }
    }
}
