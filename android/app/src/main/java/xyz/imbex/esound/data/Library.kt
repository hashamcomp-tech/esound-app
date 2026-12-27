package xyz.imbex.esound.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.io.File
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

/** Everything the user keeps: saved songs, playlists and what they played last. */
data class LibraryContent(
    val songs: List<LibrarySong> = emptyList(),
    val playlists: List<Playlist> = emptyList(),
    val recent: List<Song> = emptyList(),
) {
    private val byId = songs.associateBy { it.song.id }

    fun find(id: String): LibrarySong? = byId[id]
}

class Library(context: Context, private val io: CoroutineDispatcher = Dispatchers.IO) {
    private val db = Database(context)
    private val folder = File(context.filesDir, "songs").apply { mkdirs() }

    /** Null until the first [load]. */
    val content: StateFlow<LibraryContent?> get() = state
    private val state = MutableStateFlow<LibraryContent?>(null)

    fun audioFile(id: String) = File(folder, "$id.audio")

    fun artFile(id: String) = File(folder, "$id.jpg")

    suspend fun load() = change { }

    suspend fun add(song: Song) = change {
        val values = song.toValues().apply {
            put("state", SaveState.SAVING.name)
            put("added_at", System.currentTimeMillis())
        }
        it.insertWithOnConflict("songs", null, values, SQLiteDatabase.CONFLICT_IGNORE)
    }

    suspend fun setState(id: String, saveState: SaveState) = change {
        it.update("songs", ContentValues().apply { put("state", saveState.name) }, "id = ?", arrayOf(id))
    }

    suspend fun remove(id: String) = change {
        it.delete("songs", "id = ?", arrayOf(id))
        audioFile(id).delete()
        artFile(id).delete()
    }

    suspend fun createPlaylist(name: String): Long {
        var id = 0L
        change { id = it.insertOrThrow("playlists", null, ContentValues().apply { put("name", name) }) }
        return id
    }

    suspend fun deletePlaylist(id: Long) = change {
        it.delete("playlists", "id = ?", arrayOf(id.toString()))
    }

    /** The song has to be in the library already. */
    suspend fun addToPlaylist(playlistId: Long, songId: String) = change {
        val values = ContentValues().apply {
            put("playlist_id", playlistId)
            put("song_id", songId)
        }
        it.insertWithOnConflict("playlist_songs", null, values, SQLiteDatabase.CONFLICT_IGNORE)
    }

    suspend fun removeFromPlaylist(playlistId: Long, songId: String) = change {
        it.delete("playlist_songs", "playlist_id = ? AND song_id = ?", arrayOf(playlistId.toString(), songId))
    }

    suspend fun addRecent(song: Song) = change {
        val values = song.toValues().apply { put("played_at", System.currentTimeMillis()) }
        it.insertWithOnConflict("recent", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        it.execSQL("DELETE FROM recent WHERE id NOT IN (SELECT id FROM recent ORDER BY played_at DESC LIMIT $RECENT_LIMIT)")
    }

    suspend fun removeRecent(id: String) = change {
        it.delete("recent", "id = ?", arrayOf(id))
    }

    private suspend fun change(block: (SQLiteDatabase) -> Unit) = withContext(io) {
        synchronized(db) {
            val writable = db.writableDatabase
            writable.beginTransaction()
            try {
                block(writable)
                writable.setTransactionSuccessful()
            } finally {
                writable.endTransaction()
            }
            state.value = read(writable)
        }
    }

    private fun read(db: SQLiteDatabase): LibraryContent {
        val songs = db.rows("SELECT * FROM songs ORDER BY added_at DESC") {
            LibrarySong(it.song(), SaveState.valueOf(it.text("state")), it.getLong(it.getColumnIndexOrThrow("added_at")))
        }
        val byId = songs.associateBy { it.song.id }
        val members = db.rows("SELECT playlist_id, song_id FROM playlist_songs ORDER BY rowid") { it.getLong(0) to it.getString(1) }
            .groupBy({ it.first }, { it.second })
        return LibraryContent(
            songs = songs,
            playlists = db.rows("SELECT id, name FROM playlists ORDER BY id") {
                Playlist(it.getLong(0), it.getString(1), members[it.getLong(0)].orEmpty().mapNotNull(byId::get))
            },
            recent = db.rows("SELECT * FROM recent ORDER BY played_at DESC") { it.song() },
        )
    }

    private class Database(context: Context) : SQLiteOpenHelper(context, "library.db", null, 1) {
        override fun onConfigure(db: SQLiteDatabase) = db.setForeignKeyConstraintsEnabled(true)

        override fun onCreate(db: SQLiteDatabase) {
            val song = "id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, duration INTEGER NOT NULL, thumbnail TEXT"
            db.execSQL("CREATE TABLE songs ($song, state TEXT NOT NULL, added_at INTEGER NOT NULL)")
            db.execSQL("CREATE TABLE recent ($song, played_at INTEGER NOT NULL)")
            db.execSQL("CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)")
            db.execSQL(
                """CREATE TABLE playlist_songs (
                    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
                    song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
                    UNIQUE (playlist_id, song_id))""",
            )
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
    }

    private companion object {
        const val RECENT_LIMIT = 20

        fun Song.toValues() = ContentValues().apply {
            put("id", id)
            put("title", title)
            put("artist", artist)
            put("duration", durationSeconds)
            put("thumbnail", thumbnail)
        }

        fun Cursor.text(column: String): String = getString(getColumnIndexOrThrow(column))

        fun Cursor.song() = Song(
            id = text("id"),
            title = text("title"),
            artist = text("artist"),
            durationSeconds = getInt(getColumnIndexOrThrow("duration")),
            thumbnail = getString(getColumnIndexOrThrow("thumbnail")),
        )

        fun <T> SQLiteDatabase.rows(sql: String, map: (Cursor) -> T): List<T> =
            rawQuery(sql, null).use { cursor -> buildList { while (cursor.moveToNext()) add(map(cursor)) } }
    }
}
