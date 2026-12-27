package xyz.imbex.esound

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Test
import org.junit.runner.RunWith

/** Runs after [PhoneTest], once test/on-emulator.sh has stopped the website. */
@RunWith(AndroidJUnit4::class)
class OfflineTest {
    @Test
    fun playsKeptSongsWithoutTheWebsite() {
        val phone = Phone()
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.waitForPage("the library without the website", 40, "state.songs.length === 3")
            phone.page("playFrom('library', state.songs, state.songs.findIndex(s => s.title === 'Uploaded'))")
            phone.waitForSong("Uploaded")
            phone.picture("offline")
            phone.page("seekTo(57)")
            phone.waitForPage("the next song without the website", 30, "state.isPlaying && state.currentSong.title !== 'Uploaded' && state.audio.currentTime > 1.5")
        }
    }
}
