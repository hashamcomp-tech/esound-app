package xyz.imbex.esound.data

import android.content.Context
import java.io.File
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

/** The audio files of songs kept on this phone, named after [Track.key]. */
class PhoneSongs(context: Context) {
    private val folder = File(context.filesDir, "songs").apply { mkdirs() }
    private val state = MutableStateFlow(
        folder.list().orEmpty().filter { it.endsWith(SUFFIX) }.map { it.removeSuffix(SUFFIX) }.toSet(),
    )

    /** Keys of the songs kept on the phone. */
    val kept: StateFlow<Set<String>> get() = state

    fun file(key: String) = File(folder, key + SUFFIX)

    fun isKept(key: String) = key in state.value

    /** Takes over a finished download. */
    fun keep(key: String, download: File): Boolean {
        if (!download.renameTo(file(key))) return false
        state.update { it + key }
        return true
    }

    fun forget(key: String) {
        state.update { it - key }
        file(key).delete()
    }

    private companion object {
        const val SUFFIX = ".audio"
    }
}
