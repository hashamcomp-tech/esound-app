package xyz.imbex.esound.playback

import android.net.Uri
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import xyz.imbex.esound.youtube.AudioFinder
import xyz.imbex.esound.youtube.AudioLocation

/**
 * Loads a song from YouTube in pieces, because YouTube refuses or slows down
 * some requests for a whole song. When an address stops working halfway, it asks
 * for a new one and goes on from there, which nobody hears.
 */
@OptIn(UnstableApi::class)
class YouTubeSource(
    private val http: DataSource,
    private val finder: AudioFinder,
    private val videoOf: (Uri) -> String,
    /** Finds the address, and makes sure that it is of the same file as before. */
    private val locate: (video: String) -> AudioLocation,
) : DataSource {
    private var asked: DataSpec? = null
    private var video = ""
    private var position = 0L
    private var end = C.LENGTH_UNSET.toLong()
    private var pieceEnd = 0L
    private var failures = 0

    override fun open(dataSpec: DataSpec): Long {
        asked = dataSpec
        video = videoOf(dataSpec.uri)
        position = dataSpec.position
        failures = 0
        val size = openPiece()
        end = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.position + dataSpec.length else size ?: C.LENGTH_UNSET.toLong()
        return if (end == C.LENGTH_UNSET.toLong()) end else end - dataSpec.position
    }

    /** Returns the size of the whole song. */
    private fun openPiece(): Long? {
        while (true) {
            val location = locate(video)
            val length = asked!!.length
            val last = if (length != C.LENGTH_UNSET.toLong()) asked!!.position + length else location.size
            // Without a size there is no telling where the last piece ends
            val piece = if (last == null) C.LENGTH_UNSET.toLong() else minOf(PIECE_BYTES, last - position)
            try {
                if (piece != 0L) http.open(DataSpec.Builder().setUri(location.url.toUri()).setHttpRequestHeaders(location.headers).setPosition(position).setLength(piece).build())
                pieceEnd = if (last == null) Long.MAX_VALUE else position + piece
                return location.size
            } catch (e: IOException) {
                recover(e)
            }
        }
    }

    /** Returns if it is worth trying again. */
    private fun recover(e: IOException) {
        http.close()
        if (e is InterruptedIOException && e !is SocketTimeoutException) throw e // Another song was picked
        if (++failures > MAX_FAILURES) throw e
        Log.i(TAG, "$video stopped at $position, trying again: ${e.message}")
        if (e is HttpDataSource.InvalidResponseCodeException) finder.reject(video)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        while (true) {
            if (position == end) return C.RESULT_END_OF_INPUT
            try {
                val read = if (position < pieceEnd) http.read(buffer, offset, length) else C.RESULT_END_OF_INPUT
                if (read != C.RESULT_END_OF_INPUT) {
                    position += read
                    failures = 0
                    return read
                }
                if (pieceEnd == Long.MAX_VALUE) return read
                if (position < pieceEnd) throw IOException("YouTube stopped sending")
                http.close()
            } catch (e: IOException) {
                recover(e)
            }
            openPiece()
        }
    }

    override fun getUri(): Uri? = http.uri ?: asked?.uri

    override fun getResponseHeaders(): Map<String, List<String>> = http.responseHeaders

    override fun addTransferListener(transferListener: TransferListener) = http.addTransferListener(transferListener)

    override fun close() = http.close()

    private companion object {
        const val TAG = "YouTubeSource"
        const val PIECE_BYTES = 512L * 1024
        const val MAX_FAILURES = 3
    }
}
