package xyz.imbex.esound.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.distinctUntilChanged
import xyz.imbex.esound.data.LibraryContent
import xyz.imbex.esound.data.Playlist
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.youtube.YouTubeMusic

private enum class Order(val label: String) { RECENT("Recent"), OLDEST("Oldest"), NAME("A-Z") }

@Composable
private fun SearchField(text: String, onChange: (String) -> Unit, placeholder: String, onSearch: () -> Unit) = OutlinedTextField(
    value = text,
    onValueChange = onChange,
    modifier = Modifier.fillMaxWidth(),
    placeholder = { Text(placeholder) },
    leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
    trailingIcon = if (text.isEmpty()) null else {
        { IconButton(onClick = { onChange("") }) { Icon(Icons.Rounded.Close, "Clear search") } }
    },
    singleLine = true,
    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
    keyboardActions = KeyboardActions(onSearch = { onSearch() }),
)

@Composable
fun LibraryScreen(model: AppViewModel, onSettings: () -> Unit) {
    val known = model.library.collectAsState().value
    val content = known ?: LibraryContent()
    var filter by rememberSaveable { mutableStateOf("") }
    var order by rememberSaveable { mutableStateOf(Order.RECENT) }
    val focus = LocalFocusManager.current
    val songs = remember(content.songs, filter, order) {
        val words = filter.trim()
        val matching = content.songs.filter {
            it.title.contains(words, ignoreCase = true) || it.artist.contains(words, ignoreCase = true)
        }
        when (order) {
            Order.RECENT -> matching
            Order.OLDEST -> matching.reversed()
            Order.NAME -> matching.sortedBy { it.title.lowercase() }
        }
    }
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "header") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ScreenTitle("Your Library", Modifier.weight(1f))
                    IconButton(onClick = model::refresh, enabled = !model.refreshing) { Icon(Icons.Rounded.Refresh, "Refresh the library") }
                    IconButton(onClick = onSettings) { Icon(Icons.Rounded.Settings, "Settings") }
                }
                if (content.songs.isNotEmpty()) {
                    SearchField(filter, { filter = it }, "Search your library", onSearch = focus::clearFocus)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Order.entries.forEach { FilterChip(order == it, { order = it }, { Text(it.label) }) }
                    }
                }
            }
        }
        itemsIndexed(songs, key = { _, song -> song.key }) { index, song ->
            SongRow(model, song, onPlay = { model.play(songs, index) })
        }
        if (known == null) item {
            val problem = model.libraryProblem
            if (problem == null) Loading() else Notice(problem, "Try again", model::refresh)
        } else if (content.songs.isEmpty()) item {
            Notice("Songs you save are kept on this phone and play without internet.", "Find songs") { model.tab = Tab.DISCOVER }
        } else if (songs.isEmpty()) item {
            Notice("No saved songs match “${filter.trim()}”.")
        }
    }
}

/** Has the songs on the screen looked up, so they start sooner when they are tapped. */
@Composable
private fun LookAhead(model: AppViewModel, list: LazyListState, songs: List<Track>) = LaunchedEffect(songs) {
    if (songs.isEmpty()) return@LaunchedEffect
    val byKey = songs.associateBy { it.key }
    snapshotFlow { list.layoutInfo.visibleItemsInfo.mapNotNull { byKey[it.key] } }.distinctUntilChanged().collect(model::lookAhead)
}

@Composable
fun ForYouScreen(model: AppViewModel) {
    // Loads again for another account
    LaunchedEffect(model.forYou) { if (model.forYou == Loadable.Empty) model.loadForYou() }
    val list = rememberLazyListState()
    LookAhead(model, list, (model.forYou as? Loadable.Loaded)?.value.orEmpty().flatMap { it.songs })
    LazyColumn(Modifier.fillMaxSize(), list) {
        item(key = "header") {
            Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                ScreenTitle("For You", Modifier.weight(1f))
                IconButton(onClick = { model.loadForYou(force = true) }) { Icon(Icons.Rounded.Refresh, "New recommendations") }
            }
        }
        when (val state = model.forYou) {
            Loadable.Empty, Loadable.Loading -> item { Loading() }
            is Loadable.Failed -> item { Notice(state.message, "Try again") { model.loadForYou(force = true) } }
            is Loadable.Loaded -> {
                if (state.value.isEmpty()) item {
                    Notice("Play or save a few songs, and similar ones show up here.", "Find songs") { model.tab = Tab.DISCOVER }
                }
                state.value.forEach { group ->
                    item { SectionTitle("Because of ${group.basedOn.title}") }
                    itemsIndexed(group.songs, key = { _, song -> song.key }) { index, song ->
                        SongRow(model, song, onPlay = { model.playRecommended(group.songs, index) })
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) = Text(
    text,
    Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 8.dp),
    style = MaterialTheme.typography.titleMedium,
    fontWeight = FontWeight.SemiBold,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
)

@Composable
fun DiscoverScreen(model: AppViewModel) {
    val recent = model.library.collectAsState().value?.recent.orEmpty()
    val focus = LocalFocusManager.current
    fun search(text: String = model.query, source: YouTubeMusic.Source = model.source) {
        focus.clearFocus()
        model.search(text, source)
    }
    val list = rememberLazyListState()
    LookAhead(model, list, (model.results as? Loadable.Loaded)?.value.orEmpty())
    LazyColumn(Modifier.fillMaxSize(), list) {
        item(key = "header") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ScreenTitle("Discover")
                SearchField(model.query, model::type, "Search, or paste a YouTube link", onSearch = { search() })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(model.source == YouTubeMusic.Source.MUSIC, { search(source = YouTubeMusic.Source.MUSIC) }, { Text("Songs") })
                    FilterChip(model.source == YouTubeMusic.Source.VIDEO, { search(source = YouTubeMusic.Source.VIDEO) }, { Text("Videos") })
                }
            }
        }
        items(model.suggestions, key = { "suggestion $it" }) {
            Text(it, Modifier.fillMaxWidth().clickable { search(it) }.padding(horizontal = 20.dp, vertical = 14.dp))
        }
        if (model.suggestions.isEmpty()) when (val state = model.results) {
            Loadable.Empty -> if (recent.isEmpty()) item {
                Notice("Search for any song on YouTube. It plays and saves straight to this phone.")
            } else {
                item { SectionTitle("Recently played") }
                items(recent, key = { it.key }) { song ->
                    SongRow(model, song, onPlay = { model.playFromYouTube(song) }) { close ->
                        DropdownMenuItem(text = { Text("Remove from recently played") }, onClick = {
                            close()
                            model.removeRecent(song)
                        })
                    }
                }
            }
            Loadable.Loading -> item { Loading() }
            is Loadable.Failed -> item { Notice(state.message, "Try again") { search() } }
            is Loadable.Loaded -> {
                if (state.value.isEmpty()) item { Notice("YouTube found nothing for “${model.query.trim()}”.") }
                items(state.value, key = { it.key }) { song -> SongRow(model, song, onPlay = { model.playFromYouTube(song) }) }
            }
        }
    }
}

@Composable
fun PlaylistsScreen(model: AppViewModel) {
    val playlists = model.library.collectAsState().value?.playlists ?: return
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var naming by remember { mutableStateOf(false) }
    val open = playlists.find { it.id == openId }
    if (open != null) {
        BackHandler { openId = null }
        PlaylistScreen(model, open, onBack = { openId = null })
        return
    }
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "header") {
            Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                ScreenTitle("Playlists", Modifier.weight(1f))
                IconButton(onClick = { naming = true }) { Icon(Icons.Rounded.Add, "New playlist") }
            }
        }
        items(playlists, key = { it.id }) { playlist ->
            Column(Modifier.fillMaxWidth().clickable { openId = playlist.id }.padding(horizontal = 16.dp, vertical = 12.dp)) {
                Text(playlist.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                Text(
                    if (playlist.songs.size == 1) "1 song" else "${playlist.songs.size} songs",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (playlists.isEmpty()) item { Notice("Group your songs into playlists.", "New playlist") { naming = true } }
    }
    if (naming) NameDialog(onDone = { naming = false }) { model.createPlaylist(it) }
}

@Composable
private fun PlaylistScreen(model: AppViewModel, playlist: Playlist, onBack: () -> Unit) {
    var deleting by remember { mutableStateOf(false) }
    val songs = playlist.songs
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "header") {
            Row(Modifier.padding(start = 4.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back to playlists") }
                ScreenTitle(playlist.name, Modifier.weight(1f))
                IconButton(onClick = { deleting = true }) { Icon(Icons.Rounded.Delete, "Delete playlist") }
            }
        }
        itemsIndexed(songs, key = { _, song -> song.key }) { index, song ->
            SongRow(model, song, onPlay = { model.play(songs, index) }) { close ->
                DropdownMenuItem(text = { Text("Remove from playlist") }, onClick = {
                    close()
                    model.removeFromPlaylist(playlist, song)
                })
            }
        }
        if (songs.isEmpty()) item { Notice("Use “Add to playlist” in a song's menu to fill this playlist.") }
    }
    if (deleting) AlertDialog(
        onDismissRequest = { deleting = false },
        title = { Text("Delete ${playlist.name}?") },
        text = { Text("Its songs stay in your library.") },
        confirmButton = {
            TextButton(onClick = {
                deleting = false
                model.deletePlaylist(playlist)
            }) { Text("Delete") }
        },
        dismissButton = { TextButton(onClick = { deleting = false }) { Text("Cancel") } },
    )
}
