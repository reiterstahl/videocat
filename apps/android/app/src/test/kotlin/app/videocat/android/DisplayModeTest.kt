package app.videocat.android

import org.junit.Assert.assertEquals
import org.junit.Test

class DisplayModeTest {
    @Test
    fun keepsTheLevelWithinWhatTheScreenCanShow() {
        assertEquals(0.05f, DisplayMode.clamp(0f))
        assertEquals(0.05f, DisplayMode.clamp(-1f))
        assertEquals(1f, DisplayMode.clamp(3f))
        assertEquals(0.6f, DisplayMode.clamp(0.6f))
        assertEquals(DisplayMode.DEFAULT_LEVEL, DisplayMode.clamp(Float.NaN))
    }

    @Test
    fun tellsThePageItsState() {
        val json = org.json.JSONObject(DisplayMode.json(DisplayMode.State(true, 0.5f)))
        assertEquals(true, json.getBoolean("enabled"))
        assertEquals(0.5, json.getDouble("level"), 0.0001)
    }
}
