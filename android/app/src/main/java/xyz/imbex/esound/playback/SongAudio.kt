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
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.io.OutputStream
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import xyz.imbex.esound.data.AudioSources
import xyz.imbex.esound.data.PhoneSongs
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.AudioLocation
import xyz.imbex.esound.youtube.DirectLookup

/**
 * The audio of songs, for playing and for keeping. It comes from the song's file
 * on this phone, the server's copy, or YouTube, asked by the phone itself. When
 * YouTube refuses the phone, the eSound server gets the song the way the website
 * does: from YouTube itself, or through the computer at home.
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
    /** Asks the server where a song that isn't saved can be streamed, and returns that path. */
    private val streamPathOf: (video: String) -> String,
    /** Which places may be used, as set in the app's settings. */
    private val allowed: () -> AudioSources,
) : DataSource.Factory {
    private enum class Place { PHONE, SERVER_COPY, SERVER_FETCH, SERVER_STREAM, YOUTUBE }

    // The places have different files of the same song, so a song goes on from where it started.
    private val playingFrom = ConcurrentHashMap<String, Place>()
    // Places that didn't give a song lately
    private val failed = ConcurrentHashMap<String, Set<Place>>()
    private val streamPaths = ConcurrentHashMap<String, Pair<String, Long>>()
    // YouTube has each song in several formats. A half-loaded song has to go on in the same one.
    private val formats = context.getSharedPreferences("audio_formats", Context.MODE_PRIVATE)
    private val cache = SimpleCache(
        File(context.cacheDir, "audio"),
        LeastRecentlyUsedCacheEvictor(CACHE_BYTES),
        StandaloneDatabaseProvider(context),
    )
    private val http = OkHttpDataSource.Factory(client)
    // The server answers once it has the song, which can take a while when the computer at home fetches it
    private val patient = OkHttpDataSource.Factory(client.newBuilder().readTimeout(SERVER_WAIT_S, TimeUnit.SECONDS).build())

    private fun cached(key: (Uri) -> String, upstream: DataSource.Factory) =
        CacheDataSource.Factory().setCache(cache).setCacheKeyFactory { key(it.uri) }.setUpstreamDataSourceFactory(upstream)

    private val factories = mapOf(
        Place.PHONE to DataSource.Factory { FileDataSource() },
        Place.SERVER_COPY to cached({ "server:${it.fileName}" }, ResolvingDataSource.Factory(http) {
            it.withUri("$server/audio/${Uri.encode(it.uri.fileName)}".toUri())
        }),
        Place.SERVER_FETCH to cached({ "live:${it.fileName}" }, ResolvingDataSource.Factory(patient) {
            it.withUri("$server/audio/live/${Uri.encode(it.uri.fileName)}".toUri())
        }),
        Place.SERVER_STREAM to cached({ "stream:${it.key}" }, ResolvingDataSource.Factory(patient) {
            it.withUri("$server${streamPath(it.uri.key)}".toUri())
        }),
        Place.YOUTUBE to cached({ it.key }) { YouTubeSource(http.createDataSource(), finder, { it.key }, ::locate) },
    )

    override fun createDataSource(): DataSource = SongDataSource()

    /** Call when a song's audio didn't load, so that the next try goes elsewhere. */
    fun reject(track: Track) {
        val place = playingFrom.remove(track.key) ?: return
        if (place == Place.PHONE) return
        failed.merge(track.key, setOf(place), Set<Place>::plus)
        if (place == Place.YOUTUBE) track.video?.let(finder::reject)
        if (place == Place.SERVER_STREAM) streamPaths.remove(track.key)
    }

    /** Writes a song's whole audio to [out]. Waits while [mayLoad] is false. */
    fun copy(track: Track, out: OutputStream, mayLoad: () -> Boolean) {
        val source = SongDataSource(keeping = true)
        val buffer = ByteArray(64 * 1024)
        var copied = 0L
        try {
            val size = source.open(DataSpec(uriOf(track)))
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

    private fun streamPath(video: String): String {
        val now = System.currentTimeMillis()
        streamPaths[video]?.let { (path, at) -> if (now - at < TICKET_MS) return path }
        return streamPathOf(video).also { streamPaths[video] = it to now }
    }

    /** Where a song can come from, best first. */
    private fun placesOf(uri: Uri, keeping: Boolean): List<Place> {
        val key = uri.key
        if (!keeping && songs.isKept(key)) return listOf(Place.PHONE)
        val sources = allowed()
        // The server's copy is a file that is already there. Getting a song from YouTube through the
        // computer at home takes longest, so the phone can try YouTube itself first (off by default).
        val fetches = listOfNotNull(
            Place.YOUTUBE.takeIf { sources.youTube && uri.isYouTube },
            (if (uri.fileName != null) Place.SERVER_FETCH else Place.SERVER_STREAM).takeIf { sources.serverFetches && uri.isYouTube },
        ).let { if (sources.youTubeFirst) it else it.reversed() }
        val all = listOfNotNull(Place.SERVER_COPY.takeIf { sources.serverCopies && uri.fileName != null }) + fetches
        if (all.isEmpty()) throw IOException("The settings allow no place that has this song")
        val bad = failed[key].orEmpty()
        return all.filter { it !in bad }.ifEmpty { failed.remove(key); all }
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

    private inner class SongDataSource(private val keeping: Boolean = false) : DataSource {
        private val sources = factories.mapValues { it.value.createDataSource() }
        private var current: DataSource? = null

        override fun open(dataSpec: DataSpec): Long {
            val key = dataSpec.uri.key
            val started = playingFrom[key]?.takeIf { dataSpec.position > 0 }
            if (started != null) return openAt(started, dataSpec)
            var problem: IOException? = null
            for (place in placesOf(dataSpec.uri, keeping)) {
                try {
                    return openAt(place, dataSpec).also { playingFrom[key] = place }
                } catch (e: IOException) {
                    if (e is InterruptedIOException && e !is SocketTimeoutException) throw e // Another song was picked
                    Log.i(TAG, "$key didn't come from $place: ${e.message}")
                    current?.close()
                    if (place != Place.PHONE) failed.merge(key, setOf(place), Set<Place>::plus)
                    // YouTube's refusal is told to the person, who can then play the song in YouTube's player
                    problem = if (e is DirectLookup.NotTrusted || problem !is DirectLookup.NotTrusted) e else problem
                }
            }
            throw problem ?: IOException("No place has this song")
        }

        private fun openAt(place: Place, dataSpec: DataSpec): Long {
            val source = sources.getValue(place)
            current = source
            return source.open(if (place == Place.PHONE) dataSpec.withUri(songs.file(dataSpec.uri.key).toUri()) else dataSpec)
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int) = current!!.read(buffer, offset, length)

        override fun getUri(): Uri? = current?.uri

        override fun getResponseHeaders(): Map<String, List<String>> = current?.responseHeaders.orEmpty()

        override fun addTransferListener(transferListener: TransferListener) {
            sources.values.forEach { it.addTransferListener(transferListener) }
        }

        override fun close() {
            current?.close()
            current = null
        }
    }

    companion object {
        private const val TAG = "SongAudio"
        private const val CACHE_BYTES = 512L * 1024 * 1024
        private const val SERVER_WAIT_S = 90L
        private const val TICKET_MS = 5 * 3_600_000L

        fun uriOf(track: Track): Uri = Uri.Builder().scheme("esound").authority("song").appendQueryParameter("key", track.key).apply {
            if (track.file != null) appendQueryParameter("file", track.file)
            if (track.video == null) appendQueryParameter("upload", "1")
        }.build()

        private val Uri.key get() = getQueryParameter("key")!!
        private val Uri.fileName get() = getQueryParameter("file")
        private val Uri.isYouTube get() = getQueryParameter("upload") == null
    }
}
