package xyz.imbex.esound.data

import android.content.Context
import android.util.Log
import androidx.compose.runtime.Immutable
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

@Immutable
data class Playlist(val id: String, val name: String, val songs: List<Track>)

/** Everything in the account. Songs are listed newest first. */
@Immutable
data class LibraryContent(
    val songs: List<Track> = emptyList(),
    val playlists: List<Playlist> = emptyList(),
    val recent: List<Track> = emptyList(),
) {
    private val byKey = songs.associateBy { it.key }

    /** The saved copy of a song, if there is one. */
    fun find(key: String): Track? = byKey[key]

    fun toJson(): JSONObject = JSONObject()
        .put("songs", songs.toJson())
        .put("playlists", JSONArray(playlists.map { JSONObject().put("id", it.id).put("name", it.name).put("songs", it.songs.toJson()) }))
        .put("recent", recent.toJson())

    companion object {
        fun from(json: JSONObject) = LibraryContent(
            songs = json.getJSONArray("songs").objects().map(Track::from),
            playlists = json.getJSONArray("playlists").objects().map {
                Playlist(it.getString("id"), it.getString("name"), it.getJSONArray("songs").objects().map(Track::from))
            },
            recent = json.getJSONArray("recent").objects().map(Track::from),
        )
    }
}

/**
 * The library of whoever is signed in. The phone has its own copy of the lists,
 * so they show at once and without internet. The server's version wins.
 */
class Library(context: Context, private val server: Server, private val account: Account, private val old: OldLibrary) {
    private val folder = File(context.filesDir, "library").apply { mkdirs() }
    private val state = MutableStateFlow<LibraryContent?>(null)
    // One change at a time, so an older list never replaces a newer one
    private val changes = Mutex()
    private var owner: User? = null

    /** Null while nobody is signed in, and until the first list is there. */
    val content: StateFlow<LibraryContent?> get() = state

    /** Shows the lists that this phone has of the person who is signed in. */
    suspend fun open() = changes.withLock {
        val user = account.user.value
        if (user?.id == owner?.id) return@withLock
        owner = user
        state.value = if (user == null) null else withContext(Dispatchers.IO) { read(user) }
    }

    /** Gets the lists from the server. */
    suspend fun refresh() = changes.withLock {
        val user = account.user.value ?: return@withLock
        moveOldLibrary()
        val fresh = coroutineScope {
            val songs = async { server.songs() }
            val recent = async { server.recent() }
            val playlists = server.playlists().map { async { it.copy(songs = server.songsOf(it)) } }
            LibraryContent(songs.await(), playlists.awaitAll(), recent.await())
        }
        show(user, fresh)
    }

    /** Saves a song in the account. Returns the saved one. */
    suspend fun save(track: Track): Track = changes.withLock {
        state.value?.find(track.key)?.let { return it }
        server.save(track).also { saved -> change { copy(songs = listOf(saved) + songs) } }
    }

    suspend fun remove(track: Track) = changes.withLock {
        server.delete(track)
        change {
            copy(
                songs = songs.filter { it.id != track.id },
                playlists = playlists.map { list -> list.copy(songs = list.songs.filter { it.id != track.id }) },
            )
        }
    }

    suspend fun createPlaylist(name: String): Playlist = changes.withLock {
        server.createPlaylist(name).also { new -> change { copy(playlists = listOf(new) + playlists) } }
    }

    suspend fun delete(playlist: Playlist) = changes.withLock {
        server.delete(playlist)
        change { copy(playlists = playlists.filter { it.id != playlist.id }) }
    }

    /** The song has to be saved already. */
    suspend fun add(track: Track, playlist: Playlist) = changes.withLock {
        server.add(track, playlist)
        change(playlist) { songs -> songs.filter { it.id != track.id } + track }
    }

    suspend fun remove(track: Track, playlist: Playlist) = changes.withLock {
        server.remove(track, playlist)
        change(playlist) { songs -> songs.filter { it.id != track.id } }
    }

    suspend fun addRecent(track: Track) = changes.withLock {
        val recent = server.addRecent(track)
        change { copy(recent = recent) }
    }

    suspend fun removeRecent(track: Track) = changes.withLock {
        val recent = server.removeRecent(track)
        change { copy(recent = recent) }
    }

    private suspend fun change(playlist: Playlist, edit: (List<Track>) -> List<Track>) =
        change { copy(playlists = playlists.map { if (it.id == playlist.id) it.copy(songs = edit(it.songs)) else it }) }

    private suspend fun change(edit: LibraryContent.() -> LibraryContent) {
        val user = account.user.value ?: return
        show(user, (state.value ?: LibraryContent()).edit())
    }

    private suspend fun show(user: User, content: LibraryContent) {
        if (account.user.value?.id != user.id) return // Someone else signed in meanwhile
        owner = user
        state.value = content
        withContext(Dispatchers.IO) {
            val fresh = File(folder, "${user.id}.new")
            fresh.writeText(content.toJson().toString())
            fresh.renameTo(fileOf(user))
        }
    }

    private fun fileOf(user: User) = File(folder, "${user.id}.json")

    private fun read(user: User): LibraryContent? = try {
        fileOf(user).takeIf { it.exists() }?.let { LibraryContent.from(JSONObject(it.readText())) }
    } catch (e: IOException) {
        null.also { Log.w(TAG, "Could not read the library", e) }
    } catch (e: JSONException) {
        null.also { Log.w(TAG, "The library's file is damaged", e) }
    }

    /** Puts what version 1 of the app left on this phone into the account. Goes on where it stopped if it fails. */
    private suspend fun moveOldLibrary() {
        val left = withContext(Dispatchers.IO) { old.read() } ?: return
        val saved = left.songs.associate { it.key to server.save(it) }
        val existing = server.playlists()
        for ((name, videos) in left.playlists) {
            val playlist = existing.find { it.name == name } ?: server.createPlaylist(name)
            videos.mapNotNull(saved::get).forEach { server.add(it, playlist) }
        }
        left.recent.forEach { server.addRecent(it) }
        withContext(Dispatchers.IO) { old.delete() }
    }

    private companion object {
        const val TAG = "Library"
    }
}
