package xyz.imbex.esound.data

import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONException
import org.json.JSONObject

/** The server answered, but with a refusal. [message] can be shown. */
class ServerRefusal(val code: Int, message: String) : IOException(message)

/**
 * The eSound server, which keeps accounts, the list of saved songs, playlists
 * and the list of played songs, and gives the audio of songs that the phone
 * doesn't have.
 */
class Server(private val http: OkHttpClient, private val address: String, private val account: Account) {
    private val patient = http.newBuilder().readTimeout(90, TimeUnit.SECONDS).build()

    /** Signs in with a name or email address. */
    suspend fun signIn(name: String, password: String) =
        account.signIn(call("POST", "auth/login", JSONObject().put("username", name).put("password", password)).getString("token"))

    suspend fun signUp(name: String, email: String, password: String) {
        val details = JSONObject().put("username", name).put("email", email).put("password", password)
        account.signIn(call("POST", "auth/signup", details).getString("token"))
    }

    /** Newest first. Turned around here, because the server gives songs saved in the same second oldest first either way. */
    suspend fun songs(): List<Track> = call("GET", "songs?sort=oldest").getJSONArray("songs").objects().map(Track::from).reversed()

    /** Adds a song to the account and returns it as saved. */
    suspend fun save(track: Track): Track {
        val details = JSONObject()
            .put("url", "https://www.youtube.com/watch?v=${track.video}")
            .put("title", track.title)
            .put("artist", track.artist)
            .put("duration", track.duration)
            .put("thumbnail", track.thumbnail)
        return Track.from(call("POST", "download", details).getJSONObject("song"))
    }

    suspend fun delete(track: Track) = call("DELETE", "songs/${encode(track.id)}")

    /** The playlists, without their songs. */
    suspend fun playlists(): List<Playlist> =
        call("GET", "playlists").getJSONArray("playlists").objects().map { Playlist(it.getString("id"), it.getString("name"), emptyList()) }

    suspend fun songsOf(playlist: Playlist): List<Track> =
        call("GET", "playlists/${encode(playlist.id)}/songs").getJSONArray("songs").objects().map(Track::from)

    suspend fun createPlaylist(name: String): Playlist =
        call("POST", "playlists", JSONObject().put("name", name)).getJSONObject("playlist").let { Playlist(it.getString("id"), it.getString("name"), emptyList()) }

    suspend fun delete(playlist: Playlist) = call("DELETE", "playlists/${encode(playlist.id)}")

    suspend fun add(track: Track, playlist: Playlist) = call("POST", "playlists/${encode(playlist.id)}/songs", JSONObject().put("songId", track.id))

    suspend fun remove(track: Track, playlist: Playlist) = call("DELETE", "playlists/${encode(playlist.id)}/songs/${encode(track.id)}")

    /** Where the server streams a song that isn't saved, through itself or the computer at home. Blocks. */
    fun streamPath(video: String): String = runBlocking { call("GET", "stream-url?url=${encode("https://www.youtube.com/watch?v=$video")}") }.getString("streamUrl")

    suspend fun recent(): List<Track> = recent(call("GET", "search-history"))

    suspend fun addRecent(track: Track): List<Track> {
        val details = JSONObject()
            .put("videoId", track.video)
            .put("title", track.title)
            .put("artist", track.artist)
            .put("duration", track.duration)
            .put("thumbnail", track.thumbnail)
        return recent(call("POST", "search-history", details))
    }

    suspend fun removeRecent(track: Track): List<Track> = recent(call("DELETE", "search-history/${encode(track.video.orEmpty())}"))

    private fun recent(answer: JSONObject) = answer.getJSONArray("items").objects().map {
        Track.onYouTube(it.getString("id"), it.text("title") ?: "Unknown Title", it.text("channel") ?: "YouTube", it.optInt("durationSeconds"), it.text("thumbnail"))
    }

    private suspend fun call(method: String, path: String, body: JSONObject? = null): JSONObject = withContext(Dispatchers.IO) {
        val user = account.user.value
        // The server may first have to get the song from YouTube, or from the computer at home
        val client = if (path.startsWith("stream-url")) patient else http
        val request = Request.Builder().url("$address/api/$path").method(method, body?.toString()?.toRequestBody(JSON))
        if (user != null) request.header("Authorization", "Bearer ${user.token}")
        client.newCall(request.build()).execute().use { response ->
            val text = response.body.string()
            val answer = try {
                JSONObject(text)
            } catch (e: JSONException) {
                throw IOException("The server answered ${response.code} with something else than data", e)
            }
            if (!response.isSuccessful) {
                // The login ran out. Someone may have signed in again meanwhile.
                if (response.code == 401 && user != null && account.user.value == user) account.signOut()
                throw ServerRefusal(response.code, answer.text("error") ?: "The server answered ${response.code}")
            }
            answer
        }
    }

    private fun encode(text: String) = URLEncoder.encode(text, "UTF-8")

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
