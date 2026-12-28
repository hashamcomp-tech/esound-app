package xyz.imbex.esound.playback

import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.OkHttpClient
import xyz.imbex.esound.data.PhoneSongs
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.AudioLocation

/**
 * The audio of songs, for playing and for keeping: from its file on this phone,
 * or else straight from YouTube. Songs saved in the account are the exception: the
 * server already has their files, so they come from there the first time. If it
 * doesn't have one, YouTube is next.
 *
 * What comes over the internet stays in a cache for a while, so playing a song
 * again, or keeping it after playing it, doesn't load it twice.
 */
@OptIn(UnstableApi::class)
class SongAudio(
    context: Context,
    private val server: String,
    private val songs: PhoneSongs,
    private val finder: AudioFinder,
    client: OkHttpClient,
) : DataSource.Factory {
    private enum class Place { PHONE, SERVER, YOUTUBE }

    // The places have different files of the same song, so a song goes on from where it started.
    private val playingFrom = ConcurrentHashMap<String, Place>()
    // Songs whose file the server didn't give
    private val notOnServer = ConcurrentHashMap.newKeySet<String>()
    // YouTube has each song in several formats. A half-loaded song has to go on in the same one.
    private val formats = context.getSharedPreferences("audio_formats", Context.MODE_PRIVATE)
    private val cache = SimpleCache(
        File(context.cacheDir, "audio"),
        LeastRecentlyUsedCacheEvictor(CACHE_BYTES),
        StandaloneDatabaseProvider(context),
    )
    private val lookAhead = Executors.newSingleThreadExecutor()
    private val preparing = AtomicInteger()
    private val http = OkHttpDataSource.Factory(client)
    private val uploaded = CacheDataSource.Factory()
        .setCache(cache)
        .setCacheKeyFactory { "server:${it.uri.fileName}" }
        .setUpstreamDataSourceFactory(
            ResolvingDataSource.Factory(http) { it.withUri("$server/audio/${Uri.encode(it.uri.fileName)}".toUri()) },
        )
    private val youTube = CacheDataSource.Factory()
        .setCache(cache)
        .setCacheKeyFactory { it.uri.key }
        .setUpstreamDataSourceFactory { YouTubeSource(http.createDataSource(), finder, { it.key }, ::locate) }

    override fun createDataSource(): DataSource = SongDataSource()

    /** Looks up songs that may be played soon, instead of those named before. */
    fun prepare(tracks: List<Track>) {
        val number = preparing.incrementAndGet()
        lookAhead.execute {
            for (track in tracks) {
                if (preparing.get() != number) return@execute
                val video = track.video ?: continue
                if (songs.isKept(track.key) || placeOf(uriOf(track)) != Place.YOUTUBE) continue
                try {
                    finder.prepare(video, formats.getString(video, null))
                } catch (e: IOException) {
                    Log.i(TAG, "Not looking ahead: ${e.message}")
                    return@execute
                }
            }
        }
    }

    /** Call when a song's audio didn't load, so that the next try looks it up again. */
    fun reject(track: Track) {
        when (playingFrom.remove(track.key)) {
            Place.PHONE, null -> Unit
            Place.SERVER -> notOnServer += track.key
            Place.YOUTUBE -> track.video?.let(finder::reject)
        }
    }

    /** Writes a song's whole audio to [out]. Waits while [mayLoad] is false. */
    fun copy(track: Track, out: OutputStream, mayLoad: () -> Boolean) {
        val uri = uriOf(track)
        val place = placeOf(uri)
        try {
            copy(uri, place, out, mayLoad)
        } catch (e: HttpDataSource.InvalidResponseCodeException) {
            // Refused before anything was written
            if (place != Place.SERVER || track.video == null) throw e
            notOnServer += track.key
            copy(uri, Place.YOUTUBE, out, mayLoad)
        }
    }

    private fun copy(uri: Uri, place: Place, out: OutputStream, mayLoad: () -> Boolean) {
        val source = (if (place == Place.SERVER) uploaded else youTube).createDataSource()
        val buffer = ByteArray(64 * 1024)
        var copied = 0L
        try {
            val size = source.open(DataSpec(uri))
            while (true) {
                while (!mayLoad()) Thread.sleep(250)
                val read = source.read(buffer, 0, buffer.size)
                if (read == C.RESULT_END_OF_INPUT) break
                out.write(buffer, 0, read)
                copied += read
            }
            if (copied == 0L || (size != C.LENGTH_UNSET.toLong() && copied != size)) throw IOException("Got $copied of $size bytes")
        } finally {
            source.close()
        }
    }

    /** Where a song that isn't on this phone comes from. */
    private fun placeOf(uri: Uri) = when {
        uri.fileName == null -> Place.YOUTUBE
        uri.isUpload || uri.key !in notOnServer -> Place.SERVER
        else -> Place.YOUTUBE
    }

    private fun locate(video: String): AudioLocation {
        val known = formats.getString(video, null)
        val location = finder.find(video, known)
        if (location.format != known) {
            formats.edit().putString(video, location.format).apply()
            if (cache.getCachedSpans(video).isNotEmpty()) {
                cache.removeResource(video)
                throw IOException("YouTube no longer has $video in the format it was loaded in, so it has to start over")
            }
        }
        return location
    }

    private inner class SongDataSource : DataSource {
        private val sources = mapOf(
            Place.PHONE to FileDataSource(),
            Place.SERVER to uploaded.createDataSource(),
            Place.YOUTUBE to youTube.createDataSource(),
        )
        private var current: DataSource? = null

        override fun open(dataSpec: DataSpec): Long {
            val key = dataSpec.uri.key
            val place = playingFrom[key]?.takeIf { dataSpec.position > 0 } ?: when {
                songs.isKept(key) -> Place.PHONE
                else -> placeOf(dataSpec.uri)
            }
            playingFrom[key] = place
            val source = sources.getValue(place)
            current = source
            return source.open(if (place == Place.PHONE) dataSpec.withUri(songs.file(key).toUri()) else dataSpec)
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int) = current!!.read(buffer, offset, length)

        override fun getUri(): Uri? = current?.uri

        override fun getResponseHeaders(): Map<String, List<String>> = current?.responseHeaders.orEmpty()

        override fun addTransferListener(transferListener: TransferListener) = sources.values.forEach { it.addTransferListener(transferListener) }

        override fun close() {
            current?.close()
            current = null
        }
    }

    companion object {
        private const val TAG = "SongAudio"
        private const val CACHE_BYTES = 512L * 1024 * 1024

        fun uriOf(track: Track): Uri = Uri.Builder().scheme("esound").authority("song").appendQueryParameter("key", track.key).apply {
            if (track.file != null) appendQueryParameter("file", track.file)
            if (track.video == null) appendQueryParameter("upload", "1")
        }.build()

        private val Uri.key get() = getQueryParameter("key")!!
        private val Uri.fileName get() = getQueryParameter("file")
        private val Uri.isUpload get() = getQueryParameter("upload") != null
    }
}
