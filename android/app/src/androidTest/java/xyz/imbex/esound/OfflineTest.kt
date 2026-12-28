package xyz.imbex.esound

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Test
import org.junit.runner.RunWith

/** Runs after [PhoneTest], once test/on-emulator.sh has stopped the server. */
@RunWith(AndroidJUnit4::class)
class OfflineTest {
    @Test
    fun playsKeptSongsWithoutTheServer() {
        val phone = Phone()
        ActivityScenario.launch(MainActivity::class.java).use {
            phone.tap("Uploaded")
            phone.waitForSong("Uploaded")
            phone.picture("offline")
            phone.inApp { player.next() }
            phone.waitFor("the next song without the server", 30) {
                phone.inApp { player.now.value.let { it.playing && !it.loading && it.track?.title != "Uploaded" } && player.positionMs > 1_500 }
            }
        }
    }
}
