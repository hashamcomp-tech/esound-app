package xyz.imbex.esound.youtube

import java.io.IOException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import xyz.imbex.esound.data.Track

/** Searches YouTube Music the way its website does. Calls block, so keep them off the main thread. */
class YouTubeMusic(private val post: (endpoint: String, body: String) -> String) {
    constructor(http: OkHttpClient) : this({ endpoint, body -> http.postToYouTube(endpoint, body) })

    enum class Source(internal val filter: String) {
        MUSIC("EgWKAQIIAWoOEAMQBBAJEAoQBRAREBU%3D"),
        VIDEO("EgWKAQIQAWoOEAMQBBAJEAoQBRAREBU%3D"),
    }

    fun search(query: String, source: Source): List<Track> {
        val reply = call("search", JSONObject().put("query", query).put("params", source.filter))
        return reply.findAll("musicResponsiveListItemRenderer").mapNotNull(::searchResult).distinctBy { it.id }
    }

    fun suggestions(input: String): List<String> {
        val reply = call("music/get_search_suggestions", JSONObject().put("input", input))
        return reply.findAll("searchSuggestionRenderer").mapNotNull { it.optJSONObject("suggestion")?.runs()?.joinToString("") }
    }

    /** The song itself, followed by the songs YouTube Music would play after it. */
    fun radio(videoId: String): List<Track> {
        val body = JSONObject().put("videoId", videoId).put("playlistId", "RDAMVM$videoId").put("isAudioOnly", true)
        return call("next", body).findAll("playlistPanelVideoRenderer").mapNotNull(::queueItem).distinctBy { it.id }
    }

    /** Songs to play after one, without the song itself. */
    fun upNext(videoId: String): List<Track> = radio(videoId).filter { it.video != videoId }

    /** Looks up a video by its id. */
    fun song(videoId: String): Track? = radio(videoId).find { it.video == videoId }

    private fun call(endpoint: String, body: JSONObject): JSONObject {
        val client = JSONObject().put("clientName", "WEB_REMIX").put("clientVersion", CLIENT_VERSION).put("hl", "en")
        body.put("context", JSONObject().put("client", client))
        return JSONObject(post(endpoint, body.toString()))
    }

    private fun searchResult(item: JSONObject): Track? {
        val id = item.optJSONObject("playlistItemData")?.optString("videoId").orEmpty().ifEmpty { return null }
        val columns = item.optJSONArray("flexColumns")?.objects().orEmpty()
            .mapNotNull { it.optJSONObject("musicResponsiveListItemFlexColumnRenderer")?.optJSONObject("text") }
        val title = columns.getOrNull(0)?.runs()?.joinToString("").orEmpty().ifEmpty { return null }
        // "Artist & Artist • Album • 5:21"
        val details = columns.getOrNull(1)?.runs().orEmpty()
        return Track.onYouTube(
            video = id,
            title = title,
            artist = artist(details),
            duration = details.lastOrNull()?.let(::seconds) ?: 0,
            thumbnail = thumbnail(item),
        )
    }

    private fun queueItem(item: JSONObject): Track? {
        val id = item.optString("videoId").ifEmpty { return null }
        val title = item.optJSONObject("title")?.runs()?.joinToString("").orEmpty().ifEmpty { return null }
        return Track.onYouTube(
            video = id,
            title = title,
            artist = artist(item.optJSONObject("longBylineText")?.runs().orEmpty()),
            duration = item.optJSONObject("lengthText")?.runs()?.firstOrNull()?.let(::seconds) ?: 0,
            thumbnail = thumbnail(item),
        )
    }

    private fun artist(details: List<String>) =
        details.takeWhile { it != SEPARATOR }.joinToString("").ifEmpty { "Unknown artist" }

    private fun thumbnail(item: JSONObject): String? {
        val url = item.optJSONObject("thumbnail")?.findAll("thumbnails", JSONArray::class.java)?.firstOrNull()
            ?.objects()?.maxByOrNull { it.optInt("width") }?.optString("url").orEmpty().ifEmpty { return null }
        // Album covers are listed small, but come in any size asked for.
        return url.replace(COVER_SIZE, "=w544-h544")
    }

    companion object {
        private const val CLIENT_VERSION = "1.20261213.16.00"
        private const val SEPARATOR = " • "
        private val COVER_SIZE = Regex("=w\\d+-h\\d+")
        private val VIDEO_LINK = Regex("(?:youtu\\.be/|youtube\\.com/(?:watch\\?(?:[^\\s#]*&)?v=|shorts/|live/|embed/))([\\w-]{11})")

        /** The video id in a YouTube link, or null if the text holds none. */
        fun videoId(text: String): String? = VIDEO_LINK.find(text)?.groupValues?.get(1)

        internal fun seconds(time: String): Int? {
            val parts = time.split(":").map { it.toIntOrNull() ?: return null }
            return if (parts.size in 2..3) parts.fold(0) { total, part -> total * 60 + part } else null
        }

        private fun OkHttpClient.postToYouTube(endpoint: String, body: String): String {
            val request = Request.Builder().url("https://music.youtube.com/youtubei/v1/$endpoint?prettyPrint=false")
                .header("Origin", "https://music.youtube.com")
                .header("User-Agent", USER_AGENT)
                .post(body.toRequestBody(JSON))
                .build()
            return newCall(request).execute().use {
                if (!it.isSuccessful) throw IOException("YouTube Music answered ${it.code}")
                it.body.string()
            }
        }

        private val JSON = "application/json".toMediaType()
        private const val USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"

        private fun JSONArray.objects(): List<JSONObject> = (0 until length()).mapNotNull { optJSONObject(it) }

        private fun JSONObject.runs(): List<String> = optJSONArray("runs")?.objects().orEmpty().map { it.optString("text") }

        private fun JSONObject.findAll(name: String): List<JSONObject> = findAll(name, JSONObject::class.java)

        /** Every value with this name, however deep. YouTube moves its lists around often. */
        private fun <T : Any> JSONObject.findAll(name: String, type: Class<T>): List<T> = buildList {
            fun visit(node: Any?) {
                when (node) {
                    is JSONObject -> for (key in node.keys()) {
                        val value = node.opt(key)
                        if (key == name && type.isInstance(value)) add(type.cast(value)!!) else visit(value)
                    }
                    is JSONArray -> for (i in 0 until node.length()) visit(node.opt(i))
                }
            }
            visit(this@findAll)
        }
    }
}
