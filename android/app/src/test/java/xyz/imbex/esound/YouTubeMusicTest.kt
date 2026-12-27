package xyz.imbex.esound

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import xyz.imbex.esound.youtube.YouTubeMusic

/** The reply in test/resources is a real one from YouTube Music, shortened. */
class YouTubeMusicTest {
    @Test
    fun `reads what plays next, without the song itself`() {
        val music = YouTubeMusic { _, _ -> javaClass.getResource("/next.json")!!.readText() }
        val songs = music.upNext("A2VpR8HahKc")
        assertEquals(2, songs.size)
        for (song in songs) {
            assertEquals("youtube:${song.video}", song.id)
            assertTrue(song.title.isNotEmpty() && song.artist.isNotEmpty() && song.duration > 0)
            assertTrue(song.thumbnail!!.startsWith("https://"))
        }
    }
}
