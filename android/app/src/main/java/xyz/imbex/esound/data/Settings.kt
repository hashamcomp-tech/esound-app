package xyz.imbex.esound.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** What can be switched on and off on this phone. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    private val keepAll = MutableStateFlow(prefs.getBoolean("keep_songs", true))
    private val wifi = MutableStateFlow(prefs.getBoolean("wifi_only", true))

    /** Keep every saved song on this phone. */
    val keepSongs: StateFlow<Boolean> get() = keepAll

    /** ... but only load them over Wi-Fi. */
    val wifiOnly: StateFlow<Boolean> get() = wifi

    fun setKeepSongs(on: Boolean) = set("keep_songs", keepAll, on)

    fun setWifiOnly(on: Boolean) = set("wifi_only", wifi, on)

    private fun set(name: String, state: MutableStateFlow<Boolean>, on: Boolean) {
        prefs.edit().putBoolean(name, on).apply()
        state.value = on
    }
}
