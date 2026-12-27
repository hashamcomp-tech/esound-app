package xyz.imbex.esound

import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import xyz.imbex.esound.data.SaveState
import xyz.imbex.esound.ui.AppViewModel
import xyz.imbex.esound.ui.Loadable
import xyz.imbex.esound.ui.Tab
import androidx.lifecycle.ViewModelProvider

/**
 * Uses the app like a person would. Search and recommendations are the real
 * ones, so this needs the internet. The audio is a recording from [TestApp],
 * because YouTube refuses audio to computers in data centers.
 */
@RunWith(AndroidJUnit4::class)
class PhoneTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as TestApp
    private val device = UiDevice.getInstance(instrumentation)
    private val pictures = File(app.getExternalFilesDir(null), "screenshots").apply { mkdirs() }

    @Test
    fun findsPlaysAndSavesSongsOnThePhoneItself() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            lateinit var model: AppViewModel
            scenario.onActivity { model = ViewModelProvider(it)[AppViewModel::class.java] }
            fun <T> onMain(block: () -> T): T {
                var result: T? = null
                instrumentation.runOnMainSync { result = block() }
                @Suppress("UNCHECKED_CAST")
                return result as T
            }
            fun playing() = onMain { model.player.state.song?.id.takeIf { model.player.state.isPlaying } }

            picture("library-empty")
            onMain { model.tab = Tab.DISCOVER; model.search("daft punk one more time") }
            waitFor("search results", 30) { onMain { model.results is Loadable.Loaded } }
            @Suppress("UNCHECKED_CAST")
            val found = (onMain { model.results } as Loadable.Loaded<List<xyz.imbex.esound.data.Song>>).value
            assertTrue(found.isNotEmpty())
            picture("discover")

            // Plays
            val first = found.first()
            var started = System.currentTimeMillis()
            app.failingLookups.set(2)
            device.wait(Until.findObject(By.text(first.title)), 15_000).click()
            waitFor("the first song", 180) { playing() == first.id && onMain { model.player.positionMs } > 2_000 }
            Log.i(TAG, "First song played after ${System.currentTimeMillis() - started} ms")
            picture("playing")

            // Goes on to another song while the screen is off
            device.sleep()
            started = System.currentTimeMillis()
            onMain { model.player.seekTo(55_000) }
            waitFor("the next song with the screen off", 180) { playing().let { it != null && it != first.id } }
            Log.i(TAG, "Next song played ${System.currentTimeMillis() - started} ms after 5 s before the end")
            device.wakeUp()
            device.executeShellCommand("wm dismiss-keyguard")
            onMain { model.tab = Tab.FOR_YOU }
            waitFor("recommendations", 60) { onMain { model.forYou is Loadable.Loaded } }
            picture("for-you")
            val open = device.wait(Until.findObject(By.desc("Next song")), 5_000)
            assertNotNull(open)
            device.click(device.displayWidth / 3, open.visibleCenter.y)
            device.wait(Until.findObject(By.desc("Close player")), 5_000)
            picture("player")
            device.pressBack()

            // Goes on to the next song when one can't be played
            val broken = found[2]
            app.broken = broken.id
            onMain { model.player.play(listOf(broken, first), 0) }
            waitFor("the song after a broken one", 30) { playing() == first.id }

            // Saves, and plays the saved song without internet
            val second = found[1]
            started = System.currentTimeMillis()
            onMain { model.save(second) }
            waitFor("the saved song", 180) { app.library.content.value?.find(second.id)?.state == SaveState.SAVED }
            Log.i(TAG, "Saved in ${System.currentTimeMillis() - started} ms, ${app.library.audioFile(second.id).length()} bytes")
            onMain { model.createPlaylist("Road trip", second); model.tab = Tab.LIBRARY }
            waitFor("the playlist", 10) { app.library.content.value?.playlists?.singleOrNull()?.songs?.size == 1 }
            picture("library")
            device.executeShellCommand("svc wifi disable")
            device.executeShellCommand("svc data disable")
            try {
                onMain { model.player.play(listOf(second), 0) }
                waitFor("the saved song offline", 20) { playing() == second.id && onMain { model.player.positionMs } > 2_000 }
                onMain { model.player.seekTo(30_000) }
                waitFor("a jump in the saved song", 20) { playing() == second.id && onMain { model.player.positionMs } > 31_000 }
            } finally {
                device.executeShellCommand("svc wifi enable")
                device.executeShellCommand("svc data enable")
            }

            // Tries a save that failed again
            onMain { model.save(broken) }
            waitFor("the failed save", 30) { app.library.content.value?.find(broken.id)?.state == SaveState.FAILED }
            app.broken = null
            onMain { model.save(broken) }
            waitFor("the second try", 60) { app.library.content.value?.find(broken.id)?.state == SaveState.SAVED }

            runBlocking { app.library.remove(second.id) }
            assertEquals(false, app.library.audioFile(second.id).exists())
            assertEquals(0, app.library.content.value!!.playlists.single().songs.size)
        }
    }

    private fun picture(name: String) {
        // Lets animations and covers finish
        Thread.sleep(2_000)
        device.takeScreenshot(File(pictures, "$name.png"))
    }

    private fun waitFor(what: String, seconds: Int, done: () -> Boolean) {
        val end = System.currentTimeMillis() + seconds * 1000
        while (!done()) {
            if (System.currentTimeMillis() > end) {
                Log.w(TAG, "Still waiting for $what")
                device.executeShellCommand("dumpsys media_session").lines().filter { "state=" in it || "metadata" in it }.forEach { Log.w(TAG, it) }
                picture("failed")
                throw AssertionError("Waited $seconds s for $what")
            }
            Thread.sleep(200)
        }
    }

    private companion object {
        const val TAG = "PhoneTest"
    }
}
