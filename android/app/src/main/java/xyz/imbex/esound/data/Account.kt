package xyz.imbex.esound.data

import android.content.Context
import android.util.Base64
import android.webkit.WebView
import java.io.File
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

data class User(val id: String, val name: String, val token: String)

/** Who is signed in on this phone. */
class Account(private val context: Context, private val address: String) {
    private val prefs = context.getSharedPreferences("account", Context.MODE_PRIVATE)
    private val state = MutableStateFlow(prefs.getString("token", null)?.let(::read))

    val user: StateFlow<User?> get() = state

    fun signIn(token: String) {
        val user = read(token) ?: throw JSONException("The server sent an unknown kind of login")
        prefs.edit().putString("token", token).apply()
        state.value = user
    }

    fun signOut() {
        prefs.edit().remove("token").apply()
        state.value = null
    }

    /**
     * Version 2 of the app showed the website, whose storage holds the login.
     * Takes it over once, so nobody has to sign in again after the update.
     * Call it on the main thread.
     */
    suspend fun takeOverFromWebsite() {
        val folder = File(context.dataDir, "app_webview")
        if (!folder.exists()) return
        if (!prefs.getBoolean("took_over", false)) {
            if (state.value == null) withTimeoutOrNull(4_000) { tokenOfWebsite() }?.let(::read)?.let { signIn(it.token) }
            prefs.edit().putBoolean("took_over", true).apply()
        } else {
            // The website's files were in use until the app was started again
            withContext(Dispatchers.IO) { folder.deleteRecursively() }
        }
    }

    private suspend fun tokenOfWebsite(): String? {
        val page = try {
            WebView(context)
        } catch (e: Exception) {
            return null // No working WebView on this phone
        }
        try {
            page.settings.javaScriptEnabled = true
            page.settings.domStorageEnabled = true
            val answer = suspendCancellableCoroutine { done ->
                page.webViewClient = object : android.webkit.WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        view.evaluateJavascript("localStorage.getItem('esound_token')") { if (done.isActive) done.resume(it) }
                    }
                }
                // An empty page that counts as the website's, without the internet
                page.loadDataWithBaseURL("$address/", "<html></html>", "text/html", null, null)
            }
            return JSONTokener(answer).nextValue() as? String
        } finally {
            page.destroy()
        }
    }

    // A login is a signed note that says whose it is
    private fun read(token: String): User? = try {
        val json = JSONObject(Base64.decode(token.split(".")[1], Base64.URL_SAFE).decodeToString())
        User(json.getString("id"), json.getString("username"), token)
    } catch (e: Exception) {
        null
    }
}
