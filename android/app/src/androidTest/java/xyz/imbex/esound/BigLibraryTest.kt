package xyz.imbex.esound

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import org.junit.Assert.assertEquals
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
            phone.waitFor("the large library", 60) { phone.titles.size == 460 }
            phone.waitFor("the first kept songs", 40) { phone.app.songs.kept.value.isNotEmpty() }
            assertEquals("The server has these songs", emptySet<String>(), phone.app.lookedUp)
            phone.waitForText("Song 0")
            repeat(5) { phone.device.findObject(By.scrollable(true)).fling(Direction.DOWN) }
            phone.picture("large-library")

            phone.inApp { player.play(library.content.value!!.songs, 200) }
            phone.waitForSong("Song 200", seconds = 20)
        }
    }
}
