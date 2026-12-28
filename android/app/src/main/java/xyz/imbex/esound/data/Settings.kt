package xyz.imbex.esound.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Where the audio of a song that isn't on the phone may come from. */
data class AudioSources(
    /** The server's copies of saved songs. */
    val serverCopies: Boolean = true,
    /** YouTube, asked by the phone itself. */
    val youTube: Boolean = true,
    /** The server, which gets songs from YouTube itself or through the computer at home. */
    val serverFetches: Boolean = true,
    /** Whether the phone asks YouTube before the server does. */
    val youTubeFirst: Boolean = false,
)

/** What can be switched on and off on this phone. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val keepAll = MutableStateFlow(prefs.getBoolean("keep_songs", true))
    private val wifi = MutableStateFlow(prefs.getBoolean("wifi_only", true))
    private val sources = MutableStateFlow(
        AudioSources(
            serverCopies = prefs.getBoolean("server_copies", true),
            youTube = prefs.getBoolean("youtube", true),
            serverFetches = prefs.getBoolean("server_fetches", true),
            youTubeFirst = prefs.getBoolean("youtube_first", false),
        ),
    )

    /** Keep every saved song on this phone. */
    val keepSongs: StateFlow<Boolean> get() = keepAll

    /** ... but only load them over Wi-Fi. */
    val wifiOnly: StateFlow<Boolean> get() = wifi

    val audioSources: StateFlow<AudioSources> get() = sources

    fun setKeepSongs(on: Boolean) = set("keep_songs", keepAll, on)

    fun setWifiOnly(on: Boolean) = set("wifi_only", wifi, on)

    fun setAudioSources(new: AudioSources) {
        prefs.edit()
            .putBoolean("server_copies", new.serverCopies)
            .putBoolean("youtube", new.youTube)
            .putBoolean("server_fetches", new.serverFetches)
            .putBoolean("youtube_first", new.youTubeFirst)
            .apply()
        sources.value = new
    }

    private fun set(name: String, state: MutableStateFlow<Boolean>, on: Boolean) {
        prefs.edit().putBoolean(name, on).apply()
        state.value = on
    }
}
