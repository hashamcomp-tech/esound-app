package xyz.imbex.esound.playback

import android.util.Log
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.data.Library
import xyz.imbex.esound.data.SaveState
import xyz.imbex.esound.data.Song

/** Saves songs to the phone, one after the other. */
class SongSaver(private val scope: CoroutineScope, private val library: Library, private val audio: SongAudio) {
    private val queue = Channel<Song>(Channel.UNLIMITED)

    init {
        scope.launch { for (song in queue) download(song) }
    }

    /** The song is in the library at once, and its audio follows. */
    suspend fun save(song: Song) {
        val known = library.content.value?.find(song.id)
        if (known != null && known.state != SaveState.FAILED) return
        if (known == null) library.add(song) else library.setState(song.id, SaveState.SAVING)
        queue.send(song)
    }

    /** Goes on with songs that were still being saved when the app was closed. */
    suspend fun resume() {
        library.content.value?.songs?.filter { it.state == SaveState.SAVING }?.reversed()?.forEach { queue.send(it.song) }
    }

    private suspend fun download(song: Song) {
        // Removed while it was waiting
        if (library.content.value?.find(song.id) == null) return
        val saved = withContext(Dispatchers.IO) {
            saveArt(song)
            saveAudio(song)
        }
        if (library.content.value?.find(song.id) == null) library.remove(song.id)
        else library.setState(song.id, if (saved) SaveState.SAVED else SaveState.FAILED)
    }

    private fun saveAudio(song: Song): Boolean {
        val file = library.audioFile(song.id)
        if (file.exists()) return true
        val part = File(file.path + ".part")
        repeat(ATTEMPTS) { attempt ->
            try {
                part.outputStream().use { audio.copy(song.id, it) }
                if (part.renameTo(file)) return true
            } catch (e: IOException) {
                Log.w(TAG, "Could not save ${song.id}, attempt ${attempt + 1}", e)
                audio.reject(song.id)
            }
        }
        part.delete()
        return false
    }

    // A missing cover is no reason to call the song failed.
    private fun saveArt(song: Song) {
        val file = library.artFile(song.id)
        if (song.thumbnail == null || file.exists()) return
        try {
            val connection = URL(song.thumbnail).openConnection() as HttpURLConnection
            connection.connectTimeout = 15_000
            connection.readTimeout = 15_000
            val part = File(file.path + ".part")
            connection.inputStream.use { input -> part.outputStream().use { input.copyTo(it) } }
            part.renameTo(file)
        } catch (e: IOException) {
            Log.w(TAG, "Could not save the cover of ${song.id}", e)
        }
    }

    private companion object {
        const val TAG = "SongSaver"
        const val ATTEMPTS = 2
    }
}
