package xyz.imbex.esound.youtube

import android.content.Context
import android.webkit.CookieManager
import java.io.File
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * The person's own YouTube account, signed in on this phone. YouTube asks
 * "Sign in to confirm you're not a bot", and yt-dlp then sends this account's
 * cookies, as it does on the Mac with those of its browser. They stay on this
 * phone, in a file only this app can read.
 */
class YouTubeAccount(context: Context) {
    private val file = File(context.filesDir, "youtube-cookies.txt")
    private val state = MutableStateFlow(file.exists())

    val signedIn: StateFlow<Boolean> get() = state

    /** For yt-dlp's --cookies, or null when nobody is signed in. */
    val cookies: File? get() = file.takeIf { state.value && it.exists() }

    /** Takes the cookies of a finished sign-in. Returns false if it wasn't one. */
    fun takeFromBrowser(): Boolean {
        val header = CookieManager.getInstance().getCookie("https://www.youtube.com") ?: return false
        if (!isSignedIn(header)) return false
        file.writeText(netscape(header, System.currentTimeMillis() / 1000 + YEAR_S))
        state.value = true
        return true
    }

    fun signOut() {
        file.delete()
        state.value = false
        CookieManager.getInstance().removeAllCookies(null)
    }

    companion object {
        /** Where the person signs in, which leads to YouTube Music once done. */
        const val SIGN_IN = "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&passive=true&continue=https%3A%2F%2Fmusic.youtube.com%2F"
        private const val YEAR_S = 365L * 24 * 3600

        internal fun isSignedIn(header: String) = Regex("(^|; )(__Secure-3PAPISID|SAPISID)=").containsMatchIn(header)

        /** The browser gives cookies as one header. yt-dlp reads the format of Netscape's browser. */
        internal fun netscape(header: String, expires: Long): String = buildString {
            append("# Netscape HTTP Cookie File\n")
            for (pair in header.split("; ")) {
                val name = pair.substringBefore('=')
                if (name.isEmpty() || '=' !in pair) continue
                append(".youtube.com\tTRUE\t/\tTRUE\t$expires\t$name\t${pair.substringAfter('=')}\n")
            }
        }
    }
}
