package xyz.imbex.esound.data

import android.content.Context
import java.io.File
import org.json.JSONObject

/**
 * A song of the website's library or one on YouTube.
 *
 * [file] is its file name on the server, and null for a song that isn't in the
 * library. [video] is its YouTube id, and null for an uploaded song. [onServer]
 * tells whether the server has its audio.
 */
data class Song(val file: String?, val video: String?, val onServer: Boolean = false) {
    init {
        require(file != null || video != null)
        // The key becomes a file name
        require('/' !in key) { "$key can't name a song" }
    }

    /** Names the song on this phone. The same video saved in two accounts is one song. */
    val key: String get() = video ?: file!!.substringBeforeLast('.')
}

/** What the app knows about the songs in the website's library, and the ones kept on the phone. */
class Songs(context: Context) {
    // File name on the server -> video and whether the server has it. Kept, so
    // that saved songs play before the website has answered, or without internet.
    private val known = context.getSharedPreferences("songs", Context.MODE_PRIVATE)
    private val folder = File(context.filesDir, "songs").apply { mkdirs() }

    fun remember(songs: List<Song>) {
        val editor = known.edit()
        songs.forEach { editor.putString(it.file, JSONObject().put("video", it.video).put("onServer", it.onServer).toString()) }
        editor.apply()
    }

    fun find(file: String): Song {
        val json = known.getString(file, null)?.let(::JSONObject) ?: return Song(file, null, onServer = true)
        return Song(file, json.optString("video").ifEmpty { null }, json.getBoolean("onServer"))
    }

    fun audioFile(key: String) = File(folder, "$key.audio")

    fun isKept(song: Song) = audioFile(song.key).exists()

    /** File names of the songs kept on the phone. */
    fun kept(): List<String> {
        val keys = folder.list().orEmpty().filter { it.endsWith(".audio") }.map { it.removeSuffix(".audio") }.toSet()
        return known.all.keys.filter { find(it).key in keys }
    }

    fun forget(file: String) {
        audioFile(find(file).key).delete()
        known.edit().remove(file).apply()
    }
}
