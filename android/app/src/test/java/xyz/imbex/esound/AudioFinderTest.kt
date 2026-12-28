package xyz.imbex.esound

import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import xyz.imbex.esound.youtube.DirectLookup
import xyz.imbex.esound.youtube.YouTubeAccount
import xyz.imbex.esound.youtube.YouTubeAudioFinder

class AudioFinderTest {
    @Test
    fun `reads yt-dlp's answer`() {
        val location = YouTubeAudioFinder.parse(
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
        assertNull(YouTubeAudioFinder.parse("""{"url": "https://a/b", "http_headers": null, "format_id": "140", "filesize": null}""", 0).size)
        assertThrows(IOException::class.java) { YouTubeAudioFinder.parse("", 0) }
    }

    @Test
    fun `gives yt-dlp's reason in plain words`() {
        val error = Exception("WARNING: old\nERROR: [youtube] dQw4w9WgXcQ: Video unavailable")
        assertEquals("Video unavailable", YouTubeAudioFinder.reason(error))
    }

    private fun answer(vararg formats: String) = JSONObject(
        """{"playabilityStatus": {"status": "OK"}, "videoDetails": {"videoId": "a"},
            "streamingData": {"adaptiveFormats": [${formats.joinToString()}]}}""",
    )

    private fun audio(itag: Int, type: String, bitrate: Int, more: String = "") =
        """{"itag": $itag, "mimeType": "audio/$type; codecs=x", "bitrate": $bitrate, "contentLength": "5000", "url": "https://r1/$itag?expire=1800000000"$more}"""

    @Test
    fun `picks the best audio from YouTube's direct answer`() {
        val answer = answer(
            """{"itag": 137, "mimeType": "video/mp4", "bitrate": 9000, "url": "https://r1/137"}""",
            audio(139, "mp4", 48), audio(140, "mp4", 128), audio(251, "webm", 160),
            audio(141, "mp4", 256, """, "isDrc": true"""), audio(142, "mp4", 256, """, "audioTrack": {"audioIsDefault": false}"""),
        )
        val location = DirectLookup.parse(answer, "a", null, 0)
        assertEquals("140", location.format)
        assertEquals(5000L, location.size)
        assertEquals((1800000000L - 600) * 1000, location.expiresAt)
        // Goes on with the format a song was half loaded in
        assertEquals("https://r1/251?expire=1800000000", DirectLookup.parse(answer, "a", "251", 0).url)
        assertEquals("139-1", DirectLookup.parse(answer, "a", "139-1", 0).format)
    }

    @Test
    fun `tells a check for bots from other refusals`() {
        val refusal = JSONObject("""{"playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": "Sign in to confirm you're not a bot"}}""")
        assertThrows(DirectLookup.NotTrusted::class.java) { DirectLookup.parse(refusal, "a", null, 0) }
    }

    @Test
    fun `turns down direct answers without the song`() {
        val refusal = JSONObject("""{"playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": "Sign in"}}""")
        assertEquals("Sign in", assertThrows(IOException::class.java) { DirectLookup.parse(refusal, "a", null, 0) }.message)
        assertThrows(IOException::class.java) { DirectLookup.parse(answer(), "a", null, 0) }
        assertThrows(IOException::class.java) { DirectLookup.parse(answer(audio(140, "mp4", 128)), "b", null, 0) }
    }

    @Test
    fun `writes the browser's cookies for yt-dlp`() {
        val header = "PREF=f6=40; SAPISID=abc/def; __Secure-3PAPISID=x=y"
        assertTrue(YouTubeAccount.isSignedIn(header))
        assertFalse(YouTubeAccount.isSignedIn("PREF=f6=40; VISITOR_INFO1_LIVE=z"))
        assertEquals(
            listOf(".youtube.com\tTRUE\t/\tTRUE\t9\tPREF\tf6=40", ".youtube.com\tTRUE\t/\tTRUE\t9\t__Secure-3PAPISID\tx=y"),
            YouTubeAccount.netscape(header, 9).lines().filter { "PREF" in it || "3PAPISID" in it },
        )
    }
}
