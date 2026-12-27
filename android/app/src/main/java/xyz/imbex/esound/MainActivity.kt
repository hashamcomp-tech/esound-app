package xyz.imbex.esound

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import xyz.imbex.esound.site.Site

/** Shows the website, and a notice when it can't be reached. */
class MainActivity : ComponentActivity() {
    private val site get() = (application as ESoundApp).site

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        super.onCreate(savedInstanceState)
        if (!Site.isSupported) return askForUpdate()

        setContentView(R.layout.main)
        val screen = findViewById<FrameLayout>(R.id.screen)
        ViewCompat.setOnApplyWindowInsetsListener(screen) { view, insets ->
            val edges = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            WindowInsetsCompat.CONSUMED
        }
        val unreachable = findViewById<View>(R.id.unreachable)
        site.onUnreachable = { unreachable.visibility = if (it) View.VISIBLE else View.GONE }
        findViewById<View>(R.id.retry).setOnClickListener { site.retry() }
        site.show(this, screen)
        onBackPressedDispatcher.addCallback(this) { site.back { moveTaskToBack(true) } }
        if (savedInstanceState == null) openShared(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openShared(intent)
    }

    override fun onDestroy() {
        if (Site.isSupported) site.hide(this)
        super.onDestroy()
    }

    private fun openShared(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND || !Site.isSupported) return
        val link = Regex("https?://\\S+").find(intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty())?.value ?: return
        site.share(link)
    }

    private fun askForUpdate() {
        AlertDialog.Builder(this)
            .setMessage(R.string.old_webview)
            .setPositiveButton(R.string.update) { _, _ ->
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, "market://details?id=com.google.android.webview".toUri()))
                } catch (_: ActivityNotFoundException) {
                    // No Play Store on this phone
                }
                finish()
            }
            .setOnCancelListener { finish() }
            .show()
    }
}
