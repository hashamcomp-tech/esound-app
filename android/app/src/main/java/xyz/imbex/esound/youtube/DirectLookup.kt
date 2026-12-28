package xyz.imbex.esound.youtube

import java.io.IOException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * Asks YouTube for a song's audio with a single request, which takes a fraction
 * of a second where starting yt-dlp takes several. It asks the same way as
 * yt-dlp does without JavaScript (its "visionos" client). When YouTube stops
 * answering this, yt-dlp takes over, so copy the new values from there.
 */
class DirectLookup(private val http: OkHttpClient) {
    // YouTube's name for this visitor, from its first answer
    @Volatile private var visitor: String? = null

    /** Connects ahead of time, so the first song needn't wait for that. */
    fun warmUp() {
        http.newCall(Request.Builder().url("https://www.youtube.com/generate_204").build()).execute().close()
    }

    /** Prefers [format], so a half-loaded song can go on where it stopped. */
    fun find(id: String, format: String?): AudioLocation {
        val client = JSONObject(CLIENT)
        val request = Request.Builder().url("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            .header("User-Agent", USER_AGENT)
            .header("Origin", "https://www.youtube.com")
            .header("X-YouTube-Client-Name", CLIENT_NUMBER)
            .header("X-YouTube-Client-Version", client.getString("clientVersion"))
        visitor?.let {
            client.put("visitorData", it)
            request.header("X-Goog-Visitor-Id", it)
        }
        val body = JSONObject()
            .put("context", JSONObject().put("client", client))
            .put("videoId", id)
            .put("contentCheckOk", true)
            .put("racyCheckOk", true)
        val answer = http.newCall(request.post(body.toString().toRequestBody(JSON)).build()).execute().use {
            if (!it.isSuccessful) throw IOException("YouTube answered ${it.code}")
            JSONObject(it.body.string())
        }
        val location = parse(answer, id, format, System.currentTimeMillis())
        visitor = visitor ?: answer.optJSONObject("responseContext")?.optString("visitorData")?.ifEmpty { null }
        return location
    }

    /**
     * YouTube wants a proof that this isn't a bot. That is its decision, so the
     * app doesn't try to get around it: it says so and leaves YouTube alone.
     */
    class NotTrusted : IOException("YouTube is refusing new songs on this connection for now. Songs kept on this phone still play.")

    companion object {
        private val JSON = "application/json".toMediaType()
        private const val CLIENT_NUMBER = "101"
        private const val USER_AGENT =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
        private const val CLIENT = """{"clientName": "VISIONOS", "clientVersion": "1.02", "deviceMake": "Apple",
            "deviceModel": "RealityDevice17,1", "osName": "visionOS", "osVersion": "26.5.23O471", "hl": "en",
            "userAgent": "$USER_AGENT"}"""

        internal fun parse(answer: JSONObject, id: String, format: String?, now: Long): AudioLocation {
            val status = answer.optJSONObject("playabilityStatus")
            if (status?.optString("status") != "OK") {
                val reason = status?.optString("reason")?.ifEmpty { null } ?: "YouTube didn't give this song"
                throw if (status?.optString("status") == "LOGIN_REQUIRED" && "bot" in reason) NotTrusted() else IOException(reason)
            }
            // YouTube can answer with another video when it distrusts someone
            if (answer.optJSONObject("videoDetails")?.optString("videoId") != id) throw IOException("YouTube answered about another video")
            val audio = answer.optJSONObject("streamingData")?.optJSONArray("adaptiveFormats").orEmpty().filter {
                it.optString("mimeType").startsWith("audio/") && it.optString("url").isNotEmpty() &&
                    !it.optBoolean("isDrc") && it.optJSONObject("audioTrack")?.optBoolean("audioIsDefault") != false
            }
            // yt-dlp adds a number to the format of videos in several languages
            val wanted = format?.substringBefore('-')
            val best = audio.find { it.optString("itag") == wanted }
                ?: audio.filter { it.getString("mimeType").startsWith("audio/mp4") }.maxByOrNull { it.optInt("bitrate") }
                ?: audio.maxByOrNull { it.optInt("bitrate") }
                ?: throw IOException("YouTube gave no audio for this song")
            val url = best.getString("url")
            val itag = best.optString("itag")
            return AudioLocation(
                url = url,
                headers = mapOf("User-Agent" to USER_AGENT),
                format = if (itag == wanted) format else itag,
                size = best.optLong("contentLength").takeIf { it > 0 },
                expiresAt = expiryOf(url, now),
            )
        }

        private fun JSONArray?.orEmpty(): List<JSONObject> = if (this == null) emptyList() else List(length()) { getJSONObject(it) }
    }
}
