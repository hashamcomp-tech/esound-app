package xyz.imbex.esound.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import java.util.Locale
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.data.SaveState
import xyz.imbex.esound.data.Song

internal fun time(seconds: Long): String {
    val hours = seconds / 3600
    return if (hours > 0) String.format(Locale.ROOT, "%d:%02d:%02d", hours, seconds / 60 % 60, seconds % 60)
    else String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60)
}

@Composable
fun Cover(song: Song, modifier: Modifier = Modifier) {
    val library = (LocalContext.current.applicationContext as ESoundApp).library
    val saved = remember(song.id) { library.artFile(song.id).takeIf { it.exists() } }
    Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHighest), contentAlignment = Alignment.Center) {
        Icon(Icons.Rounded.MusicNote, contentDescription = null, tint = MaterialTheme.colorScheme.outline)
        AsyncImage(saved ?: song.thumbnail, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
    }
}

@Composable
fun SongText(song: Song, modifier: Modifier = Modifier, highlighted: Boolean = false) = Column(modifier) {
    Text(
        song.title,
        style = MaterialTheme.typography.bodyLarge,
        fontWeight = FontWeight.Medium,
        color = if (highlighted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
    Text(
        song.artist,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

/** One song in a list. [extraMenu] adds entries to its menu. */
@Composable
fun SongRow(
    model: AppViewModel,
    song: Song,
    onPlay: () -> Unit,
    extraMenu: @Composable ((close: () -> Unit) -> Unit)? = null,
) {
    val playing = model.player.state.song?.id == song.id
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClickLabel = "Play", onClick = onPlay)
            .background(if (playing) MaterialTheme.colorScheme.surfaceContainerHigh else MaterialTheme.colorScheme.background)
            .padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Cover(song, Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)))
        SongText(song, Modifier.weight(1f).padding(horizontal = 12.dp), highlighted = playing)
        if (song.durationSeconds > 0) {
            Text(
                time(song.durationSeconds.toLong()),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        SaveButton(model, song)
        SongMenu(model, song, extraMenu)
    }
}

/** Saves a song, and shows whether it is on the phone. */
@Composable
fun SaveButton(model: AppViewModel, song: Song) {
    val content by model.library.collectAsState()
    when (content?.find(song.id)?.state) {
        null -> IconButton(onClick = { model.save(song) }) {
            Icon(Icons.Rounded.Download, "Save to this phone", tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        SaveState.SAVING -> Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
        }
        SaveState.SAVED -> Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.CheckCircle, "On this phone", Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
        }
        SaveState.FAILED -> IconButton(onClick = { model.save(song) }) {
            Icon(Icons.Rounded.Refresh, "Saving failed, try again", tint = MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
fun SongMenu(model: AppViewModel, song: Song, extra: @Composable ((close: () -> Unit) -> Unit)? = null) {
    val content by model.library.collectAsState()
    var open by remember { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) {
            Icon(Icons.Rounded.MoreVert, "More for ${song.title}", tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text("Add to playlist") }, onClick = {
                open = false
                choosing = true
            })
            extra?.invoke { open = false }
            if (content?.find(song.id) != null) {
                DropdownMenuItem(text = { Text("Remove from library") }, onClick = {
                    open = false
                    model.remove(song)
                })
            }
        }
    }
    if (choosing) PlaylistChooser(model, song, onDone = { choosing = false })
}

@Composable
private fun PlaylistChooser(model: AppViewModel, song: Song, onDone: () -> Unit) {
    val playlists = model.library.collectAsState().value?.playlists.orEmpty()
    var naming by remember { mutableStateOf(playlists.isEmpty()) }
    if (naming) {
        NameDialog(onDone) { model.createPlaylist(it, song) }
        return
    }
    AlertDialog(
        onDismissRequest = onDone,
        title = { Text("Add to playlist") },
        text = {
            androidx.compose.foundation.lazy.LazyColumn {
                items(playlists.size) { index ->
                    val playlist = playlists[index]
                    Text(
                        playlist.name,
                        Modifier
                            .fillMaxWidth()
                            .clickable {
                                model.addToPlaylist(playlist, song)
                                onDone()
                            }
                            .padding(vertical = 14.dp),
                        style = MaterialTheme.typography.bodyLarge,
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = { naming = true }) { Text("New playlist") } },
        dismissButton = { TextButton(onClick = onDone) { Text("Cancel") } },
    )
}

@Composable
fun NameDialog(onDone: () -> Unit, onCreate: (String) -> Unit) {
    var name by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDone,
        title = { Text("New playlist") },
        text = { OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true) },
        confirmButton = {
            TextButton(enabled = name.isNotBlank(), onClick = {
                onCreate(name)
                onDone()
            }) { Text("Create") }
        },
        dismissButton = { TextButton(onClick = onDone) { Text("Cancel") } },
    )
}

@Composable
fun ScreenTitle(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.SemiBold)

/** Fills a screen that has nothing to list. */
@Composable
fun Notice(text: String, action: String? = null, onAction: () -> Unit = {}) = Column(
    Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 64.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    if (action != null) TextButton(onClick = onAction, Modifier.padding(top = 8.dp)) { Text(action) }
}

@Composable
fun Loading() = Box(Modifier.fillMaxWidth().padding(64.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
