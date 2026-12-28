package xyz.imbex.esound.data

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import java.io.File

/**
 * The library of version 1 of the app, which had no account. It is moved into
 * the account of the first person who signs in. The audio files stay where they
 * are: [PhoneSongs] finds them by their YouTube id.
 */
class OldLibrary(private val context: Context) {
    private val file: File = context.getDatabasePath("library.db")

    class Content(val songs: List<Track>, val playlists: List<Pair<String, List<String>>>, val recent: List<Track>)

    /** Oldest first. Null if there is no such library, or no longer. */
    fun read(): Content? {
        if (!file.exists()) return null
        return SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READWRITE).use { db ->
            val members = db.rows("SELECT playlist_id, song_id FROM playlist_songs ORDER BY rowid") { it.getLong(0) to it.getString(1) }
                .groupBy({ it.first }, { it.second })
            Content(
                songs = db.rows("SELECT * FROM songs ORDER BY added_at") { it.song() },
                playlists = db.rows("SELECT id, name FROM playlists ORDER BY id") { it.getString(1) to members[it.getLong(0)].orEmpty() },
                recent = db.rows("SELECT * FROM recent ORDER BY played_at") { it.song() },
            )
        }
    }

    /** Call once everything is in an account. */
    fun delete() {
        context.deleteDatabase(file.name)
        // Covers are now loaded and cached like all others
        File(context.filesDir, "songs").listFiles { it -> it.extension == "jpg" }?.forEach { it.delete() }
    }

    private fun Cursor.song() = Track.onYouTube(
        video = text("id")!!,
        title = text("title")!!,
        artist = text("artist")!!,
        duration = getInt(getColumnIndexOrThrow("duration")),
        thumbnail = text("thumbnail"),
    )

    private fun Cursor.text(column: String): String? = getString(getColumnIndexOrThrow(column))

    private fun <T> SQLiteDatabase.rows(sql: String, map: (Cursor) -> T): List<T> =
        rawQuery(sql, null).use { cursor -> buildList { while (cursor.moveToNext()) add(map(cursor)) } }
}
