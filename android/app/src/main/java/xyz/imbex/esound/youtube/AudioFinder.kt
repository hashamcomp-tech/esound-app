package xyz.imbex.esound.youtube

import android.content.Context
import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import org.json.JSONException
import org.json.JSONObject

/** Where to get a song's audio from. YouTube's addresses stop working after a few hours. */
class AudioLocation(
    val url: String,
    val headers: Map<String, String>,
    val format: String,
    val size: Long?,
    val expiresAt: Long,
)

/** When an address stops working. A song started just before that still has to load. */
internal fun expiryOf(url: String, now: Long): Long {
    val expires = Regex("[?&/]expire[=/](\\d+)").find(url)?.groupValues?.get(1)?.toLong()?.times(1000)
    return (expires ?: (now + 60 * 60 * 1000)) - 10 * 60 * 1000
}

/** Finds where a song's audio is. */
interface AudioFinder {
    /** Asks for [format] again if given, so a half-loaded song can go on where it stopped. */
    fun find(id: String, format: String? = null): AudioLocation

    /** Finds a song that may be played soon, if that is quick. */
    fun prepare(id: String, format: String? = null)

    /** Forgets an address that didn't work, and searches more thoroughly next time. */
    fun reject(id: String)
}

/**
 * Finds a song's audio on YouTube: with a quick request of its own, or else with
 * yt-dlp, running on the phone itself. Calls block, for a few seconds if it takes
 * yt-dlp, so keep them off the main thread.
 */
class YouTubeAudioFinder(
    context: Context,
    private val updater: YtdlpUpdater,
    private val direct: DirectLookup,
    private val account: YouTubeAccount,
) : AudioFinder {
    private class Found(val location: AudioLocation, val at: Long)

    private val found = ConcurrentHashMap<String, Found>()
    private val locks = ConcurrentHashMap<String, Any>()
    // Until when YouTube isn't asked anything, after it wanted a proof that this isn't a bot
    @Volatile private var restUntil = 0L
    // Until when only yt-dlp with the signed-in account is used, after the direct request was refused
    @Volatile private var signedInUntil = 0L
    // Songs whose quick lookup gave an address that didn't work
    private val thorough = ConcurrentHashMap.newKeySet<String>()
    // One for the song being played, one for the next song or a save
    private val processes = Semaphore(2, true)
    private val cacheFolder = File(context.cacheDir, "yt-dlp")

    override fun find(id: String, format: String?): AudioLocation = synchronized(locks.getOrPut(id) { Any() }) {
        known(id)?.let { return it }
        if (System.currentTimeMillis() < restUntil) throw DirectLookup.NotTrusted()
        val location = askDirectly(id, format) ?: try {
            lookUp(id, format)
        } catch (e: InterruptedException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "yt-dlp could not find $id", e)
            if ("not a bot" in reason(e)) throw refused()
            // YouTube changes often, and a newer yt-dlp is usually the cure.
            if (!updater.update()) throw IOException(reason(e), e)
            try {
                lookUp(id, format)
            } catch (again: YoutubeDLException) {
                throw IOException(reason(again), again)
            }
        }
        found[id] = Found(location, System.currentTimeMillis())
        return location
    }

    override fun prepare(id: String, format: String?) = synchronized(locks.getOrPut(id) { Any() }) {
        if (known(id) == null) askDirectly(id, format)?.let { found[id] = Found(it, System.currentTimeMillis()) }
    }

    override fun reject(id: String) {
        val now = System.currentTimeMillis()
        // An older address may only have stopped working because the phone went
        // from Wi-Fi to mobile data, so then a new one of the same kind will do
        val at = found.remove(id)?.at ?: return
        if (now - at > FRESH_MS) return
        thorough += id
    }

    private fun known(id: String) = found[id]?.location?.takeIf { it.expiresAt > System.currentTimeMillis() }

    private fun askDirectly(id: String, format: String?): AudioLocation? {
        if (id in thorough || (account.cookies != null && System.currentTimeMillis() < signedInUntil)) return null
        val started = System.currentTimeMillis()
        return try {
            direct.find(id, format).also { Log.i(TAG, "Found $id in ${System.currentTimeMillis() - started} ms (direct)") }
        } catch (e: SocketTimeoutException) {
            Log.w(TAG, "YouTube took too long to answer about $id")
            null
        } catch (e: InterruptedIOException) {
            throw e // Another song was picked
        } catch (e: DirectLookup.NotTrusted) {
            // YouTube asks to sign in. Without an account, yt-dlp would only be another way around that.
            if (account.cookies == null) throw refused()
            Log.i(TAG, "YouTube asked to sign in, so $id is found with the signed-in account")
            signedInUntil = System.currentTimeMillis() + REST_MS
            null
        } catch (e: IOException) {
            Log.w(TAG, "YouTube didn't directly give $id: ${e.message}")
            null
        } catch (e: JSONException) {
            Log.w(TAG, "YouTube's answer about $id has changed", e)
            null
        }
    }

    private fun refused(): IOException {
        Log.w(TAG, "YouTube wants a proof that this is not a bot")
        restUntil = System.currentTimeMillis() + REST_MS
        return DirectLookup.NotTrusted()
    }

    private fun lookUp(id: String, format: String?): AudioLocation {
        processes.acquire()
        try {
            updater.prepare()
            return run(id, format)
        } finally {
            processes.release()
        }
    }

    private fun run(id: String, format: String?): AudioLocation {
        val request = YoutubeDLRequest("https://www.youtube.com/watch?v=$id")
            .addOption("--no-playlist")
            .addOption("--no-warnings")
            .addOption("--socket-timeout", 15)
            .addOption("--cache-dir", cacheFolder.absolutePath)
            .addOption("--format", listOfNotNull(format, FORMATS).joinToString("/"))
            .addOption("--print", "%(.{url,http_headers,format_id,filesize})j")
            // The same as on the Mac: yt-dlp's own choice of YouTube's apps, and the account if there is one
            .apply { account.cookies?.let { addOption("--cookies", it.absolutePath) } }
        val started = System.currentTimeMillis()
        val output = YoutubeDL.execute(request).out
        Log.i(TAG, "Found $id in ${System.currentTimeMillis() - started} ms (yt-dlp)")
        return parse(output, System.currentTimeMillis())
    }

    companion object {
        private const val TAG = "AudioFinder"
        private const val FRESH_MS = 60_000L
        private const val REST_MS = 10 * 60_000L
        private const val FORMATS = "bestaudio[ext=m4a][protocol=https]/bestaudio[protocol=https]/best[protocol=https]"

        internal fun parse(output: String, now: Long): AudioLocation {
            val line = output.lineSequence().lastOrNull { it.startsWith("{") } ?: throw IOException("yt-dlp gave no audio address")
            val json = JSONObject(line)
            val url = json.getString("url")
            val headers = json.optJSONObject("http_headers")
            return AudioLocation(
                url = url,
                headers = headers?.keys()?.asSequence()?.associateWith { headers.getString(it) }.orEmpty(),
                format = json.getString("format_id"),
                size = json.optLong("filesize").takeIf { it > 0 },
                expiresAt = expiryOf(url, now),
            )
        }

        /** yt-dlp's own words, without the prefix. */
        internal fun reason(e: Exception): String =
            e.message.orEmpty().lineSequence().firstOrNull { it.startsWith("ERROR:") }
                ?.removePrefix("ERROR:")?.replace(Regex("^\\s*\\[youtube] [\\w-]{11}: "), "")?.trim()
                ?: "YouTube didn't give this song's audio"
    }
}
