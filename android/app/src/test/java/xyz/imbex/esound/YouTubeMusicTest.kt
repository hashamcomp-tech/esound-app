package xyz.imbex.esound

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.youtube.YouTubeMusic

/** The replies in test/resources are real ones from YouTube Music, shortened. */
class YouTubeMusicTest {
    private fun replying(file: String) =
        YouTubeMusic { _, _ -> javaClass.getResource("/$file.json")!!.readText() }

    @Test
    fun `reads songs with artist, length and a large cover`() {
        val songs = replying("search-songs").search("one more time", YouTubeMusic.Source.MUSIC)
        assertEquals(3, songs.size)
        val first = songs[0]
        assertEquals("wU26xVT_vBU", first.video)
        assertEquals("One More Time (Radio Edit)", first.title)
        assertEquals("Daft Punk", first.artist)
        assertEquals(321, first.duration)
        assertTrue(first.thumbnail!!.contains("=w544-h544"))
    }

    @Test
    fun `reads videos`() {
        val first = replying("search-videos").search("one more time", YouTubeMusic.Source.VIDEO)[0]
        assertEquals("FGBhQbmPwH8", first.video)
        assertEquals("Daft Punk", first.artist)
        assertEquals(322, first.duration)
    }

    @Test
    fun `leaves the song itself out of what plays next`() {
        val music = replying("next")
        assertEquals(Track.onYouTube("A2VpR8HahKc", "One More Time", "Daft Punk", 321, music.song("A2VpR8HahKc")!!.thumbnail), music.song("A2VpR8HahKc"))
        assertEquals(2, music.upNext("A2VpR8HahKc").size)
    }

    @Test
    fun `reads suggestions`() {
        assertTrue(replying("suggestions").suggestions("daft pu").contains("daft punk"))
    }

    @Test
    fun `finds the video in links`() {
        for (link in listOf(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://music.youtube.com/watch?list=RDAMVM&v=dQw4w9WgXcQ&si=x",
            "Listen to this https://youtu.be/dQw4w9WgXcQ?si=abc",
            "https://youtube.com/shorts/dQw4w9WgXcQ",
        )) assertEquals(link, "dQw4w9WgXcQ", YouTubeMusic.videoId(link))
        assertNull(YouTubeMusic.videoId("daft punk"))
        assertNull(YouTubeMusic.videoId("https://example.com/watch?v=dQw4w9WgXcQ"))
    }
}
