package xyz.imbex.esound

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The account "collector" has hundreds of songs, which the phone starts to keep as soon as it signs in. */
@RunWith(AndroidJUnit4::class)
class BigLibraryTest {
    @Test
    fun playsWhileALargeLibraryIsBeingKept() {
        val phone = Phone()
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.signIn("collector")
            phone.waitForPage("the large library", 60, "state.songs.length === 460")
            phone.waitForPage("the first kept songs", 30, "keptSongs.size > 0 || document.querySelector('.offline-sync-indicator svg')")
            // The server's copy plays when YouTube doesn't give a song. The app
            // gets the next song ready early, so this has to be known by then.
            phone.app.broken = "v0000000201"
            phone.page("[...document.querySelectorAll('#song-list .song-item')].find(row => row.querySelector('.title').textContent === 'Song 200').click()")
            phone.waitForSong("Song 200", seconds = 20)
            phone.picture("large-library")
            assertTrue("It wasn't streamed from YouTube", "v0000000200" in phone.app.lookedUp)

            phone.page("playFrom('library', state.songs, state.songs.findIndex(s => s.title === 'Song 201'))")
            phone.waitForSong("Song 201", "the server's copy", 20)
        }
    }
}
