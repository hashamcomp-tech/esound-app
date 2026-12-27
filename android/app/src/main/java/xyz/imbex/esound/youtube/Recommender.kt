package xyz.imbex.esound.youtube

import kotlin.random.Random
import xyz.imbex.esound.data.Song

data class Recommendations(val basedOn: Song, val songs: List<Song>)

/** "For You": the songs YouTube Music plays after a few of the user's own. */
class Recommender(private val upNext: (videoId: String) -> List<Song>, private val random: Random = Random.Default) {

    /** [seeds] are the songs to start from, newest first. [owned] are left out of the picks. */
    fun build(seeds: List<Song>, owned: List<Song>): List<Recommendations> {
        val groups = mutableListOf<Recommendations>()
        val used = owned.flatMap { listOf(it.id, it.key()) }.toMutableSet()
        var failure: Exception? = null

        // The newest first, so the page follows what the user is into now.
        val order = seeds.take(1) + seeds.drop(1).shuffled(random)
        // Some songs have nothing after them, so allow a few spare tries.
        for (seed in order.take(GROUPS * 2)) {
            if (groups.size == GROUPS) break
            val found = try {
                upNext(seed.id)
            } catch (e: Exception) {
                failure = e
                continue
            }
            val picks = found.shuffled(random).filter { it.id !in used && it.key() !in used }
                .distinctBy { it.key() }.take(SONGS_PER_GROUP)
            used += picks.flatMap { listOf(it.id, it.key()) }
            if (picks.isNotEmpty()) groups += Recommendations(seed, picks)
        }
        if (groups.isEmpty()) failure?.let { throw it }
        return groups
    }

    private companion object {
        const val GROUPS = 4
        const val SONGS_PER_GROUP = 8

        // The same song often has several video ids, so also compare names.
        fun Song.key() = "$title|$artist".lowercase().replace(Regex("\\s+"), " ").trim()
    }
}
