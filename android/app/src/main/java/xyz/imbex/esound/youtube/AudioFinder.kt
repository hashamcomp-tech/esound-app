package xyz.imbex.esound.youtube

import android.content.Context
import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import org.json.JSONObject

/** Where to get a song's audio from. YouTube's addresses stop working after a few hours. */
class AudioLocation(
    val url: String,
    val headers: Map<String, String>,
    val format: String,
    val size: Long?,
    val expiresAt: Long,
)

/** Finds where a song's audio is. */
interface AudioFinder {
    /** Asks for [format] again if given, so a half-loaded song can go on where it stopped. */
    fun find(id: String, format: String? = null): AudioLocation

    /** Forgets an address that didn't work, and searches more thoroughly next time. */
    fun reject(id: String)
}

/**
 * Finds a song's audio on YouTube with yt-dlp, running on the phone itself.
 * Calls block for a few seconds, so keep them off the main thread.
 */
class YtdlpAudioFinder(private val context: Context, private val updater: YtdlpUpdater) : AudioFinder {
    private val found = ConcurrentHashMap<String, AudioLocation>()
    private val locks = ConcurrentHashMap<String, Any>()
    // Songs whose quick lookup gave an address that didn't work
    private val thorough = ConcurrentHashMap.newKeySet<String>()
    // One for the song being played, one for the next song or a save
    private val processes = Semaphore(2, true)
    private val cacheFolder = File(context.cacheDir, "yt-dlp")

    override fun find(id: String, format: String?): AudioLocation = synchronized(locks.getOrPut(id) { Any() }) {
        found[id]?.takeIf { it.expiresAt > System.currentTimeMillis() }?.let { return it }
        val location = try {
            lookUp(id, format)
        } catch (e: InterruptedException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "yt-dlp could not find $id", e)
            // YouTube changes often, and a newer yt-dlp is usually the cure.
            if (!updater.update()) throw IOException(reason(e), e)
            try {
                lookUp(id, format)
            } catch (again: YoutubeDLException) {
                throw IOException(reason(again), again)
            }
        }
        found[id] = location
        return location
    }

    override fun reject(id: String) {
        found.remove(id)
        thorough += id
    }

    private fun lookUp(id: String, format: String?): AudioLocation {
        processes.acquire()
        try {
            updater.prepare()
            if (id !in thorough) {
                try {
                    return run(id, format, quick = true)
                } catch (e: YoutubeDLException) {
                    Log.i(TAG, "Quick lookup of $id failed, trying the full one: ${e.message}")
                }
            }
            return run(id, format, quick = false)
        } finally {
            processes.release()
        }
    }

    private fun run(id: String, format: String?, quick: Boolean): AudioLocation {
        val request = YoutubeDLRequest("https://www.youtube.com/watch?v=$id")
            .addOption("--no-playlist")
            .addOption("--no-warnings")
            .addOption("--socket-timeout", 15)
            .addOption("--cache-dir", cacheFolder.absolutePath)
            .addOption("--format", listOfNotNull(format, FORMATS).joinToString("/"))
            .addOption("--print", "%(.{url,http_headers,format_id,filesize})j")
        // Without JavaScript yt-dlp only asks the YouTube apps that need none.
        // That takes a few seconds, where solving YouTube's puzzle can take 20.
        if (quick) request.addCommands(listOf("--no-js-runtimes"))
        val started = System.currentTimeMillis()
        val output = YoutubeDL.execute(request).out
        Log.i(TAG, "Found $id in ${System.currentTimeMillis() - started} ms (quick: $quick)")
        return parse(output, System.currentTimeMillis())
    }

    companion object {
        private const val TAG = "AudioFinder"
        private const val FORMATS = "bestaudio[ext=m4a][protocol=https]/bestaudio[protocol=https]/best[protocol=https]"

        internal fun parse(output: String, now: Long): AudioLocation {
            val line = output.lineSequence().lastOrNull { it.startsWith("{") } ?: throw IOException("yt-dlp gave no audio address")
            val json = JSONObject(line)
            val url = json.getString("url")
            val headers = json.optJSONObject("http_headers")
            val expires = Regex("[?&/]expire[=/](\\d+)").find(url)?.groupValues?.get(1)?.toLong()?.times(1000)
            return AudioLocation(
                url = url,
                headers = headers?.keys()?.asSequence()?.associateWith { headers.getString(it) }.orEmpty(),
                format = json.getString("format_id"),
                size = json.optLong("filesize").takeIf { it > 0 },
                // A song started just before the address expires still has to load.
                expiresAt = (expires ?: (now + 60 * 60 * 1000)) - 10 * 60 * 1000,
            )
        }

        /** yt-dlp's own words, without the prefix. */
        internal fun reason(e: Exception): String =
            e.message.orEmpty().lineSequence().firstOrNull { it.startsWith("ERROR:") }
                ?.removePrefix("ERROR:")?.replace(Regex("^\\s*\\[youtube] [\\w-]{11}: "), "")?.trim()
                ?: "YouTube didn't give this song's audio"
    }
}
