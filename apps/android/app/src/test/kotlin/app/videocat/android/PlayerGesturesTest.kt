package app.videocat.android

import app.videocat.android.PlayerGestures.Axis
import app.videocat.android.PlayerGestures.Side
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerGesturesTest {
    @Test
    fun aSwipePicksItsDirectionOncePastTheSlop() {
        assertNull(PlayerGestures.axis(10f, 4f, slop = 24f))
        assertEquals(Axis.SIDEWAYS, PlayerGestures.axis(40f, 10f, slop = 24f))
        assertEquals(Axis.VERTICAL, PlayerGestures.axis(-6f, -30f, slop = 24f))
        // Diagonal: not yet.
        assertNull(PlayerGestures.axis(30f, 28f, slop = 24f))
    }

    @Test
    fun theLeftHalfIsBrightnessAndTheRightHalfVolume() {
        assertEquals(Side.LEFT, PlayerGestures.side(100f, 1000))
        assertEquals(Side.RIGHT, PlayerGestures.side(500f, 1000))
    }

    @Test
    fun theTopAndBottomStripsStayWithTheSystem() {
        assertTrue(PlayerGestures.inSystemEdge(10f, 1000, topPx = 64f, bottomPx = 48f))
        assertTrue(PlayerGestures.inSystemEdge(960f, 1000, topPx = 64f, bottomPx = 48f))
        assertFalse(PlayerGestures.inSystemEdge(500f, 1000, topPx = 64f, bottomPx = 48f))
    }

    @Test
    fun upRaisesAndDownLowersALevelWithinItsRange() {
        // Up 35 % of the height: half of the range.
        assertEquals(0.9f, PlayerGestures.level(0.4f, -350f, 1000), 0.001f)
        assertEquals(0.1f, PlayerGestures.level(0.45f, 245f, 1000), 0.001f)
        assertEquals(1f, PlayerGestures.level(0.8f, -900f, 1000), 0.001f)
        // Brightness keeps a floor: at 0 some phones turn the backlight off.
        assertEquals(0.05f, PlayerGestures.level(0.2f, 900f, 1000, min = 0.05f), 0.001f)
    }

    @Test
    fun aLevelBecomesAVolumeStepAndAPercent() {
        assertEquals(8, PlayerGestures.volumeStep(0.5f, 15))
        assertEquals(15, PlayerGestures.volumeStep(1f, 15))
        assertEquals(0, PlayerGestures.volumeStep(0f, 15))
        assertEquals(67, PlayerGestures.percent(0.666f))
    }
}
