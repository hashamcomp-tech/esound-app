package xyz.imbex.esound.ui

import android.app.Application
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.data.Playlist
import xyz.imbex.esound.data.ServerRefusal
import xyz.imbex.esound.data.Track
import xyz.imbex.esound.data.objects
import xyz.imbex.esound.data.toJson
import xyz.imbex.esound.youtube.Recommendations
import xyz.imbex.esound.youtube.Recommender
import xyz.imbex.esound.youtube.YouTubeMusic

enum class Tab(val label: String) { LIBRARY("Library"), FOR_YOU("For You"), DISCOVER("Discover"), PLAYLISTS("Playlists") }

/** Where a song is, as its button shows. */
enum class SongPlace { NOWHERE, ACCOUNT, COMING, PHONE, FAILED }

/** A list that is loaded from the internet. */
sealed interface Loadable<out T> {
    data object Empty : Loadable<Nothing>
    data object Loading : Loadable<Nothing>
    data class Loaded<T>(val value: T) : Loadable<T>
    data class Failed(val message: String) : Loadable<Nothing>
}

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as ESoundApp
    private val recommender = Recommender(app.youTube::upNext)

    val user = app.account.user
    val library = app.library.content
    val player = app.player
    val settings = app.settings
    val kept = app.songs.kept
    val website = app.address
    val youTubeAccount = app.youTubeAccount

    private val messageQueue = Channel<String>(Channel.BUFFERED)
    val messages = messageQueue.receiveAsFlow()

    var tab by mutableStateOf(Tab.LIBRARY)
    var query by mutableStateOf("")
        private set
    var source by mutableStateOf(YouTubeMusic.Source.MUSIC)
        private set
    var suggestions by mutableStateOf(emptyList<String>())
        private set
    var results by mutableStateOf<Loadable<List<Track>>>(Loadable.Empty)
        private set
    var forYou by mutableStateOf<Loadable<List<Recommendations>>>(Loadable.Empty)
        private set
    var refreshing by mutableStateOf(false)
        private set

    /** Why the library couldn't be loaded the first time. */
    var libraryProblem by mutableStateOf<String?>(null)
        private set
    /** A song that YouTube refused to the app, which plays in YouTube's own player instead. */
    var onYouTube by mutableStateOf<Track?>(null)
        private set
    var signingIn by mutableStateOf(false)
        private set
    var signInProblem by mutableStateOf<String?>(null)

    private val adding = MutableStateFlow(emptySet<String>())
    private var searching: Job? = null
    private var suggesting: Job? = null
    private var refreshedAt = 0L

    init {
        player.onProblem = { track, reason, skipped ->
            say("Couldn't play ${track.title}: $reason" + if (skipped) " Playing the next song." else "")
        }
        player.onRefused = { onYouTube = it }
        viewModelScope.launch {
            user.distinctUntilChangedBy { it?.id }.collect {
                forYou = Loadable.Empty
                libraryProblem = null
                refreshedAt = 0
                if (it != null) refresh()
            }
        }
    }

    fun placeOf(key: String) = combine(library, kept, app.keeper.current, app.keeper.failed, adding) { content, kept, current, failed, adding ->
        when {
            key in adding || key == current -> SongPlace.COMING
            content?.find(key) == null -> SongPlace.NOWHERE
            key in kept -> SongPlace.PHONE
            key in failed -> SongPlace.FAILED
            else -> SongPlace.ACCOUNT
        }
    }.distinctUntilChanged()

    fun signIn(name: String, password: String) = enter { app.server.signIn(name.trim(), password) }

    fun signUp(name: String, email: String, password: String) = enter { app.server.signUp(name.trim(), email.trim(), password) }

    private fun enter(how: suspend () -> Unit) {
        if (signingIn) return
        signingIn = true
        signInProblem = null
        viewModelScope.launch {
            try {
                how()
            } catch (e: IOException) {
                signInProblem = reasonOf(e)
            } catch (e: JSONException) {
                signInProblem = "The server sent something eSound doesn't understand."
            } finally {
                signingIn = false
            }
        }
    }

    fun signOut() {
        player.clear()
        app.account.signOut()
        tab = Tab.LIBRARY
    }

    fun refreshIfOld() {
        if (user.value != null && System.currentTimeMillis() - refreshedAt > REFRESH_AFTER_MS) refresh()
    }

    /** Gets what was changed on the website or on another phone. */
    fun refresh() {
        if (refreshing) return
        refreshing = true
        viewModelScope.launch {
            try {
                app.library.open()
                app.library.refresh()
                libraryProblem = null
                refreshedAt = System.currentTimeMillis()
            } catch (e: IOException) {
                libraryProblem = reasonOf(e)
                Log.i(TAG, "Could not refresh the library", e)
            } catch (e: JSONException) {
                libraryProblem = "The server sent something eSound doesn't understand."
                Log.w(TAG, "Could not read the library", e)
            } finally {
                refreshing = false
            }
        }
    }

    fun type(text: String) {
        query = text
        suggesting?.cancel()
        suggestions = emptyList()
        if (text.isBlank()) {
            searching?.cancel()
            results = Loadable.Empty
            return
        }
        if (YouTubeMusic.videoId(text) != null) return
        suggesting = viewModelScope.launch {
            delay(250)
            // Only a convenience, so stay quiet when it fails.
            suggestions = try {
                withContext(Dispatchers.IO) { app.youTube.suggestions(text) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                emptyList()
            }
        }
    }

    fun search(text: String = query, from: YouTubeMusic.Source = source) {
        query = text
        source = from
        suggesting?.cancel()
        suggestions = emptyList()
        if (text.isBlank()) return
        searching?.cancel()
        searching = viewModelScope.launch {
            results = Loadable.Loading
            results = load {
                val id = YouTubeMusic.videoId(text)
                if (id == null) app.youTube.search(text.trim(), from) else listOfNotNull(app.youTube.song(id))
            }
        }
    }

    /** A link shared from the YouTube app. */
    fun openShared(text: String) {
        val id = YouTubeMusic.videoId(text)
        tab = Tab.DISCOVER
        search(if (id == null) text else "https://youtu.be/$id")
    }

    fun loadForYou(force: Boolean = false) {
        if (forYou is Loadable.Loading || (!force && forYou is Loadable.Loaded)) return
        val owner = user.value ?: return
        forYou = Loadable.Loading
        viewModelScope.launch {
            val file = File(app.filesDir, "library/${owner.id}-for-you.json")
            val known = if (force) null else withContext(Dispatchers.IO) { readForYou(file) }
            if (known != null) {
                forYou = Loadable.Loaded(known)
                return@launch
            }
            val content = library.filterNotNull().first()
            forYou = load {
                recommender.build(content.songs.ifEmpty { content.recent }, content.songs).also { if (it.isNotEmpty()) file.writeText(it.toFile()) }
            }
        }
    }

    private fun readForYou(file: File): List<Recommendations>? = try {
        if (System.currentTimeMillis() - file.lastModified() > FOR_YOU_FOR_MS) null
        else JSONArray(file.readText()).objects().map {
            Recommendations(Track.from(it.getJSONObject("because")), it.getJSONArray("songs").objects().map(Track::from))
        }
    } catch (e: IOException) {
        null
    } catch (e: JSONException) {
        null
    }

    private fun List<Recommendations>.toFile() =
        JSONArray(map { JSONObject().put("because", it.basedOn.toJson()).put("songs", it.songs.toJson()) }).toString()

    fun signedInToYouTube() = say("Signed in to YouTube. Songs YouTube asks about are now found with your account.")

    fun closeYouTube() {
        onYouTube = null
    }

    /** Leaves YouTube's player for the next song in the queue. */
    fun nextAfterYouTube() {
        onYouTube = null
        player.next()
    }

    fun play(songs: List<Track>, index: Int) = player.play(songs, index)

    fun playRecommended(songs: List<Track>, index: Int) = player.play(songs, index, radio = true)

    fun playFromYouTube(track: Track) {
        player.play(listOf(library.value?.find(track.key) ?: track), 0, radio = true)
        app.scope.launch {
            try {
                app.library.addRecent(track)
            } catch (e: IOException) {
                Log.i(TAG, "Could not note that ${track.key} was played", e)
            }
        }
    }

    fun removeRecent(track: Track) = change { app.library.removeRecent(track) }

    /** Saves a song in the account and on this phone. */
    fun save(track: Track) {
        app.keeper.keepNow(library.value?.find(track.key) ?: track)
        if (library.value?.find(track.key) == null) change(track) { app.library.save(track) }
    }

    fun remove(track: Track) = change {
        val saved = library.value?.find(track.key) ?: return@change
        app.library.remove(saved)
        app.keeper.forget(saved.key)
        say("Removed ${saved.title}")
    }

    fun createPlaylist(name: String, first: Track? = null) = change(first) {
        val playlist = app.library.createPlaylist(name.trim())
        if (first != null) add(first, playlist)
    }

    fun deletePlaylist(playlist: Playlist) = change { app.library.delete(playlist) }

    fun addToPlaylist(playlist: Playlist, track: Track) = change(track) { add(track, playlist) }

    fun removeFromPlaylist(playlist: Playlist, track: Track) = change { app.library.remove(track, playlist) }

    private suspend fun add(track: Track, playlist: Playlist) {
        app.library.add(app.library.save(track), playlist)
        say("Added to ${playlist.name}")
    }

    /** Changes the account. It goes on when the screen closes. */
    private fun change(track: Track? = null, block: suspend () -> Unit) {
        app.scope.launch {
            if (track != null) adding.value += track.key
            try {
                block()
            } catch (e: IOException) {
                say(reasonOf(e))
            } catch (e: JSONException) {
                say("The server sent something eSound doesn't understand.")
            } finally {
                if (track != null) adding.value -= track.key
            }
        }
    }

    private fun reasonOf(e: IOException) = if (e is ServerRefusal) e.message!! else "Couldn't reach the eSound server. Songs on this phone still play."

    private fun say(message: String) {
        messageQueue.trySend(message)
    }

    private suspend fun <T> load(block: () -> T): Loadable<T> = try {
        Loadable.Loaded(withContext(Dispatchers.IO) { block() })
    } catch (e: CancellationException) {
        throw e
    } catch (e: IOException) {
        Loadable.Failed("Couldn't reach YouTube. Check your connection.")
    } catch (e: Exception) {
        Log.w(TAG, "YouTube's answer has changed", e)
        Loadable.Failed("YouTube sent something eSound doesn't understand.")
    }

    private companion object {
        const val TAG = "AppViewModel"
        const val REFRESH_AFTER_MS = 60_000L
        const val FOR_YOU_FOR_MS = 6 * 3_600_000L
    }
}
