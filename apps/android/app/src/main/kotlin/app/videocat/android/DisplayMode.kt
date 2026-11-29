package app.videocat.android

import android.content.Context
import android.view.Window
import android.view.WindowManager
import androidx.core.content.edit
import org.json.JSONObject

/**
 * "Modo visualización": the screen at a brightness of the person's choosing while VideoCAT is in
 * front (high, say, to watch videos), whatever the phone's own brightness is. Only this app's
 * window changes; leaving the app gives the phone its brightness back. Kept on the phone: on or
 * off, and the level, for next time.
 */
object DisplayMode {
    private const val FILE = "settings"
    private const val KEY_ENABLED = "display_mode_enabled"
    private const val KEY_LEVEL = "display_mode_level"
    const val DEFAULT_LEVEL = 0.8f
    // Not darker than this: at 0 some phones turn the backlight off altogether.
    const val MIN_LEVEL = 0.05f

    data class State(val enabled: Boolean, val level: Float)

    fun state(context: Context): State {
        val prefs = prefs(context)
        return State(prefs.getBoolean(KEY_ENABLED, false), clamp(prefs.getFloat(KEY_LEVEL, DEFAULT_LEVEL)))
    }

    fun set(context: Context, enabled: Boolean, level: Float) {
        prefs(context).edit {
            putBoolean(KEY_ENABLED, enabled)
            putFloat(KEY_LEVEL, clamp(level))
        }
    }

    /** The window's brightness: the chosen level while on, the phone's own otherwise. */
    fun apply(window: Window, state: State) {
        val attributes = window.attributes
        val brightness = if (state.enabled) state.level else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        if (attributes.screenBrightness == brightness) return
        attributes.screenBrightness = brightness
        window.attributes = attributes
    }

    /** What the page reads through the bridge: {"enabled":true,"level":0.8}. */
    fun json(state: State): String = JSONObject().put("enabled", state.enabled).put("level", state.level.toDouble()).toString()

    fun clamp(level: Float): Float = if (level.isNaN()) DEFAULT_LEVEL else level.coerceIn(MIN_LEVEL, 1f)

    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
}
