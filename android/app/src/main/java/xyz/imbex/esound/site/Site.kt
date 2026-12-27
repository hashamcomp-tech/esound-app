package xyz.imbex.esound.site

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.MutableContextWrapper
import android.graphics.Color
import android.net.Uri
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.net.toUri
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.data.Song
import xyz.imbex.esound.playback.PhonePlayer
import xyz.imbex.esound.playback.PlaybackService
import xyz.imbex.esound.playback.SongKeeper

/**
 * The eSound website, running in the app. assets/phone.js links the page to the
 * phone: it sends the messages that [receive] handles.
 *
 * The page belongs to the app and not to the screen, because it decides which
 * song comes next. So it goes on when the screen is closed and music is playing.
 */
class Site(private val app: ESoundApp, private val address: String) {
    private val context = MutableContextWrapper(app)
    internal var view: WebView? = null
        private set
    private var activity: Activity? = null
    private var page: JavaScriptReplyProxy? = null
    private var controller: ListenableFuture<MediaController>? = null
    private var shared: String? = null

    /** Called with true when the page can't be reached, and with false when it is loading again. */
    var onUnreachable: (Boolean) -> Unit = {}

    val player: PhonePlayer = PhonePlayer(
        app,
        app.audio,
        onState = ::send,
        onAction = { action, position -> send(message("action").put("action", action).put("position", position)) },
    )
    private val keeper = SongKeeper(app.scope, app.songs, app.audio, mayLoad = { !player.needsNetwork }) { file, kept ->
        send(message("keeping").put("file", file).put("done", kept))
    }

    /** Puts the page on the screen of [activity]. */
    fun show(activity: Activity, parent: ViewGroup) {
        this.activity = activity
        context.baseContext = activity
        val view = view ?: create().also { it.loadUrl(address) }
        (view.parent as? ViewGroup)?.removeView(view)
        parent.addView(view, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    fun hide(activity: Activity) {
        if (this.activity != activity) return
        this.activity = null
        context.baseContext = app
        (view?.parent as? ViewGroup)?.removeView(view)
    }

    fun retry() {
        onUnreachable(false)
        view?.loadUrl(address)
    }

    /** Saves a song whose link was shared from another app. */
    fun share(url: String) {
        shared = url
        passOnShared()
    }

    /** Goes back within the page. Calls [otherwise] if there is nothing to go back from. */
    fun back(otherwise: () -> Unit) {
        val view = view ?: return otherwise()
        if (!isOurs(view.url?.toUri())) {
            if (view.canGoBack()) view.goBack() else view.loadUrl(address)
            return
        }
        view.evaluateJavascript("typeof esoundBack === 'function' && esoundBack()") { if (it != "true") otherwise() }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun create(): WebView {
        val view = WebView(context)
        this.view = view
        view.setBackgroundColor(Color.TRANSPARENT)
        view.overScrollMode = WebView.OVER_SCROLL_NEVER
        // The page has to go on choosing songs while it can't be seen
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
        }
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
        // Only our own website gets to use the phone, not a payment page it leads to
        val ours = setOf(address)
        WebViewCompat.addWebMessageListener(view, "esoundPhone", ours) { _, message, _, isMainFrame, reply ->
            if (!isMainFrame) return@addWebMessageListener
            val json = JSONObject(message.data ?: return@addWebMessageListener)
            if (json.getString("type") == "hello") page = reply
            if (page != null) receive(json)
        }
        val script = app.assets.open("phone.js").bufferedReader().use { it.readText() }
        WebViewCompat.addDocumentStartJavaScript(view, script, ours)
        return view
    }

    private fun receive(message: JSONObject) {
        when (message.getString("type")) {
            "hello" -> {
                player.pause() // A new page doesn't know what was playing
                sendKept()
                passOnShared()
            }
            "songs" -> {
                app.songs.remember(
                    message.getJSONArray("songs").objects().map {
                        Song(it.getString("file"), it.textOrNull("video"), it.getBoolean("ready"))
                    },
                )
                sendKept()
            }
            "load" -> {
                connect()
                player.load(message, songIn(message))
            }
            "keep" -> keeper.keep(message.getJSONArray("files").let { files -> List(files.length()) { files.getString(it) } })
            "save" -> app.scope.launch { answer(message, JSONObject().put("ok", keeper.keepNow(message.getString("file")))) }
            "prepare" -> app.scope.launch { answer(message, JSONObject().put("ok", keeper.prepare(songIn(message)))) }
            "forget" -> keeper.forget(message.getString("file"))
            "oldLibrary" -> answer(message, app.oldLibrary.read())
            "oldLibraryMoved" -> app.oldLibrary.delete()
            else -> player.handle(message)
        }
    }

    private fun songIn(message: JSONObject): Song =
        message.textOrNull("file")?.let(app.songs::find) ?: Song(null, message.getString("video"))

    private fun sendKept() = send(message("kept").put("files", JSONArray(app.songs.kept())))

    private fun passOnShared() {
        val url = shared ?: return
        if (page == null) return
        shared = null
        send(message("share").put("url", url))
    }

    private fun answer(request: JSONObject, value: JSONObject) = send(message("answer").put("id", request.getInt("id")).put("value", value))

    private fun message(type: String) = JSONObject().put("type", type)

    private fun send(message: JSONObject) {
        page?.postMessage(message.toString())
    }

    /** Starts the service that keeps the music going. It runs for as long as this link exists. */
    private fun connect() {
        if (controller != null) return
        val token = SessionToken(app, ComponentName(app, PlaybackService::class.java))
        controller = MediaController.Builder(app, token)
            .setListener(object : MediaController.Listener {
                override fun onDisconnected(controller: MediaController) {
                    this@Site.controller = null
                }
            })
            .buildAsync()
    }

    private fun isOurs(url: Uri?) = url != null && "${url.scheme}://${url.authority}" == address

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            val isWeb = url.scheme == "https" || url.scheme == "http"
            // The page of a payment company leads on to others, and back to ours
            if (isWeb && (isOurs(url) || request.isRedirect || !isOurs(view.url?.toUri()))) return false
            try {
                (activity ?: app).startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (e: ActivityNotFoundException) {
                Log.w(TAG, "No app opens $url", e)
            }
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) {
                Log.w(TAG, "Could not open ${request.url}: ${error.description}")
                onUnreachable(true)
            }
        }

        // Android stopped the page to free memory, or it crashed
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w(TAG, "The page stopped (crashed: ${detail.didCrash()})")
            page = null
            player.pause()
            val parent = view.parent as? ViewGroup
            parent?.removeView(view)
            view.destroy()
            this@Site.view = null
            val screen = activity
            if (screen != null && parent != null) show(screen, parent)
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
            val screen = activity ?: return false.also { result.cancel() }
            AlertDialog.Builder(screen)
                .setMessage(message)
                .setPositiveButton(android.R.string.ok) { _, _ -> result.confirm() }
                .setNegativeButton(android.R.string.cancel) { _, _ -> result.cancel() }
                .setOnCancelListener { result.cancel() }
                .show()
            return true
        }

        override fun onConsoleMessage(message: ConsoleMessage): Boolean {
            Log.i(TAG, "${message.message()} (${message.sourceId().substringAfterLast('/')}:${message.lineNumber()})")
            return true
        }
    }

    companion object {
        private const val TAG = "Site"

        /** False on phones whose Android System WebView is too old for the app. */
        val isSupported: Boolean
            get() = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

        private fun JSONArray.objects(): List<JSONObject> = List(length()) { getJSONObject(it) }

        private fun JSONObject.textOrNull(name: String): String? = if (isNull(name)) null else getString(name)
    }
}
