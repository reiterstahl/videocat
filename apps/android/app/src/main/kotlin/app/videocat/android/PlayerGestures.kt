package app.videocat.android

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The player's swipes, anywhere on the picture: sideways goes through the video (SwipeSeek), up
 * or down changes the brightness on the left half and the volume on the right half. A swipe
 * picks its direction once it moves past the slop and keeps it until the finger lifts, so the
 * volume never moves the video. The top and bottom strips are left to the system's own swipes
 * (notifications, navigation).
 */
object PlayerGestures {
    enum class Axis { SIDEWAYS, VERTICAL }

    enum class Side { LEFT, RIGHT }

    /** Up or down over this share of the height goes from one end of a level to the other. */
    const val FULL_LEVEL_HEIGHT = 0.7f

    /** The direction of a swipe that moved [dx], [dy]; null while it is too short or diagonal. */
    fun axis(dx: Float, dy: Float, slop: Float): Axis? = when {
        maxOf(abs(dx), abs(dy)) < slop -> null
        abs(dx) > abs(dy) * 1.2f -> Axis.SIDEWAYS
        abs(dy) > abs(dx) * 1.2f -> Axis.VERTICAL
        else -> null
    }

    fun side(x: Float, width: Int): Side = if (x < width / 2f) Side.LEFT else Side.RIGHT

    /** Whether a touch at [y] starts in a strip the system's swipes come from. */
    fun inSystemEdge(y: Float, height: Int, topPx: Float, bottomPx: Float): Boolean = y < topPx || y > height - bottomPx

    /** A level from 0 to 1 after a vertical swipe of [dy] (up is negative, and raises it). */
    fun level(start: Float, dy: Float, height: Int, min: Float = 0f): Float {
        if (height <= 0) return start
        return (start - dy / (height * FULL_LEVEL_HEIGHT)).coerceIn(min, 1f)
    }

    /** [level] as one of the phone's volume steps, 0 to [maxSteps]. */
    fun volumeStep(level: Float, maxSteps: Int): Int = (level * maxSteps).roundToInt().coerceIn(0, maxOf(0, maxSteps))

    /** What the indicator shows, 0 to 100. */
    fun percent(level: Float): Int = (level * 100).roundToInt().coerceIn(0, 100)
}
