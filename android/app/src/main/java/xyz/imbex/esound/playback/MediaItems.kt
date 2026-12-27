package xyz.imbex.esound.playback

import android.os.Bundle
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import xyz.imbex.esound.data.Library
import xyz.imbex.esound.data.Song

private const val DURATION = "duration"
private const val THUMBNAIL = "thumbnail"
private const val RADIO = "radio"

/** [radio] songs play on to similar songs when the queue ends. */
fun Song.toMediaItem(library: Library, radio: Boolean): MediaItem {
    val savedArt = library.artFile(id).takeIf { it.exists() }
    return MediaItem.Builder()
        .setMediaId(id)
        .setUri(SongAudio.uriOf(id))
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(title)
                .setArtist(artist)
                .setArtworkUri(savedArt?.toUri() ?: thumbnail?.toUri())
                .setIsPlayable(true)
                .setIsBrowsable(false)
                .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .setExtras(
                    Bundle().apply {
                        putInt(DURATION, durationSeconds)
                        putString(THUMBNAIL, thumbnail)
                        putBoolean(RADIO, radio)
                    },
                )
                .build(),
        )
        .build()
}

val MediaItem.isRadio: Boolean get() = mediaMetadata.extras?.getBoolean(RADIO) == true

fun MediaItem.toSong() = Song(
    id = mediaId,
    title = mediaMetadata.title?.toString().orEmpty(),
    artist = mediaMetadata.artist?.toString().orEmpty(),
    durationSeconds = mediaMetadata.extras?.getInt(DURATION) ?: 0,
    thumbnail = mediaMetadata.extras?.getString(THUMBNAIL),
)
