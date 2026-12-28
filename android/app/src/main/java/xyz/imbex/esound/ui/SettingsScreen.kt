package xyz.imbex.esound.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import xyz.imbex.esound.BuildConfig

@Composable
fun SettingsScreen(model: AppViewModel, onBack: () -> Unit, onYouTubeSignIn: () -> Unit) {
    val user by model.user.collectAsState()
    val keepSongs by model.settings.keepSongs.collectAsState()
    val wifiOnly by model.settings.wifiOnly.collectAsState()
    val kept by model.kept.collectAsState()
    val songs = model.library.collectAsState().value?.songs.orEmpty()
    val browser = LocalUriHandler.current
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState())) {
        Row(Modifier.padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") }
            ScreenTitle("Settings")
        }
        Entry("Signed in as ${user?.name.orEmpty()}", "${songs.count { it.key in kept }} of ${songs.size} saved songs are on this phone")
        Switchable("Keep saved songs on this phone", "They start at once and play without internet", keepSongs, model.settings::setKeepSongs)
        Switchable("Only over Wi-Fi", "Songs you save yourself still load right away", wifiOnly, model.settings::setWifiOnly)
        val signedInToYouTube by model.youTubeAccount.signedIn.collectAsState()
        if (signedInToYouTube) {
            Entry("Signed in to YouTube", "Tap to sign out. Songs YouTube asks about are found with your account.", Modifier.clickable { model.youTubeAccount.signOut() })
        } else {
            Entry(
                "Sign in to YouTube",
                "Lets the app ask YouTube as you, like your Mac does, when YouTube asks to confirm you're not a bot. YouTube can restrict accounts used by apps like this, so a spare account is safer.",
                Modifier.clickable(onClick = onYouTubeSignIn),
            )
        }
        Entry("Open the website", "For eSound Pro and other account settings", Modifier.clickable { browser.openUri(model.website) })
        Entry("Sign out", "Songs stay on this phone", Modifier.clickable {
            onBack()
            model.signOut()
        })
        Entry("eSound ${BuildConfig.VERSION_NAME}", "")
    }
}

@Composable
private fun Switchable(title: String, detail: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().toggleable(on, role = Role.Switch, onValueChange = onChange).padding(end = 16.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Entry(title, detail, Modifier.weight(1f))
    Switch(on, onCheckedChange = null)
}

@Composable
private fun Entry(title: String, detail: String, modifier: Modifier = Modifier) = Column(modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp)) {
    Text(title, style = MaterialTheme.typography.bodyLarge)
    if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
