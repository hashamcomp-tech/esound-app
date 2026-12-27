package xyz.imbex.esound.playback

import android.content.Context
import android.net.Uri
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
import xyz.imbex.esound.data.Library
import xyz.imbex.esound.youtube.AudioFinder

/**
 * The audio of songs, for playing and for saving. A saved song comes from its
 * file. Any other comes from YouTube and is kept in a cache on the way, so
 * playing it again, or saving it after playing it, doesn't load it twice.
 */
@OptIn(UnstableApi::class)
class SongAudio(context: Context, private val library: Library, private val finder: AudioFinder) : DataSource.Factory {
    // YouTube has each song in several formats. A half-loaded song has to go on in the same one.
    private val formats = context.getSharedPreferences("audio_formats", Context.MODE_PRIVATE)
    private val cache = SimpleCache(
        File(context.cacheDir, "audio"),
        LeastRecentlyUsedCacheEvictor(CACHE_BYTES),
        StandaloneDatabaseProvider(context),
    )
    private val youTube = CacheDataSource.Factory()
        .setCache(cache)
        .setCacheKeyFactory { idOf(it.uri) }
        .setUpstreamDataSourceFactory(
            ResolvingDataSource.Factory(
                DefaultHttpDataSource.Factory().setConnectTimeoutMs(15_000).setReadTimeoutMs(15_000),
            ) { spec -> locate(spec) },
        )

    override fun createDataSource(): DataSource = SongDataSource(FileDataSource(), youTube.createDataSource())

    /** Call when a song's audio didn't load, so that the next try looks it up again. */
    fun reject(id: String) = finder.reject(id)

    /** Writes a song's whole audio to [out]. */
    fun copy(id: String, out: OutputStream) {
        val cached = ContentMetadata.getContentLength(cache.getContentMetadata(id)).takeIf { it > 0 && cache.isCached(id, 0, it) }
        val total = cached ?: finder.find(id, formats.getString(id, null)).size
        val source = youTube.createDataSource()
        val buffer = ByteArray(64 * 1024)
        var position = 0L
        do {
            // YouTube slows down anyone who asks for a whole song at once.
            val length = if (total == null) C.LENGTH_UNSET.toLong() else minOf(CHUNK_BYTES, total - position)
            val start = position
            try {
                source.open(DataSpec(uriOf(id), position, length))
                while (true) {
                    val read = source.read(buffer, 0, buffer.size)
                    if (read == C.RESULT_END_OF_INPUT) break
                    out.write(buffer, 0, read)
                    position += read
                }
            } finally {
                source.close()
            }
        } while (total != null && position < total && position > start)
        if (position == 0L || (total != null && position != total)) throw IOException("Got $position of $total bytes")
    }

    private fun locate(spec: DataSpec): DataSpec {
        val id = idOf(spec.uri)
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

    private inner class SongDataSource(private val file: DataSource, private val youTube: DataSource) : DataSource {
        private var current: DataSource? = null

        override fun open(dataSpec: DataSpec): Long {
            val saved = library.audioFile(idOf(dataSpec.uri))
            return if (saved.exists()) {
                current = file
                file.open(dataSpec.withUri(saved.toUri()))
            } else {
                current = youTube
                youTube.open(dataSpec)
            }
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int) = current!!.read(buffer, offset, length)

        override fun getUri(): Uri? = current?.uri

        override fun getResponseHeaders(): Map<String, List<String>> = current?.responseHeaders.orEmpty()

        override fun addTransferListener(transferListener: TransferListener) {
            file.addTransferListener(transferListener)
            youTube.addTransferListener(transferListener)
        }

        override fun close() {
            current?.close()
            current = null
        }
    }

    companion object {
        private const val CACHE_BYTES = 512L * 1024 * 1024
        private const val CHUNK_BYTES = 1024L * 1024

        fun uriOf(id: String): Uri = "esound://song/$id".toUri()

        private fun idOf(uri: Uri): String = uri.lastPathSegment ?: throw IOException("$uri is not a song")
    }
}
