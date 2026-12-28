package xyz.imbex.esound.ui

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import xyz.imbex.esound.data.Track

/**
 * Plays a song that YouTube refused to the app in YouTube's own embedded player,
 * as YouTube's rules for it ask: the video is visible and uncovered, the app
 * names itself as the page it is on, and the video stops when the app is left.
 * https://developers.google.com/youtube/terms/required-minimum-functionality
 */
@Composable
fun YouTubeScreen(model: AppViewModel, track: Track, onClose: () -> Unit) {
    val video = track.video ?: return
    var problem by remember(video) { mutableStateOf<String?>(null) }
    val next by rememberUpdatedState(model::nextAfterYouTube)
    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        Row(Modifier.padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onClose) { Icon(Icons.Rounded.Close, "Close YouTube's player") }
            ScreenTitle("Playing on YouTube")
        }
        val signedIn by model.youTubeAccount.signedIn.collectAsState()
        Text(
            "YouTube refused this song to the app for now, so it plays in YouTube's own player. It stops when you leave the app." +
                if (signedIn) "" else " Signing in to YouTube in Settings lets the app ask as you, which YouTube refuses less.",
            Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        key(video) { EmbeddedPlayer(model.website, video, onEnded = { next() }, onError = { problem = it }, Modifier.fillMaxWidth().aspectRatio(16f / 9)) }
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(track.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Text(track.artist, color = MaterialTheme.colorScheme.onSurfaceVariant)
            problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(onClick = { next() }) {
                Icon(Icons.Rounded.SkipNext, contentDescription = null)
                Text("Next song", Modifier.padding(start = 8.dp))
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun EmbeddedPlayer(site: String, video: String, onEnded: () -> Unit, onError: (String) -> Unit, modifier: Modifier) {
    val ended by rememberUpdatedState(onEnded)
    val failed by rememberUpdatedState(onError)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var view by remember { mutableStateOf<WebView?>(null) }
    AndroidView(
        modifier = modifier,
        factory = { context ->
            WebView(context).apply {
                setBackgroundColor(Color.BLACK)
                settings.javaScriptEnabled = true
                settings.mediaPlaybackRequiresUserGesture = false
                webChromeClient = WebChromeClient()
                val main = Handler(Looper.getMainLooper())
                addJavascriptInterface(object {
                    @JavascriptInterface fun ended() = main.post { ended() }.let {}
                    @JavascriptInterface fun failed(code: Int) = main.post { failed(errorText(code)) }.let {}
                }, "esound")
                loadDataWithBaseURL("$site/", page(video), "text/html", "utf-8", null)
                view = this
            }
        },
    )
    DisposableEffect(lifecycle, view) {
        val watcher = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> view?.apply { evaluateJavascript("player && player.pauseVideo()", null); onPause() }
                Lifecycle.Event.ON_START -> view?.onResume()
                else -> Unit
            }
        }
        lifecycle.addObserver(watcher)
        onDispose {
            lifecycle.removeObserver(watcher)
            view?.destroy()
        }
    }
}

/** The page that holds YouTube's player. The address it is loaded at names the app to YouTube. */
private fun page(video: String) = """
<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body, #player { margin: 0; width: 100%; height: 100%; background: #000; }</style></head>
<body><div id="player"></div>
<script>
  var player;
  function onYouTubeIframeAPIReady() {
    player = new YT.Player('player', {
      videoId: '$video',
      playerVars: { autoplay: 1, playsinline: 1 },
      events: {
        onStateChange: function (e) { if (e.data === YT.PlayerState.ENDED) esound.ended(); },
        onError: function (e) { esound.failed(e.data); }
      }
    });
  }
</script>
<script src="https://www.youtube.com/iframe_api"></script>
</body></html>
"""

private fun errorText(code: Int) = when (code) {
    101, 150 -> "The owner of this song doesn't allow it to play outside YouTube."
    100 -> "This song is no longer on YouTube."
    else -> "YouTube's player couldn't play this song."
}
