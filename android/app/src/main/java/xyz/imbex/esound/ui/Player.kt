package xyz.imbex.esound.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Repeat
import androidx.compose.material.icons.rounded.RepeatOne
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.media3.common.Player
import kotlinx.coroutines.delay
import xyz.imbex.esound.playback.Now
import xyz.imbex.esound.playback.PhonePlayer

/** The playing song's position, refreshed while this is on screen. */
@Composable
private fun rememberPosition(player: PhonePlayer): Long {
    var position by remember { mutableLongStateOf(player.positionMs) }
    LaunchedEffect(player) {
        while (true) {
            position = player.positionMs
            delay(500)
        }
    }
    return position
}

@Composable
fun MiniPlayer(player: PhonePlayer, onOpen: () -> Unit) {
    val now by player.now.collectAsState()
    val song = now.track ?: return
    val position = rememberPosition(player)
    Column(Modifier.background(MaterialTheme.colorScheme.surfaceContainer).clickable(onClickLabel = "Open player", onClick = onOpen)) {
        LinearProgressIndicator(
            progress = { if (now.durationMs > 0) (position.toFloat() / now.durationMs).coerceIn(0f, 1f) else 0f },
            modifier = Modifier.fillMaxWidth().height(2.dp),
            trackColor = MaterialTheme.colorScheme.outlineVariant,
            gapSize = 0.dp,
            drawStopIndicator = {},
        )
        Row(
            Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Cover(song, Modifier.size(48.dp).clip(RoundedCornerShape(8.dp)))
            SongText(song, Modifier.weight(1f).padding(horizontal = 12.dp))
            PlayButton(player, now, Modifier.size(48.dp))
            IconButton(onClick = player::next) { Icon(Icons.Rounded.SkipNext, "Next song") }
        }
    }
}

@Composable
private fun PlayButton(player: PhonePlayer, now: Now, modifier: Modifier = Modifier, iconSize: Int = 28) {
    FilledIconButton(onClick = player::toggle, modifier = modifier, shape = CircleShape) {
        when {
            now.loading -> CircularProgressIndicator(
                Modifier.size(iconSize.dp),
                color = LocalContentColor.current,
                strokeWidth = 2.5.dp,
            )
            now.playing -> Icon(Icons.Rounded.Pause, "Pause", Modifier.size(iconSize.dp))
            else -> Icon(Icons.Rounded.PlayArrow, "Play", Modifier.size(iconSize.dp))
        }
    }
}

@Composable
fun FullPlayer(model: AppViewModel, onClose: () -> Unit) {
    val player = model.player
    val now by player.now.collectAsState()
    val song = now.track ?: return
    Column(
        Modifier
            .fillMaxSize()
            // Keeps taps from reaching the screen underneath
            .clickable(interactionSource = null, indication = null, onClick = {})
            .safeDrawingPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onClose) { Icon(Icons.Rounded.KeyboardArrowDown, "Close player") }
            Spacer(Modifier.weight(1f))
            SongMenu(model, song)
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Cover(song, large = true, modifier = Modifier.widthIn(max = 420.dp).aspectRatio(1f).clip(RoundedCornerShape(16.dp)))
        }
        Row(Modifier.fillMaxWidth().padding(top = 24.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    song.title,
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    song.artist,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            SaveButton(model, song)
        }
        SeekBar(player, now)
        Row(
            Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 32.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val quiet = MaterialTheme.colorScheme.onSurfaceVariant
            val active = MaterialTheme.colorScheme.primary
            IconButton(onClick = player::toggleShuffle) {
                val on = now.shuffled
                Icon(Icons.Rounded.Shuffle, if (on) "Shuffle is on" else "Shuffle is off", tint = if (on) active else quiet)
            }
            IconButton(onClick = player::previous) { Icon(Icons.Rounded.SkipPrevious, "Previous song", Modifier.size(36.dp)) }
            PlayButton(player, now, Modifier.size(72.dp), iconSize = 40)
            IconButton(onClick = player::next) { Icon(Icons.Rounded.SkipNext, "Next song", Modifier.size(36.dp)) }
            IconButton(onClick = player::cycleRepeat) {
                when (now.repeatMode) {
                    Player.REPEAT_MODE_ONE -> Icon(Icons.Rounded.RepeatOne, "Repeating this song", tint = active)
                    Player.REPEAT_MODE_ALL -> Icon(Icons.Rounded.Repeat, "Repeating all songs", tint = active)
                    else -> Icon(Icons.Rounded.Repeat, "Repeat is off", tint = quiet)
                }
            }
        }
    }
}

@Composable
private fun SeekBar(player: PhonePlayer, now: Now) {
    val position = rememberPosition(player)
    val duration = now.durationMs
    var dragging by remember { mutableStateOf(false) }
    var target by remember { mutableFloatStateOf(0f) }
    val shown = if (dragging) (target * duration).toLong() else position
    Column(Modifier.padding(top = 16.dp)) {
        Slider(
            value = if (dragging) target else if (duration > 0) (position.toFloat() / duration).coerceIn(0f, 1f) else 0f,
            onValueChange = {
                dragging = true
                target = it
            },
            onValueChangeFinished = {
                player.seekTo((target * duration).toLong())
                dragging = false
            },
            enabled = duration > 0,
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            val style = MaterialTheme.typography.labelMedium
            val color = MaterialTheme.colorScheme.onSurfaceVariant
            Text(time(shown / 1000), style = style, color = color)
            Text(time(duration / 1000), style = style, color = color)
        }
    }
}
