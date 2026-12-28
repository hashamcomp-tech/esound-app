package xyz.imbex.esound.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

private val Tab.icon: ImageVector
    get() = when (this) {
        Tab.LIBRARY -> Icons.Rounded.LibraryMusic
        Tab.FOR_YOU -> Icons.Rounded.AutoAwesome
        Tab.DISCOVER -> Icons.Rounded.Search
        Tab.PLAYLISTS -> Icons.AutoMirrored.Rounded.QueueMusic
    }

@Composable
fun AppScreen(model: AppViewModel) {
    val user by model.user.collectAsState()
    if (user == null) return SignInScreen(model)

    var playerOpen by rememberSaveable { mutableStateOf(false) }
    var settingsOpen by rememberSaveable { mutableStateOf(false) }
    var signingInToYouTube by rememberSaveable { mutableStateOf(false) }
    val hasSong by remember { model.player.now.map { it.track != null }.distinctUntilChanged() }.collectAsState(false)
    val snackbar = remember { SnackbarHostState() }
    val tabState = rememberSaveableStateHolder()
    LaunchedEffect(Unit) { model.messages.collectLatest { snackbar.showSnackbar(it) } }
    // Songs saved on the website show up while the app is open
    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000)
            model.refreshIfOld()
        }
    }

    BackHandler(enabled = model.tab != Tab.LIBRARY) { model.tab = Tab.LIBRARY }

    Box(Modifier.fillMaxSize()) {
        Scaffold(
            containerColor = MaterialTheme.colorScheme.background,
            snackbarHost = { SnackbarHost(snackbar) },
            bottomBar = {
                Column {
                    if (hasSong) MiniPlayer(model.player, onOpen = { playerOpen = true })
                    NavigationBar {
                        Tab.entries.forEach { tab ->
                            NavigationBarItem(
                                selected = model.tab == tab,
                                onClick = { model.tab = tab },
                                icon = { Icon(tab.icon, contentDescription = null) },
                                label = { Text(tab.label) },
                            )
                        }
                    }
                }
            },
        ) { insets ->
            Box(Modifier.padding(insets).fillMaxSize()) {
                tabState.SaveableStateProvider(model.tab) {
                    when (model.tab) {
                        Tab.LIBRARY -> LibraryScreen(model, onSettings = { settingsOpen = true })
                        Tab.FOR_YOU -> ForYouScreen(model)
                        Tab.DISCOVER -> DiscoverScreen(model)
                        Tab.PLAYLISTS -> PlaylistsScreen(model)
                    }
                }
            }
        }
        AnimatedVisibility(settingsOpen, enter = slideInVertically { it }, exit = slideOutVertically { it }) {
            BackHandler { settingsOpen = false }
            Surface(color = MaterialTheme.colorScheme.background) { SettingsScreen(model, onBack = { settingsOpen = false }, onYouTubeSignIn = { signingInToYouTube = true }) }
        }
        AnimatedVisibility(signingInToYouTube, enter = slideInVertically { it }, exit = slideOutVertically { it }) {
            BackHandler { signingInToYouTube = false }
            Surface(color = MaterialTheme.colorScheme.background) {
                YouTubeSignIn(model.youTubeAccount) { signedIn ->
                    signingInToYouTube = false
                    if (signedIn) model.signedInToYouTube()
                }
            }
        }
        val onYouTube = model.onYouTube
        AnimatedVisibility(onYouTube != null, enter = slideInVertically { it }, exit = slideOutVertically { it }) {
            BackHandler(onBack = model::closeYouTube)
            Surface(color = MaterialTheme.colorScheme.background) {
                // Keeps the last song while the screen slides away
                val shown = remember { mutableStateOf(onYouTube) }
                if (onYouTube != null) shown.value = onYouTube
                shown.value?.let { YouTubeScreen(model, it, onClose = model::closeYouTube) }
            }
        }
        AnimatedVisibility(
            visible = playerOpen && hasSong,
            enter = slideInVertically { it },
            exit = slideOutVertically { it },
        ) {
            BackHandler { playerOpen = false }
            // Outside the Scaffold, text and icons would otherwise be black
            Surface(color = MaterialTheme.colorScheme.background) {
                FullPlayer(model, onClose = { playerOpen = false })
            }
        }
    }
}
