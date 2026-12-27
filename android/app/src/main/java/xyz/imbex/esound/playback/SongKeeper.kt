package xyz.imbex.esound.playback

import android.util.Log
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.data.Song
import xyz.imbex.esound.data.Songs

/**
 * Keeps songs on the phone, one after the other. Use it on the main thread.
 *
 * [mayLoad] is false while a download would slow down the music. It is asked on
 * several threads.
 * [onChange] hears when a song starts to load (false) and when it is kept (true).
 */
class SongKeeper(
    private val scope: CoroutineScope,
    private val songs: Songs,
    private val audio: SongAudio,
    private val mayLoad: () -> Boolean,
    private val onChange: (file: String, kept: Boolean) -> Unit,
) {
    private var wanted = ArrayDeque<String>()
    private var working = false
    private var current: String? = null
    private var currentForgotten = false
    private val urgent = LinkedHashMap<String, CompletableDeferred<Boolean>>()
    private val gaveUp = mutableSetOf<String>()

    /** Replaces the list of songs to keep. */
    fun keep(files: List<String>) {
        wanted = ArrayDeque(files.filter { it !in gaveUp && !songs.isKept(songs.find(it)) })
        work()
    }

    /** Keeps a song before all others. Tries once, because the page asks again. Returns false if that didn't work. */
    suspend fun keepNow(file: String): Boolean {
        if (songs.isKept(songs.find(file))) return true
        gaveUp -= file
        val result = urgent.getOrPut(file) { CompletableDeferred() }
        work()
        return result.await()
    }

    fun forget(file: String) {
        wanted.remove(file)
        songs.forget(file)
        if (file == current) currentForgotten = true
    }

    private fun work() {
        if (working) return
        working = true
        scope.launch {
            while (true) {
                val file = urgent.keys.firstOrNull() ?: wanted.removeFirstOrNull() ?: break
                while (!mayLoad()) delay(1_000)
                val song = songs.find(file)
                current = file
                currentForgotten = false
                if (!songs.isKept(song)) onChange(file, false)
                val saved = withContext(Dispatchers.IO) { save(song, attempts = if (file in urgent) 1 else ATTEMPTS) }
                current = null
                // Deleted from the library while it was loading
                if (saved && currentForgotten) songs.audioFile(song.key).delete()
                val kept = saved && !currentForgotten
                if (kept) onChange(file, true) else gaveUp += file
                urgent.remove(file)?.complete(kept)
            }
            working = false
        }
    }

    private fun save(song: Song, attempts: Int): Boolean {
        val file = songs.audioFile(song.key)
        if (file.exists()) return true
        val part = File(file.path + ".part")
        repeat(attempts) { attempt ->
            try {
                part.outputStream().use { out -> audio.copy(song, out, mayLoad, startOver = { out.channel.truncate(0) }) }
                if (part.renameTo(file)) return true
            } catch (e: IOException) {
                Log.w(TAG, "Could not keep ${song.key}, attempt ${attempt + 1}", e)
                audio.reject(song)
            }
        }
        part.delete()
        return false
    }

    private companion object {
        const val TAG = "SongKeeper"
        const val ATTEMPTS = 2
    }
}
