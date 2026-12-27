package xyz.imbex.esound

import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

const val TAG = "PhoneTest"

/** What the tests do with the phone and with the page in the app. */
class Phone {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    val app = instrumentation.targetContext.applicationContext as TestApp
    val device: UiDevice = UiDevice.getInstance(instrumentation)
    private val pictures = File(app.getExternalFilesDir(null), "screenshots").apply { mkdirs() }

    fun shell(command: String): String = device.executeShellCommand(command)

    /** Runs a script in the page. Texts come back in quotes. */
    fun page(script: String): String {
        var result = ""
        val done = CountDownLatch(1)
        instrumentation.runOnMainSync {
            val view = app.site.view
            if (view == null) done.countDown()
            else view.evaluateJavascript(script) { result = it; done.countDown() }
        }
        done.await(10, TimeUnit.SECONDS)
        return result
    }

    fun signIn(name: String) {
        waitForPage("the website", 60, "document.readyState === 'complete' && document.getElementById('login-btn')")
        page(
            """document.getElementById('login-username').value = '$name';
            document.getElementById('login-password').value = 'secret123';
            document.getElementById('login-btn').click()""",
        )
    }

    fun waitForPage(what: String, seconds: Int = 20, condition: String) =
        waitFor(what, seconds) { page("(() => { try { return Boolean($condition) } catch { return false } })()") == "true" }

    /** Waits until [title] sounds, which both the page and the phone have to say. */
    fun waitForSong(title: String, what: String = title, seconds: Int = 30) {
        waitForPage(what, seconds, "state.isPlaying && state.currentSong.title === '$title' && state.audio.currentTime > 1.5")
        waitFor("$title on the lock screen", 10) { session().let { "PLAYING" in it && title in it } }
    }

    /** What the phone shows on its lock screen. */
    private fun session(): String = shell("dumpsys media_session").lines()
        .dropWhile { "package=${app.packageName}" !in it }.take(20)
        .filter { "state=PlaybackState" in it || "metadata" in it }.joinToString("\n")

    fun picture(name: String) {
        // Lets animations and covers finish
        Thread.sleep(1_500)
        device.takeScreenshot(File(pictures, "$name.png"))
    }

    fun waitFor(what: String, seconds: Int, done: () -> Boolean) {
        val started = System.currentTimeMillis()
        while (!done()) {
            if (System.currentTimeMillis() - started > seconds * 1000) {
                Log.w(TAG, "Still waiting for $what. Page: ${page(PAGE_STATE)}. Phone: ${session()}")
                picture("failed")
                throw AssertionError("Waited $seconds s for $what")
            }
            Thread.sleep(200)
        }
        Log.i(TAG, "$what after ${System.currentTimeMillis() - started} ms")
    }

    private companion object {
        const val PAGE_STATE = "JSON.stringify([location.href, document.hidden, state.songs.slice(0, 5).map(s => s.title), state.currentSong, " +
            "state.isPlaying, state.audio.paused, state.audio.currentTime, state.audio.duration, [...keptSongs].slice(0, 5), document.getElementById('toast-container').textContent])"
    }
}
