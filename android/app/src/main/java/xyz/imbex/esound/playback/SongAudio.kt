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
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.ContentMetadata
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import xyz.imbex.esound.data.Song
import xyz.imbex.esound.data.Songs
import xyz.imbex.esound.youtube.AudioFinder

/**
 * The audio of songs, for playing and for keeping. It comes from the file on
 * this phone, or else from the eSound server if that has a copy, or else from
 * YouTube. What comes over the internet stays in a cache for a while, so playing
 * a song again, or keeping it after playing it, doesn't load it twice.
 */
@OptIn(UnstableApi::class)
class SongAudio(context: Context, private val site: String, private val songs: Songs, private val finder: AudioFinder) : DataSource.Factory {
    private enum class Place { PHONE, SERVER, YOUTUBE }

    // YouTube has each song in several formats. A half-loaded song has to go on in the same one.
    private val formats = context.getSharedPreferences("audio_formats", Context.MODE_PRIVATE)
    // The places have different files of the same song, so a song goes on from where it started.
    private val playingFrom = ConcurrentHashMap<String, Place>()
    private val cache = SimpleCache(
        File(context.cacheDir, "audio"),
        LeastRecentlyUsedCacheEvictor(CACHE_BYTES),
        StandaloneDatabaseProvider(context),
    )
    private val http = DefaultHttpDataSource.Factory().setConnectTimeoutMs(15_000).setReadTimeoutMs(15_000)
    private val server = CacheDataSource.Factory()
        .setCache(cache)
        .setCacheKeyFactory { serverKey(songOf(it.uri)) }
        .setUpstreamDataSourceFactory(
            ResolvingDataSource.Factory(http) { spec ->
                spec.withUri("$site/audio/${Uri.encode(songOf(spec.uri).file)}".toUri())
            },
        )
    private val youTube = CacheDataSource.Factory()
        .setCache(cache)
        .setCacheKeyFactory { songOf(it.uri).key }
        .setUpstreamDataSourceFactory(ResolvingDataSource.Factory(http) { locate(it) })

    override fun createDataSource(): DataSource = SongDataSource()

    /** Call when a song's audio didn't load, so that the next try looks it up again. */
    fun reject(song: Song) {
        song.video?.let(finder::reject)
    }

    /** Writes a song's whole audio to [out], and calls [startOver] if it has to begin again. */
    fun copy(song: Song, out: OutputStream, startOver: () -> Unit = {}) {
        if (song.onServer) {
            try {
                return copy(song, serverKey(song), server, null, out)
            } catch (e: IOException) {
                if (song.video == null) throw e
                Log.w(TAG, "The server didn't give ${song.key}", e)
                startOver()
            }
        }
        val id = song.video ?: throw IOException("Only the server can have ${song.key}, and it doesn't yet")
        copy(song, id, youTube, { finder.find(id, formats.getString(id, null)).size }, out)
    }

    private fun copy(song: Song, cacheKey: String, from: CacheDataSource.Factory, findSize: (() -> Long?)?, out: OutputStream) {
        val cached = ContentMetadata.getContentLength(cache.getContentMetadata(cacheKey)).takeIf { it > 0 && cache.isCached(cacheKey, 0, it) }
        val total = cached ?: findSize?.invoke()
        val source = from.createDataSource()
        val buffer = ByteArray(64 * 1024)
        var position = 0L
        do {
            // YouTube slows down anyone who asks for a whole song at once.
            val length = if (total == null) C.LENGTH_UNSET.toLong() else minOf(CHUNK_BYTES, total - position)
            val start = position
            try {
                val expected = source.open(DataSpec(uriOf(song), position, length))
                while (true) {
                    val read = source.read(buffer, 0, buffer.size)
                    if (read == C.RESULT_END_OF_INPUT) break
                    out.write(buffer, 0, read)
                    position += read
                }
                if (expected != C.LENGTH_UNSET.toLong() && position - start != expected) throw IOException("Got ${position - start} of $expected bytes")
            } finally {
                source.close()
            }
        } while (total != null && position < total && position > start)
        if (position == 0L || (total != null && position != total)) throw IOException("Got $position of $total bytes")
    }

    private fun locate(spec: DataSpec): DataSpec {
        val song = songOf(spec.uri)
        val id = song.video ?: throw IOException("${song.key} isn't on YouTube")
        val location = finder.find(id, formats.getString(id, null))
        if (location.format != formats.getString(id, null)) {
            formats.edit().putString(id, location.format).apply()
            if (cache.getCachedSpans(id).isNotEmpty()) {
                cache.removeResource(id)
                throw IOException("YouTube no longer has $id in the format it was loaded in, so it has to start over")
            }
        }
        return spec.buildUpon().setUri(location.url).setHttpRequestHeaders(spec.httpRequestHeaders + location.headers).build()
    }

    private inner class SongDataSource : DataSource {
        private val sources = mapOf(
            Place.PHONE to FileDataSource(),
            Place.SERVER to server.createDataSource(),
            Place.YOUTUBE to youTube.createDataSource(),
        )
        private var current: DataSource? = null

        override fun open(dataSpec: DataSpec): Long {
            val song = songOf(dataSpec.uri)
            if (dataSpec.position > 0) playingFrom[song.key]?.let { return open(it, song, dataSpec) }
            if (songs.isKept(song)) return open(Place.PHONE, song, dataSpec)
            if (song.onServer) {
                try {
                    return open(Place.SERVER, song, dataSpec)
                } catch (e: IOException) {
                    if (song.video == null) throw e
                    Log.w(TAG, "The server didn't give ${song.key}", e)
                    close()
                }
            }
            return open(Place.YOUTUBE, song, dataSpec)
        }

        private fun open(place: Place, song: Song, spec: DataSpec): Long {
            playingFrom[song.key] = place
            val source = sources.getValue(place)
            current = source
            return source.open(if (place == Place.PHONE) spec.withUri(songs.audioFile(song.key).toUri()) else spec)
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
        private const val CHUNK_BYTES = 1024L * 1024

        private fun serverKey(song: Song) = "server:${song.file}"

        fun uriOf(song: Song): Uri = Uri.Builder().scheme("esound").authority("song").apply {
            song.file?.let { appendQueryParameter("file", it) }
            song.video?.let { appendQueryParameter("video", it) }
            if (song.onServer) appendQueryParameter("server", "1")
        }.build()

        fun songOf(uri: Uri) = Song(uri.getQueryParameter("file"), uri.getQueryParameter("video"), uri.getQueryParameter("server") != null)
    }
}
