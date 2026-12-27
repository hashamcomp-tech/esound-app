package xyz.imbex.esound

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import xyz.imbex.esound.youtube.YtdlpAudioFinder

class AudioFinderTest {
    @Test
    fun `reads yt-dlp's answer`() {
        val location = YtdlpAudioFinder.parse(
            """some notice
            |{"url": "https://r1.googlevideo.com/videoplayback?expire=1800000000&id=1", "http_headers": {"User-Agent": "x"}, "format_id": "140", "filesize": 5000}
            |""".trimMargin(),
            now = 0,
        )
        assertEquals("140", location.format)
        assertEquals(5000L, location.size)
        assertEquals(mapOf("User-Agent" to "x"), location.headers)
        assertEquals((1800000000L - 600) * 1000, location.expiresAt)
    }

    @Test
    fun `copes without a size, and fails without an address`() {
        assertNull(YtdlpAudioFinder.parse("""{"url": "https://a/b", "http_headers": null, "format_id": "140", "filesize": null}""", 0).size)
        assertThrows(IOException::class.java) { YtdlpAudioFinder.parse("", 0) }
    }

    @Test
    fun `gives yt-dlp's reason in plain words`() {
        val error = Exception("WARNING: old\nERROR: [youtube] dQw4w9WgXcQ: Video unavailable")
        assertEquals("Video unavailable", YtdlpAudioFinder.reason(error))
    }
}
