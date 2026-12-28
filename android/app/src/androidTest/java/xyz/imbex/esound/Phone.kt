package xyz.imbex.esound

import android.graphics.Bitmap
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.io.File
import xyz.imbex.esound.data.Track

const val TAG = "PhoneTest"

/** What the tests do with the phone. */
class Phone {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    val app = instrumentation.targetContext.applicationContext as TestApp
    val device: UiDevice = UiDevice.getInstance(instrumentation)
    val titles get() = app.library.content.value?.songs.orEmpty().map(Track::title)
    private val pictures = File(app.getExternalFilesDir(null), "screenshots").apply { mkdirs() }

    fun shell(command: String): String = device.executeShellCommand(command)

    /** Runs [block] where the app's own code runs, and returns what it gives. */
    fun <T> inApp(block: ESoundApp.() -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching { app.block() } }
        return result!!.getOrThrow()
    }

    fun signIn(name: String) {
        type("Username or email", name)
        type("Password", "secret123")
        device.pressEnter()
    }

    fun type(label: String, text: String) {
        val field = device.wait(Until.findObject(By.text(label)), 30_000) ?: fail("the field $label")
        field.click()
        device.waitForIdle()
        shell("input text $text")
    }

    fun tap(text: String) = (device.wait(Until.findObject(By.text(text)), 15_000) ?: fail(text)).click()

    fun tapButton(description: String) = (device.wait(Until.findObject(By.desc(description)), 15_000) ?: fail(description)).click()

    fun waitForText(text: String, seconds: Int = 15) = waitFor("the text $text", seconds) { device.hasObject(By.text(text)) }

    /** Waits until [title] sounds, which both the app and the phone have to say. */
    fun waitForSong(title: String, what: String = title, seconds: Int = 30) {
        waitFor(what, seconds) { inApp { player.now.value.let { it.playing && !it.loading && it.track?.title == title } && player.positionMs > 1_500 } }
        waitFor("$title on the lock screen", 10) { session().let { "PLAYING" in it && title in it } }
    }

    fun seekTo(seconds: Int) = inApp { player.seekTo(seconds * 1_000L) }

    /** What the phone shows on its lock screen. */
    private fun session(): String = shell("dumpsys media_session").lines()
        .dropWhile { "package=${app.packageName}" !in it }.take(20)
        .filter { "state=PlaybackState" in it || "metadata" in it }.joinToString("\n")

    fun picture(name: String) {
        // Lets animations and covers finish
        Thread.sleep(1_500)
        val screen = instrumentation.uiAutomation.takeScreenshot() ?: return
        val small = Bitmap.createScaledBitmap(screen.copy(Bitmap.Config.ARGB_8888, false), 400, 400 * screen.height / screen.width, true)
        File(pictures, "$name.jpg").outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 60, it) }
    }

    fun waitFor(what: String, seconds: Int, done: () -> Boolean) {
        val started = System.currentTimeMillis()
        while (!done()) {
            if (System.currentTimeMillis() - started > seconds * 1000) fail("$what for $seconds s")
            Thread.sleep(200)
        }
        Log.i(TAG, "$what after ${System.currentTimeMillis() - started} ms")
    }

    private fun fail(what: String): Nothing {
        Log.w(TAG, "Still waiting for $what. App: ${inApp { player.now.value }}, ${titles.take(5)}, kept ${app.songs.kept.value.take(5)}. Phone: ${session()}")
        picture("failed")
        throw AssertionError("Waited for $what")
    }
}
