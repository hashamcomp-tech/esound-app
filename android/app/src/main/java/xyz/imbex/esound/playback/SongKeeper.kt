package xyz.imbex.esound.playback

import android.util.Log
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.data.PhoneSongs
import xyz.imbex.esound.data.Track

/**
 * Keeps songs on the phone, one after the other. Use it on the main thread.
 *
 * [mayLoad] is false while a download would slow down the music. It is asked on
 * several threads. [mayFill] tells whether songs may be kept that nobody just
 * asked for, for example only on Wi-Fi.
 */
class SongKeeper(
    private val scope: CoroutineScope,
    private val songs: PhoneSongs,
    private val audio: SongAudio,
    private val mayLoad: () -> Boolean,
    private val mayFill: () -> Boolean,
) {
    private var wanted = ArrayDeque<Track>()
    private val urgent = LinkedHashMap<String, Track>()
    private var working = false
    private var forgotten = false
    private var refusals = 0
    private val loading = MutableStateFlow<String?>(null)
    private val gaveUp = MutableStateFlow(emptySet<String>())

    /** The key of the song that is being kept now. */
    val current: StateFlow<String?> get() = loading

    /** Keys of songs that couldn't be kept. */
    val failed: StateFlow<Set<String>> get() = gaveUp

    /** Replaces the list of songs to keep when there is time. */
    fun keep(tracks: List<Track>) {
        wanted = ArrayDeque(tracks.filter { it.key !in gaveUp.value && !songs.isKept(it.key) })
        work()
    }

    /** Keeps a song before all others. */
    fun keepNow(track: Track) {
        if (songs.isKept(track.key)) return
        gaveUp.value -= track.key
        urgent[track.key] = track
        work()
    }

    fun forget(key: String) {
        wanted.removeAll { it.key == key }
        urgent.remove(key)
        songs.forget(key)
        if (key == loading.value) forgotten = true
    }

    private fun work() {
        if (working) return
        working = true
        scope.launch {
            while (true) {
                val asked = urgent.values.firstOrNull()
                if (asked == null && !mayFill()) break
                val track = asked ?: wanted.removeFirstOrNull() ?: break
                while (!mayLoad()) delay(1_000)
                if (songs.isKept(track.key)) {
                    urgent.remove(track.key)
                    continue
                }
                forgotten = false
                loading.value = track.key
                val saved = withContext(Dispatchers.IO) { save(track) }
                loading.value = null
                urgent.remove(track.key)
                // Deleted from the library while it was loading
                if (saved && forgotten) songs.forget(track.key)
                if (!saved && !forgotten) gaveUp.value += track.key
                if (asked == null) {
                    refusals = if (saved) 0 else refusals + 1
                    // YouTube distrusts phones that ask for a lot at once
                    if (refusals >= MAX_REFUSALS) wanted.clear()
                    delay(PAUSE_MS)
                }
            }
            working = false
        }
    }

    private fun save(track: Track): Boolean {
        val part = File(songs.file(track.key).path + ".part")
        try {
            part.outputStream().use { audio.copy(track, it, mayLoad) }
            return songs.keep(track.key, part)
        } catch (e: IOException) {
            Log.w(TAG, "Could not keep ${track.key}", e)
            return false
        } finally {
            part.delete()
        }
    }

    private companion object {
        const val TAG = "SongKeeper"
        const val PAUSE_MS = 2_000L
        const val MAX_REFUSALS = 5
    }
}
