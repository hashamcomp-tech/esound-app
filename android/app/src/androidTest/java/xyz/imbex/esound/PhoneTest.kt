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
import xyz.imbex.esound.data.Track

/**
 * Uses the app like a person would, with the server of this repository. The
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
            phone.waitForText("Sign in", 30)
            phone.picture("sign-in")
            phone.signIn("listener")

            // The songs of version 1 join those of the account, and all get kept on the phone
            phone.waitFor("the whole library", 60) { phone.titles == listOf("Old two", "Old one", "Uploaded") }
            assertEquals(listOf("Road trip" to 1), app.library.content.value!!.playlists.map { it.name to it.songs.size })
            phone.waitFor("the kept songs", 60) { app.songs.kept.value.size == 3 }
            assertFalse("The file of the old app was not used", ONE in app.lookedUp)
            assertFalse(app.getDatabasePath("library.db").exists())
            phone.picture("library")

            phone.tap("Old two")
            phone.waitForSong("Old two")
            phone.picture("playing")

            // Goes on with the screen off, more than once
            device.sleep()
            phone.seekTo(57)
            phone.waitForSong("Old one", "the next song with the screen off")
            phone.seekTo(57)
            phone.waitForSong("Uploaded", "one more song with the screen off")

            // Buttons of the lock screen and of headphones
            phone.seekTo(0) // Later in a song this button starts it over
            phone.shell("cmd media_session dispatch previous")
            phone.waitForSong("Old one", "the previous song from the lock screen")
            phone.shell("cmd media_session dispatch pause")
            phone.waitFor("a pause from the lock screen", 10) { !app.player.now.value.playing }
            phone.shell("cmd media_session dispatch play")
            phone.waitForSong("Old one", "the song after the pause")
            phone.shell("cmd media_session dispatch next")
            phone.waitForSong("Uploaded", "the next song from the lock screen")
            device.wakeUp()
            phone.shell("wm dismiss-keyguard")
            device.wait(Until.findObject(By.desc("Next song")), 15_000)
            // The bar at the bottom comes after the list
            device.findObjects(By.text("Uploaded")).last().click()
            phone.waitFor("the large player", 10) { device.hasObject(By.desc("Close player")) }
            phone.picture("player")
            device.pressBack()
            phone.waitFor("Back to close the player", 5) { !device.hasObject(By.desc("Close player")) }

            // YouTube songs that aren't saved, one of which can't be played
            app.broken = "ccccccccccc"
            val found = listOf("bbbbbbbbbbb" to "Found one", "ccccccccccc" to "Broken", "ddddddddddd" to "Found two", "eeeeeeeeeee" to "Found three")
            phone.inApp { player.play(found.map { (id, title) -> Track.onYouTube(id, title, "Someone", 60, null) }, 0, radio = true) }
            phone.waitForSong("Found one")
            assertTrue("bbbbbbbbbbb" in app.lookedUp)
            phone.seekTo(57)
            phone.waitForSong("Found two", "the song after a broken one", 60)

            for (tab in listOf("For You", "Discover", "Playlists")) {
                phone.tap(tab)
                phone.picture(tab.lowercase().replace(" ", ""))
            }
            phone.tap("Road trip")
            phone.waitForText("Old two")
            phone.tap("Library")
            phone.tapButton("Settings")
            phone.waitForText("Signed in as listener")
            phone.picture("settings")
            device.pressBack()
        }

        // The screen is gone, and the music goes on
        phone.seekTo(57)
        phone.waitForSong("Found three", "the next song without a screen")
        phone.seekTo(57)
        phone.waitForSong("Similar one", "a recommended song after the last one")
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.waitForText("Similar one")
            phone.tapButton("More for Old two")
            phone.tap("Remove from library")
            phone.waitFor("the deleted song to go", 10) { phone.titles == listOf("Old one", "Uploaded") }
            phone.waitFor("its file to go", 5) { !app.songs.file(TWO).exists() }
        }

        // A link shared from the YouTube app
        val share = Intent(app, MainActivity::class.java).setAction(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "Listen: https://youtu.be/ggggggggggg?si=1")
        ActivityScenario.launch<MainActivity>(share).use {
            phone.tapButton("Save this song")
            phone.waitFor("the shared song", 20) { "Similar one" in phone.titles }
            phone.waitFor("its file", 30) { app.songs.isKept("ggggggggggg") }
            assertTrue(app.recording.contentEquals(app.songs.file("ggggggggggg").readBytes()))
        }

        // A song that YouTube refuses to the app plays in YouTube's own player
        app.refused = "hhhhhhhhhhh"
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.inApp { player.play(listOf(Track.onYouTube("hhhhhhhhhhh", "Refused", "Someone", 60, null)), 0) }
            phone.waitForText("Playing on YouTube")
            assertFalse(app.player.now.value.playing)
            phone.picture("on-youtube")
            device.pressBack()
            phone.waitFor("YouTube's player to close", 5) { !device.hasObject(By.text("Playing on YouTube")) }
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
        val audio = File(app.cacheDir, "old").apply { writeBytes(app.recording) }
        assertTrue(app.songs.keep(ONE, audio))
    }

    private companion object {
        const val ONE = "aaaaaaaaaaa"
        const val TWO = "zzzzzzzzzzz"
    }
}
