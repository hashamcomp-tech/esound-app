package xyz.imbex.esound.data

/** A song on YouTube, known by its video id. */
data class Song(
    val id: String,
    val title: String,
    val artist: String,
    val durationSeconds: Int = 0,
    val thumbnail: String? = null,
)

enum class SaveState { SAVING, SAVED, FAILED }

data class LibrarySong(val song: Song, val state: SaveState, val addedAt: Long)

data class Playlist(val id: Long, val name: String, val songs: List<LibrarySong>)
