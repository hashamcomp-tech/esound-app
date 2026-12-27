package xyz.imbex.esound

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import xyz.imbex.esound.data.Song
import xyz.imbex.esound.youtube.Recommender

class RecommenderTest {
    private fun song(id: String, title: String = "Title $id") = Song(id, title, "Artist")

    @Test
    fun `starts from the newest song and leaves out owned songs`() {
        val owned = listOf(song("a"), song("b"))
        val groups = Recommender({ listOf(song("b"), song("other-id", "title  A"), song("new-$it")) }).build(owned, owned)
        assertEquals("a", groups[0].basedOn.id)
        assertEquals(listOf("new-a", "new-b"), groups.flatMap { it.songs }.map { it.id })
    }

    @Test
    fun `lists a song only once`() {
        val seeds = listOf(song("a"), song("b"))
        val groups = Recommender({ listOf(song("same")) }).build(seeds, seeds)
        assertEquals(1, groups.sumOf { it.songs.size })
    }

    @Test
    fun `goes on when one song has no recommendations, and fails when none do`() {
        val seeds = listOf(song("a"), song("b"))
        val one = Recommender({ if (it == "a") throw IOException("no") else listOf(song("c")) }).build(seeds, seeds)
        assertEquals("b", one.single().basedOn.id)
        assertThrows(IOException::class.java) { Recommender({ throw IOException("no") }).build(seeds, seeds) }
        assertTrue(Recommender({ emptyList() }).build(emptyList(), emptyList()).isEmpty())
    }
}
