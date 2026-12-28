package xyz.imbex.esound.ui

import android.annotation.SuppressLint
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import xyz.imbex.esound.youtube.YouTubeAccount

/** Google's own sign-in page. The person types their details there, and the app keeps the cookies it gets. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun YouTubeSignIn(account: YouTubeAccount, onDone: (signedIn: Boolean) -> Unit) {
    val done by rememberUpdatedState(onDone)
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
        Row(Modifier.padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { done(false) }) { Icon(Icons.Rounded.Close, "Cancel") }
            ScreenTitle("Sign in to YouTube")
        }
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                WebView(context).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    webViewClient = object : WebViewClient() {
                        override fun onPageFinished(view: WebView, url: String?) {
                            val host = url?.toUri()?.host.orEmpty()
                            if (host.endsWith("youtube.com") && account.takeFromBrowser()) done(true)
                        }
                    }
                    loadUrl(YouTubeAccount.SIGN_IN)
                }
            },
            onRelease = { it.destroy() },
        )
    }
}
