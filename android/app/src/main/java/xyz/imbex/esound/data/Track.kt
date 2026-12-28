package xyz.imbex.esound.data

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject

/** A song, saved in the account or found on YouTube. */
@Immutable
data class Track(
    /** Its id in the account, or `youtube:<video>` for a song that isn't saved. */
    val id: String,
    val title: String,
    val artist: String,
    val duration: Int = 0,
    val thumbnail: String? = null,
    /** YouTube id, or null for a song that was uploaded on the website. */
    val video: String? = null,
    /** File name on the server. Only used for uploaded songs, which nobody else has. */
    val file: String? = null,
) {
    /** Names the song on this phone, whether it is saved or not. */
    val key: String get() = video ?: file?.substringBeforeLast('.') ?: id

    val cover: String? get() = thumbnail ?: video?.let { "https://i.ytimg.com/vi/$it/mqdefault.jpg" }

    val isSaved: Boolean get() = !id.startsWith(YOUTUBE)

    init {
        // The key becomes a file name
        require('/' !in key) { "$key can't name a song" }
    }

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("artist", artist)
        .put("duration", duration)
        .put("thumbnail", thumbnail)
        .put("youtube_id", video)
        .put("filename", file)

    companion object {
        private const val YOUTUBE = "youtube:"

        /** A song on YouTube that isn't saved. */
        fun onYouTube(video: String, title: String, artist: String, duration: Int, thumbnail: String?) =
            Track("$YOUTUBE$video", title, artist, duration, thumbnail, video)

        /** Reads a song the way the server describes it. */
        fun from(json: JSONObject) = Track(
            id = json.getString("id"),
            title = json.text("title") ?: "Unknown Title",
            artist = json.text("artist") ?: "Unknown Artist",
            duration = json.optDouble("duration", 0.0).takeIf { it > 0 }?.toInt() ?: 0,
            thumbnail = json.text("thumbnail"),
            video = json.text("youtube_id"),
            file = json.text("filename"),
        )
    }
}

internal fun JSONObject.text(name: String): String? = if (isNull(name)) null else getString(name).ifEmpty { null }

internal fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else List(length()) { getJSONObject(it) }

internal fun List<Track>.toJson() = JSONArray(map { it.toJson() })
