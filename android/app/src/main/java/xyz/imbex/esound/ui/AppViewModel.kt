package xyz.imbex.esound.ui

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import xyz.imbex.esound.ESoundApp
import xyz.imbex.esound.data.Playlist
import xyz.imbex.esound.data.Song
import xyz.imbex.esound.playback.PlayerConnection
import xyz.imbex.esound.youtube.Recommendations
import xyz.imbex.esound.youtube.Recommender
import xyz.imbex.esound.youtube.YouTubeMusic

enum class Tab(val label: String) { LIBRARY("Library"), FOR_YOU("For You"), DISCOVER("Discover"), PLAYLISTS("Playlists") }

/** A list that is loaded from YouTube. */
sealed interface Loadable<out T> {
    data object Empty : Loadable<Nothing>
    data object Loading : Loadable<Nothing>
    data class Loaded<T>(val value: T) : Loadable<T>
    data class Failed(val message: String) : Loadable<Nothing>
}

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as ESoundApp
    private val recommender = Recommender(app.youTube::upNext)

    val library = app.library.content
    val player = PlayerConnection(application, app.library)

    private val messageQueue = Channel<String>(Channel.BUFFERED)
    val messages = messageQueue.receiveAsFlow()

    var tab by mutableStateOf(Tab.LIBRARY)
    var query by mutableStateOf("")
        private set
    var source by mutableStateOf(YouTubeMusic.Source.MUSIC)
        private set
    var suggestions by mutableStateOf(emptyList<String>())
        private set
    var results by mutableStateOf<Loadable<List<Song>>>(Loadable.Empty)
        private set
    var forYou by mutableStateOf<Loadable<List<Recommendations>>>(Loadable.Empty)
        private set

    private var searching: Job? = null
    private var suggesting: Job? = null

    init {
        player.connect()
        viewModelScope.launch {
            snapshotFlow { player.state.failed }.collect {
                if (it) say("Couldn't play ${player.state.song?.title ?: "this song"}. YouTube refused it or the connection dropped. Press play to try again.")
            }
        }
    }

    override fun onCleared() = player.disconnect()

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
        viewModelScope.launch {
            forYou = Loadable.Loading
            val content = library.filterNotNull().first()
            val saved = content.songs.map { it.song }
            forYou = load { recommender.build(saved.ifEmpty { content.recent }, saved) }
        }
    }

    fun playFromYouTube(song: Song) {
        player.play(listOf(song), 0, radio = true)
        viewModelScope.launch { app.library.addRecent(song) }
    }

    fun playRecommended(songs: List<Song>, index: Int) = player.play(songs, index, radio = true)

    fun removeRecent(song: Song) = launch { app.library.removeRecent(song.id) }

    fun save(song: Song) = launch { app.saver.save(song) }

    fun remove(song: Song) = launch {
        app.library.remove(song.id)
        say("Removed ${song.title}")
    }

    fun createPlaylist(name: String, firstSong: Song? = null) = launch {
        val id = app.library.createPlaylist(name.trim())
        if (firstSong != null) add(id, name.trim(), firstSong)
    }

    fun deletePlaylist(playlist: Playlist) = launch { app.library.deletePlaylist(playlist.id) }

    fun addToPlaylist(playlist: Playlist, song: Song) = launch { add(playlist.id, playlist.name, song) }

    fun removeFromPlaylist(playlist: Playlist, song: Song) = launch { app.library.removeFromPlaylist(playlist.id, song.id) }

    // Playlists play offline too, so their songs are saved.
    private suspend fun add(playlistId: Long, name: String, song: Song) {
        app.saver.save(song)
        app.library.addToPlaylist(playlistId, song.id)
        say("Added to $name")
    }

    // Changes to the library go on when the screen closes.
    private fun launch(block: suspend () -> Unit) {
        app.scope.launch { block() }
    }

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
        Loadable.Failed("YouTube sent something eSound doesn't understand.")
    }
}
