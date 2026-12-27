package xyz.imbex.esound

import android.content.ContentValues
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Uses the app like a person would, with the website of this repository. The
 * account "listener" already has the song "Uploaded" on that server.
 */
@RunWith(AndroidJUnit4::class)
class PhoneTest {
    private val phone = Phone()
    private val app = phone.app
    private val device = phone.device

    @Test
    fun usesTheAccountAndPlaysOnThePhone() {
        fillOldLibrary()
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.signIn("listener")

            // The songs of version 1 join those of the account, and all get kept on the phone
            phone.waitForPage("the whole library", 60, "state.songs.map(s => s.title).join() === 'Old two,Old one,Uploaded'")
            phone.waitForPage("the old playlist", 20, "state.playlists.some(p => p.name === 'Road trip' && p.song_count === 1)")
            phone.waitForPage("the kept songs", 60, "keptSongs.size === 3")
            assertFalse("The file of the old app was not used", ONE in app.lookedUp)
            assertTrue(TWO in app.lookedUp)
            assertFalse(app.getDatabasePath("library.db").exists())
            phone.picture("library")

            device.wait(Until.findObject(By.text("Old two")), 15_000).click()
            phone.waitForSong("Old two")
            phone.picture("playing")

            // Goes on with the screen off, more than once
            device.sleep()
            phone.page("seekTo(57)")
            phone.waitForSong("Old one", "the next song with the screen off")
            phone.page("seekTo(57)")
            phone.waitForSong("Uploaded", "one more song with the screen off")

            // Buttons of the lock screen and of headphones
            phone.page("seekTo(0)") // Later in a song this button starts it over
            phone.shell("cmd media_session dispatch previous")
            phone.waitForSong("Old one", "the previous song from the lock screen")
            phone.shell("cmd media_session dispatch pause")
            phone.waitForPage("a pause from the lock screen", 10, "!state.isPlaying")
            phone.shell("cmd media_session dispatch play")
            phone.waitForSong("Old one", "the song after the pause")
            phone.shell("cmd media_session dispatch next")
            phone.waitForSong("Uploaded", "the next song from the lock screen")
            device.wakeUp()
            phone.shell("wm dismiss-keyguard")
            phone.page("openFullscreenPlayer()")
            phone.picture("player")
            device.pressBack()
            phone.waitForPage("Back to close the player", 5, "DOM.fsPlayer.overlay.classList.contains('hidden')")

            // YouTube songs that aren't saved, one of which can't be played
            app.broken = "ccccccccccc"
            phone.page(
                """playFrom('foryou', [['bbbbbbbbbbb', 'Found one'], ['ccccccccccc', 'Broken'], ['ddddddddddd', 'Found two'], ['eeeeeeeeeee', 'Found three']]
                .map(([id, title]) => toPreviewSong({ id, title, durationSeconds: 60 })), 0)""",
            )
            phone.waitForSong("Found one")
            phone.page("seekTo(57)")
            phone.waitForSong("Found two", "the song after a broken one", 60)

            // The player doesn't need the page
            phone.page("location.reload()")
            phone.waitForPage("the reloaded page to show the song", 20, "state.isPlaying && state.currentSong.title === 'Found two' && !DOM.player.bar.classList.contains('hidden-player')")
            for (view in listOf("foryou", "search", "download", "settings")) {
                phone.page("switchView('$view')")
                phone.picture(view)
            }
        }

        // The screen is gone, and the music goes on
        phone.page("seekTo(57)")
        phone.waitForSong("Found three", "the next song without a screen")
        phone.page("seekTo(57)")
        phone.waitForSong("Similar one", "a recommended song after the last one")
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.waitForPage("the same page again", 10, "state.isPlaying && state.currentSong.title === 'Similar one'")
            phone.page("deleteSong(state.songs.find(s => s.title === 'Old two').id)")
            phone.waitForPage("the deleted song to go", 10, "state.songs.length === 2")
            phone.waitFor("its file to go", 5) { !app.songs.audioFile(TWO).exists() }
        }

        // A link shared from the YouTube app
        val share = Intent(app, MainActivity::class.java).setAction(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "Listen: https://youtu.be/fffffffffff?si=1")
        ActivityScenario.launch<MainActivity>(share).use {
            phone.waitForPage("the shared song", 20, "state.songs.some(s => s.youtube_id === 'fffffffffff')")
            phone.waitFor("its file", 30) { app.songs.audioFile("fffffffffff").exists() }
            assertEquals(app.recording.size.toLong(), app.songs.audioFile("fffffffffff").length())
        }
    }

    /** What version 1 of the app left on the phone: two songs, one of them with its audio. */
    private fun fillOldLibrary() {
        val file = app.getDatabasePath("library.db").apply { parentFile!!.mkdirs() }
        SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            val song = "id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, duration INTEGER NOT NULL, thumbnail TEXT"
            db.execSQL("CREATE TABLE songs ($song, state TEXT NOT NULL, added_at INTEGER NOT NULL)")
            db.execSQL("CREATE TABLE recent ($song, played_at INTEGER NOT NULL)")
            db.execSQL("CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)")
            db.execSQL("CREATE TABLE playlist_songs (playlist_id INTEGER NOT NULL, song_id TEXT NOT NULL, UNIQUE (playlist_id, song_id))")
            for ((index, id) in listOf(ONE, TWO).withIndex()) {
                val values = ContentValues().apply {
                    put("id", id)
                    put("title", if (id == ONE) "Old one" else "Old two")
                    put("artist", "Someone")
                    put("duration", 60)
                }
                db.insertOrThrow("recent", null, ContentValues(values).apply { put("played_at", index) })
                db.insertOrThrow("songs", null, values.apply { put("state", "SAVED"); put("added_at", index) })
            }
            db.execSQL("INSERT INTO playlists (name) VALUES ('Road trip')")
            db.execSQL("INSERT INTO playlist_songs VALUES (1, '$TWO')")
        }
        File(app.filesDir, "songs").apply { mkdirs() }.resolve("$ONE.audio").writeBytes(app.recording)
    }

    private companion object {
        const val ONE = "aaaaaaaaaaa"
        const val TWO = "zzzzzzzzzzz"
    }
}
