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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import xyz.imbex.esound.BuildConfig
import xyz.imbex.esound.data.AudioSources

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
        Advanced(model)
        Entry("Open the website", "For eSound Pro and other account settings", Modifier.clickable { browser.openUri(model.website) })
        Entry("Sign out", "Songs stay on this phone", Modifier.clickable {
            onBack()
            model.signOut()
        })
        Entry("eSound ${BuildConfig.VERSION_NAME}", "")
    }
}

/** Where songs that aren't on this phone come from. */
@Composable
private fun Advanced(model: AppViewModel) {
    var open by rememberSaveable { mutableStateOf(false) }
    val sources by model.settings.audioSources.collectAsState()
    fun change(new: AudioSources) = model.settings.setAudioSources(new)
    Entry("Advanced", if (open) "Where songs that aren't on this phone come from" else "Tap to choose where songs come from", Modifier.clickable { open = !open })
    if (!open) return
    Switchable("Server copies of saved songs", "Play and keep saved songs from the files on your server", sources.serverCopies) { change(sources.copy(serverCopies = it)) }
    Switchable("YouTube on this phone", "The phone gets new songs from YouTube itself", sources.youTube) { change(sources.copy(youTube = it)) }
    Switchable("Server and Mac", "Your server gets new songs from YouTube, or through your Mac when YouTube refuses it", sources.serverFetches) { change(sources.copy(serverFetches = it)) }
    Switchable(
        "YouTube on this phone first",
        if (sources.youTubeFirst) "Then the server and Mac if YouTube refuses the phone" else "The server and Mac first, then YouTube on this phone",
        sources.youTubeFirst,
    ) { change(sources.copy(youTubeFirst = it)) }
    if (!sources.youTube && !sources.serverFetches) {
        Text("With both off, only songs on this phone and the server's copies play.", Modifier.padding(horizontal = 20.dp), color = MaterialTheme.colorScheme.error)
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
