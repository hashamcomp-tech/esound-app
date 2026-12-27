package xyz.imbex.esound

import android.app.Application
import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnitRunner
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.AudioLocation
import xyz.imbex.esound.youtube.YouTubeMusic

@Suppress("unused") // Named in build.gradle.kts
class TestRunner : AndroidJUnitRunner() {
    override fun newApplication(loader: ClassLoader, name: String, context: Context): Application =
        super.newApplication(loader, TestApp::class.java.name, context)
}

/** The app with a one-minute test recording for every song, served the way YouTube serves audio. */
class TestApp : ESoundApp() {
    /** The id of a song whose audio can't be found. */
    @Volatile var broken: String? = null

    /** How many of the next lookups of similar songs fail, as they do on a bad connection. */
    val failingLookups = AtomicInteger()

    override val youTube = YouTubeMusic { endpoint, body ->
        if (endpoint == "next" && failingLookups.getAndUpdate { maxOf(it - 1, 0) } > 0) throw IOException("Broken for the test")
        YouTubeMusic.postToYouTube(endpoint, body)
    }

    private val recording by lazy { InstrumentationRegistry.getInstrumentation().context.assets.open("song.m4a").use { it.readBytes() } }

    private val server by lazy {
        MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = reply(request.getHeader("Range"))
            }
            start()
        }
    }

    override val finder = object : AudioFinder {
        override fun find(id: String, format: String?): AudioLocation {
            if (id == broken) throw IOException("Broken for the test")
            return AudioLocation(server.url("/$id").toString(), emptyMap(), "140", recording.size.toLong(), Long.MAX_VALUE)
        }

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
