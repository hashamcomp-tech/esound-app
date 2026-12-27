package xyz.imbex.esound.data

import org.json.JSONObject

/** A song in the queue. [id] is the page's id for it. */
data class Track(
    val id: String,
    val title: String,
    val artist: String,
    val duration: Double = 0.0,
    val thumbnail: String? = null,
    /** File name in the website's library, or null for a song that isn't saved. */
    val file: String? = null,
    /** YouTube id, or null for an uploaded song. */
    val video: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("artist", artist)
        .put("duration", duration)
        .put("thumbnail", thumbnail)
        .put("file", file)
        .put("video", video)

    companion object {
        /** A YouTube song that isn't saved. The page makes ids in the same way. */
        fun onYouTube(video: String, title: String, artist: String, duration: Int, thumbnail: String?) =
            Track("youtube:$video", title, artist, duration.toDouble(), thumbnail, video = video)

        fun from(json: JSONObject): Track {
            fun text(name: String) = if (json.isNull(name)) null else json.getString(name).ifEmpty { null }
            return Track(
                id = json.getString("id"),
                title = text("title") ?: "Unknown Title",
                artist = text("artist") ?: "Unknown Artist",
                duration = json.optDouble("duration", 0.0).takeIf { it > 0 } ?: 0.0,
                thumbnail = text("thumbnail"),
                file = text("file"),
                video = text("video"),
            )
        }
    }
}
