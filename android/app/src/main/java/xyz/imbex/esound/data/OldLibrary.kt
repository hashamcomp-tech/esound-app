package xyz.imbex.esound.data

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * The library of version 1 of the app, which had no account. It is moved into
 * the account of the first person who signs in. The audio files stay where they
 * are: [Songs] finds them by their YouTube id.
 */
class OldLibrary(private val context: Context) {
    private val file: File = context.getDatabasePath("library.db")

    fun read(): JSONObject {
        if (!file.exists()) return JSONObject().put("songs", JSONArray()).put("playlists", JSONArray()).put("recent", JSONArray())
        return SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READWRITE).use { db ->
            val members = db.rows("SELECT playlist_id, song_id FROM playlist_songs ORDER BY rowid") { it.getLong(0) to it.getString(1) }
                .groupBy({ it.first }, { it.second })
            JSONObject()
                .put("songs", JSONArray(db.rows("SELECT * FROM songs ORDER BY added_at") { it.song() }))
                .put(
                    "playlists",
                    JSONArray(
                        db.rows("SELECT id, name FROM playlists ORDER BY id") {
                            JSONObject().put("name", it.getString(1)).put("videos", JSONArray(members[it.getLong(0)].orEmpty()))
                        },
                    ),
                )
                .put("recent", JSONArray(db.rows("SELECT * FROM recent ORDER BY played_at") { it.song() }))
        }
    }

    /** Call once everything is in an account. */
    fun delete() {
        context.deleteDatabase(file.name)
        // Covers now come from the website's own cache
        File(context.filesDir, "songs").listFiles { it -> it.extension == "jpg" }?.forEach { it.delete() }
    }

    private fun Cursor.song(): JSONObject = JSONObject()
        .put("video", text("id"))
        .put("title", text("title"))
        .put("artist", text("artist"))
        .put("duration", getInt(getColumnIndexOrThrow("duration")))
        .put("thumbnail", text("thumbnail"))

    private fun Cursor.text(column: String): String? = getString(getColumnIndexOrThrow(column))

    private fun <T> SQLiteDatabase.rows(sql: String, map: (Cursor) -> T): List<T> =
        rawQuery(sql, null).use { cursor -> buildList { while (cursor.moveToNext()) add(map(cursor)) } }
}
