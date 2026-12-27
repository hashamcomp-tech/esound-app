package xyz.imbex.esound.youtube

import android.content.Context
import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import xyz.imbex.esound.BuildConfig

/**
 * Sets up yt-dlp and keeps it current. YouTube changes every few weeks, and a
 * new yt-dlp then makes songs play again without a new version of the app.
 */
class YtdlpUpdater(private val context: Context) {
    private val prefs = context.getSharedPreferences("yt-dlp", Context.MODE_PRIVATE)
    // Where the library keeps the copy it runs
    private val program = File(context.noBackupFilesDir, "${YoutubeDL.baseName}/${YoutubeDL.ytdlpDirName}/${YoutubeDL.ytdlpBin}")
    private var ready = false
    private var lastCheck = 0L

    private val installed get() = prefs.getString("version", null)

    /** Unpacks Python and yt-dlp the first time, which takes a few seconds. */
    @Synchronized
    fun prepare() {
        if (ready) return
        // After an update of the app, its own yt-dlp can be the newer one.
        if ((installed ?: "") < BuildConfig.YTDLP_VERSION) {
            program.delete()
            prefs.edit().putString("version", BuildConfig.YTDLP_VERSION).apply()
        }
        YoutubeDL.init(context)
        ready = true
    }

    fun updateIfOld() {
        if (System.currentTimeMillis() - prefs.getLong("checked", 0) > DAY_MS) update()
    }

    /** Returns whether a newer yt-dlp was installed. */
    @Synchronized
    fun update(): Boolean {
        prepare()
        val now = System.currentTimeMillis()
        if (now - lastCheck < MIN_CHECK_MS) return false
        lastCheck = now
        return try {
            val latest = latestVersion()
            val isNew = latest > installed.orEmpty()
            if (isNew) install(latest)
            prefs.edit().putLong("checked", now).putString("version", if (isNew) latest else installed).apply()
            isNew
        } catch (e: IOException) {
            Log.w(TAG, "Could not update yt-dlp", e)
            false
        }
    }

    // GitHub sends /latest on to /tag/<version>
    private fun latestVersion(): String {
        val connection = open("$RELEASES/latest").apply { instanceFollowRedirects = false }
        try {
            val target = connection.getHeaderField("Location") ?: throw IOException("No latest release")
            val version = target.substringAfterLast("/tag/", "")
            if (!Regex("\\d{4}\\.\\d{2}\\.\\d{2}(\\.\\d+)?").matches(version)) throw IOException("Unknown version in $target")
            return version
        } finally {
            connection.disconnect()
        }
    }

    private fun install(version: String) {
        val bytes = download("$RELEASES/download/$version/yt-dlp")
        val expected = download("$RELEASES/download/$version/SHA2-256SUMS").decodeToString().lineSequence()
            .map { it.trim().split(Regex("\\s+")) }.firstOrNull { it.getOrNull(1) == "yt-dlp" }?.first()
        val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        if (actual != expected) throw IOException("The download of yt-dlp $version is damaged")
        // A rename leaves the old file whole for a lookup that is still running.
        val fresh = File(program.path + ".new")
        fresh.writeBytes(bytes)
        if (!fresh.renameTo(program)) throw IOException("Could not replace yt-dlp")
        Log.i(TAG, "Updated yt-dlp from $installed to $version")
    }

    private fun download(url: String): ByteArray {
        val connection = open(url)
        try {
            if (connection.responseCode != 200) throw IOException("GitHub answered ${connection.responseCode} for $url")
            return connection.inputStream.use { it.readBytes() }
        } finally {
            connection.disconnect()
        }
    }

    private fun open(url: String) = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 30_000
    }

    private companion object {
        const val TAG = "YtdlpUpdater"
        const val RELEASES = "https://github.com/yt-dlp/yt-dlp/releases"
        const val DAY_MS = 24 * 60 * 60 * 1000L
        const val MIN_CHECK_MS = 10 * 60 * 1000L
    }
}
