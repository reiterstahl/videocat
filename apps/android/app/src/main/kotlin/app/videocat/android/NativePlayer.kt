package app.videocat.android

import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.ColorStateList
import android.graphics.Rect
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Rational
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.annotation.OptIn
import androidx.annotation.StringRes
import androidx.core.content.ContextCompat
import androidx.core.view.isVisible
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import java.util.Locale

/**
 * The native player over the page: plays the stream session the page opened, with the time bar,
 * previous / next or random, audio and subtitle tracks, fit, a lock, picture in picture and
 * background playback (layout/player_controls.xml), and the swipes of PlayerGestures. The page
 * decides what plays next; this tells it what happened (PlayerEvent) and waits for the next
 * play() or stop().
 */
@OptIn(UnstableApi::class)
class NativePlayer(
    private val activity: ComponentActivity,
    root: View,
    private val sendEvent: (String) -> Unit,
    private val onOpenChanged: (Boolean) -> Unit
) {
    private val holder: View = root.findViewById(R.id.player_holder)
    private val playerView: PlayerView = root.findViewById(R.id.player_view)
    private val title: TextView = root.findViewById(R.id.player_title)
    private val subtitle: TextView = root.findViewById(R.id.player_subtitle)
    private val notice: TextView = root.findViewById(R.id.player_notice)
    private val seekFeedback: TextView = root.findViewById(R.id.player_seek)
    private val scrub: View = root.findViewById(R.id.player_scrub)
    private val scrubTime: TextView = root.findViewById(R.id.player_scrub_time)
    private val scrubBar: ProgressBar = root.findViewById(R.id.player_scrub_bar)
    private val level: View = root.findViewById(R.id.player_level)
    private val levelIcon: ImageView = root.findViewById(R.id.player_level_icon)
    private val levelBar: ProgressBar = root.findViewById(R.id.player_level_bar)
    private val levelText: TextView = root.findViewById(R.id.player_level_text)
    private val unlockPanel: View = root.findViewById(R.id.player_unlock_panel)
    private val fitButton: ImageButton = root.findViewById(R.id.player_fit)
    private val shuffleButton: ImageButton? = root.findViewById(androidx.media3.ui.R.id.exo_shuffle)
    private val audio: AudioManager = activity.getSystemService(AudioManager::class.java)
    private val handler = Handler(Looper.getMainLooper())
    private var player: AdvancingPlayer? = null
    private var videoAspect: Rational? = null
    private var inPictureInPicture = false
    // Each video tells the page once that it ended or failed, and the page answers with play()
    // or stop(); a second report would make it skip a video.
    private var reported = false
    private var listening: AdvancingPlayer? = null
    // The swipe under way (PlayerGestures): through the video (where it started, from which
    // finger position, where it lands on release), or the volume or brightness from a level.
    private enum class Swipe { NONE, SEEK, VOLUME, BRIGHTNESS }
    private var swipe = Swipe.NONE
    private var swipeStartMs = 0L
    private var swipeOriginX = 0f
    private var swipeOriginY = 0f
    private var swipeTargetMs = 0L
    private var levelStart = 0f
    // The phone's volume steps and the one last set, read once per swipe.
    private var volumeMax = 0
    private var volumeStep = -1
    // The brightness changed with a swipe: closing the player gives the app its own back.
    private var brightnessChanged = false
    // Locked: no controls, taps or swipes until the lock is opened again.
    private var locked = false
    private var fitMode = 0

    val isOpen: Boolean get() = holder.isVisible
    val isPlaying: Boolean get() = player?.isPlaying == true

    // After Next or an error the page opens a new session; if nothing comes, say so.
    private val giveUp = Runnable { showNotice(R.string.player_gave_up) }
    private val hideSeekFeedback = Runnable { seekFeedback.visibility = View.GONE }
    private val hideScrub = Runnable { scrub.visibility = View.GONE }
    private val hideLevel = Runnable { level.visibility = View.GONE }
    private val hideUnlock = Runnable { unlockPanel.visibility = View.GONE }

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            when (playbackState) {
                Player.STATE_READY -> {
                    handler.removeCallbacks(giveUp)
                    notice.visibility = View.GONE
                }
                Player.STATE_ENDED -> if (isOpen && !reported) {
                    reported = true
                    sendEvent(PlayerEvent.ended())
                }
                Player.STATE_BUFFERING, Player.STATE_IDLE -> Unit
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            if (!isOpen || reported) return
            reported = true
            val position = player?.currentPosition ?: 0L
            showNotice(R.string.player_reconnecting)
            waitForPage()
            sendEvent(PlayerEvent.error(position, isFormatProblem(error)))
        }

        override fun onVideoSizeChanged(videoSize: VideoSize) {
            if (videoSize.width == 0 || videoSize.height == 0) return
            val width = videoSize.width * videoSize.pixelWidthHeightRatio
            val landscape = width >= videoSize.height
            if (!inPictureInPicture) {
                activity.requestedOrientation = if (landscape) {
                    ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                } else {
                    ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                }
            }
            videoAspect = clampAspect(width.toInt(), videoSize.height)
            updatePictureInPicture()
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            updatePictureInPicture()
        }

        override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) {
            tintShuffle(shuffleModeEnabled)
        }
    }

    private fun tintShuffle(enabled: Boolean) {
        val color = if (enabled) ContextCompat.getColor(activity, R.color.accent) else 0xFFFFFFFF.toInt()
        shuffleButton?.imageTintList = ColorStateList.valueOf(color)
    }

    init {
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
        playerView.setShowPreviousButton(true)
        playerView.setShowNextButton(true)
        playerView.setShowShuffleButton(true)
        playerView.setShowSubtitleButton(true)
        root.findViewById<ImageButton>(R.id.player_close).setOnClickListener { close(notifyPage = true) }
        root.findViewById<ImageButton>(R.id.player_pip).setOnClickListener { enterPictureInPicture() }
        root.findViewById<ImageButton>(R.id.player_lock).setOnClickListener { lock() }
        root.findViewById<ImageButton>(R.id.player_unlock).setOnClickListener { unlock() }
        fitButton.setOnClickListener { cycleFit() }
        attachGestures()
    }

    fun play(request: PlaybackRequest, origin: String) {
        val current = PlayerHolder.get(activity)
        player = current
        PlayerHolder.serverOrigin = origin
        PlayerHolder.canNext = request.canNext
        PlayerHolder.canRandom = request.canRandom
        PlayerHolder.canPrevious = request.canPrevious
        PlayerHolder.onAdvance = { advance() }
        PlayerHolder.onPrevious = { previous() }
        // The page's own shuffle setting: applied without telling the page back.
        PlayerHolder.onShuffleChanged = null
        current.shuffleModeEnabled = request.shuffle
        tintShuffle(request.shuffle)
        PlayerHolder.onShuffleChanged = { enabled -> sendEvent(PlayerEvent.shuffle(enabled)) }

        handler.removeCallbacks(giveUp)
        notice.visibility = View.GONE
        title.text = request.title
        subtitle.text = request.subtitle
        subtitle.isVisible = request.subtitle.isNotEmpty()
        if (!isOpen) open(current)

        reported = false
        if (listening !== current) {
            current.addListener(listener)
            listening = current
        }
        val item = MediaItem.Builder()
            .setUri(request.url)
            .setMediaMetadata(MediaMetadata.Builder().setTitle(request.title).setArtist(request.subtitle).build())
            .build()
        current.setMediaItem(item, request.positionMs)
        current.prepare()
        current.play()
        // Keeps playing with the screen off; the service shows the media notification.
        activity.startService(Intent(activity, PlaybackService::class.java))
    }

    /** Closes the player. [notifyPage] is false when the page itself asked (stop()). */
    fun close(notifyPage: Boolean) {
        if (!isOpen) return
        val position = player?.currentPosition ?: 0L
        handler.removeCallbacks(giveUp)
        player?.run {
            stop()
            clearMediaItems()
        }
        PlayerHolder.onAdvance = null
        PlayerHolder.onPrevious = null
        PlayerHolder.onShuffleChanged = null
        playerView.player = null
        holder.visibility = View.GONE
        notice.visibility = View.GONE
        level.visibility = View.GONE
        if (locked) unlock(showControls = false)
        swipe = Swipe.NONE
        restoreBrightness()
        videoAspect = null
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        activity.stopService(Intent(activity, PlaybackService::class.java))
        updatePictureInPicture()
        onOpenChanged(false)
        // The video ended or stopped in the small window: the window goes too, instead of
        // showing the page in miniature.
        if (inPictureInPicture) activity.moveTaskToBack(false)
        if (notifyPage) sendEvent(PlayerEvent.closed(position))
    }

    fun onPictureInPictureChanged(inPip: Boolean) {
        inPictureInPicture = inPip
        playerView.useController = !inPip && !locked
        if (inPip) {
            seekFeedback.visibility = View.GONE
            scrub.visibility = View.GONE
            level.visibility = View.GONE
            unlockPanel.visibility = View.GONE
        } else if (!locked) {
            playerView.showController()
        }
    }

    fun enterPictureInPicture() {
        if (!isOpen) return
        activity.enterPictureInPictureMode(pictureInPictureParams())
    }

    /** What the system needs to open picture in picture on its own when leaving the app. */
    fun updatePictureInPicture() {
        activity.setPictureInPictureParams(pictureInPictureParams())
    }

    private fun pictureInPictureParams(): PictureInPictureParams {
        val builder = PictureInPictureParams.Builder()
        videoAspect?.let { builder.setAspectRatio(it) }
        // Where the video is on screen, so the system animates from it into the small window.
        val bounds = Rect()
        if (isOpen && playerView.getGlobalVisibleRect(bounds)) builder.setSourceRectHint(bounds)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(isOpen && isPlaying)
            builder.setSeamlessResizeEnabled(true)
        }
        return builder.build()
    }

    private fun open(current: AdvancingPlayer) {
        playerView.player = current
        holder.visibility = View.VISIBLE
        onOpenChanged(true)
    }

    private fun advance() {
        if (reported) return
        reported = true
        player?.stop()
        showNotice(R.string.player_loading_next)
        waitForPage()
        sendEvent(PlayerEvent.next())
    }

    private fun previous() {
        if (reported) return
        reported = true
        player?.stop()
        showNotice(R.string.player_loading_previous)
        waitForPage()
        sendEvent(PlayerEvent.previous())
    }

    private fun lock() {
        locked = true
        playerView.hideController()
        playerView.useController = false
        showUnlock()
    }

    private fun unlock(showControls: Boolean = true) {
        locked = false
        handler.removeCallbacks(hideUnlock)
        unlockPanel.visibility = View.GONE
        playerView.useController = !inPictureInPicture
        if (showControls) playerView.showController()
    }

    private fun showUnlock() {
        unlockPanel.visibility = View.VISIBLE
        handler.removeCallbacks(hideUnlock)
        handler.postDelayed(hideUnlock, 2_500)
    }

    // Fit (the whole picture), fill the screen (cropping the edges) or stretch.
    private fun cycleFit() {
        fitMode = (fitMode + 1) % FIT_MODES.size
        playerView.resizeMode = FIT_MODES[fitMode]
        fitButton.contentDescription = activity.getString(FIT_LABELS[fitMode])
        showFeedback(activity.getString(FIT_LABELS[fitMode]), Gravity.CENTER)
        playerView.showController()
    }

    private fun showFeedback(text: String, gravity: Int) {
        seekFeedback.text = text
        seekFeedback.layoutParams = (seekFeedback.layoutParams as FrameLayout.LayoutParams).apply { this.gravity = gravity }
        seekFeedback.visibility = View.VISIBLE
        handler.removeCallbacks(hideSeekFeedback)
        handler.postDelayed(hideSeekFeedback, 650)
    }

    private fun currentVolume(): Float {
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        return if (max <= 0) 0f else audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() / max
    }

    // The window's brightness when it has its own (Modo visualización, or an earlier swipe),
    // otherwise the phone's.
    private fun currentBrightness(): Float {
        val own = activity.window.attributes.screenBrightness
        if (own >= 0f) return own
        val system = Settings.System.getInt(activity.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)
        return (system / 255f).coerceIn(DisplayMode.MIN_LEVEL, 1f)
    }

    private fun setBrightness(value: Float) {
        val attributes = activity.window.attributes
        attributes.screenBrightness = value
        activity.window.attributes = attributes
        brightnessChanged = true
    }

    private fun restoreBrightness() {
        if (!brightnessChanged) return
        brightnessChanged = false
        DisplayMode.apply(activity.window, DisplayMode.state(activity))
    }

    private fun showLevel(side: PlayerGestures.Side, value: Float, volume: Boolean) {
        level.layoutParams = (level.layoutParams as FrameLayout.LayoutParams).apply {
            gravity = Gravity.CENTER_VERTICAL or if (side == PlayerGestures.Side.LEFT) Gravity.START else Gravity.END
        }
        levelIcon.setImageResource(if (!volume) R.drawable.ic_brightness else if (value <= 0f) R.drawable.ic_volume_off else R.drawable.ic_volume)
        levelIcon.contentDescription = activity.getString(if (volume) R.string.player_volume else R.string.player_brightness)
        val percent = PlayerGestures.percent(value)
        levelBar.progress = percent
        levelText.text = String.format(Locale.getDefault(), "%d", percent)
        handler.removeCallbacks(hideLevel)
        level.visibility = View.VISIBLE
    }

    private fun waitForPage() {
        handler.removeCallbacks(giveUp)
        handler.postDelayed(giveUp, PAGE_TIMEOUT_MS)
    }

    private fun showNotice(@StringRes text: Int) {
        notice.setText(text)
        notice.visibility = View.VISIBLE
    }

    // One tap shows or hides the controls; two taps on a side go back or forward 10 seconds; a
    // swipe anywhere but the system's strips goes through the video sideways (jumping there on
    // release), and up or down sets the brightness (left half) or the volume (right half).
    @SuppressLint("ClickableViewAccessibility")
    private fun attachGestures() {
        val swipeSlop = ViewConfiguration.get(activity).scaledTouchSlop * 2f
        val density = activity.resources.displayMetrics.density
        val edgeTop = EDGE_TOP_DP * density
        val edgeBottom = EDGE_BOTTOM_DP * density
        val detector = GestureDetector(activity, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent): Boolean = true

            override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
                val down = e1 ?: return false
                val current = player ?: return false
                if (locked) return false
                if (swipe == Swipe.NONE) {
                    if (PlayerGestures.inSystemEdge(down.y, playerView.height, edgeTop, edgeBottom)) return false
                    val axis = PlayerGestures.axis(e2.x - down.x, e2.y - down.y, swipeSlop) ?: return false
                    if (axis == PlayerGestures.Axis.SIDEWAYS) {
                        if (current.duration == C.TIME_UNSET || !current.isCurrentMediaItemSeekable) return false
                        swipe = Swipe.SEEK
                        swipeStartMs = current.currentPosition
                        swipeOriginX = e2.x
                        handler.removeCallbacks(hideScrub)
                        scrubBar.secondaryProgress = SwipeSeek.permille(swipeStartMs, current.duration)
                        scrub.visibility = View.VISIBLE
                    } else {
                        val right = PlayerGestures.side(down.x, playerView.width) == PlayerGestures.Side.RIGHT
                        swipe = if (right) Swipe.VOLUME else Swipe.BRIGHTNESS
                        if (right) {
                            volumeMax = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                            volumeStep = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                        }
                        levelStart = if (right) currentVolume() else currentBrightness()
                        swipeOriginY = e2.y
                    }
                    playerView.hideController()
                }
                when (swipe) {
                    Swipe.SEEK -> {
                        swipeTargetMs = SwipeSeek.target(swipeStartMs, e2.x - swipeOriginX, playerView.width, current.duration)
                        scrubBar.progress = SwipeSeek.permille(swipeTargetMs, current.duration)
                        scrubTime.text = SwipeSeek.label(swipeTargetMs - swipeStartMs, swipeTargetMs, current.duration)
                    }
                    Swipe.VOLUME -> {
                        val step = PlayerGestures.volumeStep(PlayerGestures.level(levelStart, e2.y - swipeOriginY, playerView.height), volumeMax)
                        // No flags: the phone's own volume panel stays hidden, this shows it instead.
                        if (step != volumeStep) {
                            audio.setStreamVolume(AudioManager.STREAM_MUSIC, step, 0)
                            volumeStep = step
                        }
                        showLevel(PlayerGestures.Side.RIGHT, if (volumeMax <= 0) 0f else step.toFloat() / volumeMax, volume = true)
                    }
                    Swipe.BRIGHTNESS -> {
                        val value = PlayerGestures.level(levelStart, e2.y - swipeOriginY, playerView.height, min = DisplayMode.MIN_LEVEL)
                        setBrightness(value)
                        showLevel(PlayerGestures.Side.LEFT, value, volume = false)
                    }
                    Swipe.NONE -> Unit
                }
                return true
            }

            override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                if (locked) showUnlock()
                else if (playerView.isControllerFullyVisible) playerView.hideController() else playerView.showController()
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                if (locked) return true
                val current = player ?: return false
                val back = e.x < playerView.width / 2f
                if (back) current.seekBack() else current.seekForward()
                showFeedback(
                    activity.getString(if (back) R.string.player_seek_back else R.string.player_seek_forward),
                    Gravity.CENTER_VERTICAL or if (back) Gravity.START else Gravity.END
                )
                return true
            }
        })
        // No performClick() here: PlayerView's toggles the controls, which the single tap already
        // does, and TalkBack still uses PlayerView's own click.
        val onTouch = View.OnTouchListener { _, event ->
            if (inPictureInPicture) return@OnTouchListener false
            val handled = detector.onTouchEvent(event)
            val finished = event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL
            if (swipe != Swipe.NONE && finished) {
                if (swipe == Swipe.SEEK) {
                    if (event.actionMasked == MotionEvent.ACTION_UP) player?.seekTo(swipeTargetMs)
                    handler.removeCallbacks(hideScrub)
                    handler.postDelayed(hideScrub, 600)
                } else {
                    handler.removeCallbacks(hideLevel)
                    handler.postDelayed(hideLevel, 600)
                }
                swipe = Swipe.NONE
                return@OnTouchListener true
            }
            handled
        }
        playerView.setOnTouchListener(onTouch)
        // With the controls showing, their layer gets the touches outside its buttons: the same
        // gestures there, so a double tap works whether or not the controls are visible.
        playerView.findViewById<View>(androidx.media3.ui.R.id.exo_controller)?.setOnTouchListener(onTouch)
    }

    companion object {
        private const val PAGE_TIMEOUT_MS = 25_000L
        // The strips the system's swipes come from (notifications on top, navigation below).
        private const val EDGE_TOP_DP = 40f
        private const val EDGE_BOTTOM_DP = 32f
        private val FIT_MODES = intArrayOf(
            AspectRatioFrameLayout.RESIZE_MODE_FIT,
            AspectRatioFrameLayout.RESIZE_MODE_ZOOM,
            AspectRatioFrameLayout.RESIZE_MODE_FILL
        )
        private val FIT_LABELS = intArrayOf(R.string.player_fit_fit, R.string.player_fit_fill, R.string.player_fit_stretch)

        /** The phone could not read the file or decode its video or audio: the MP4 copy may help. */
        fun isFormatProblem(error: PlaybackException): Boolean =
            error.errorCode in PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED..PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED ||
                error.errorCode in PlaybackException.ERROR_CODE_DECODER_INIT_FAILED..PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED ||
                error.errorCode in PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED..PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_INIT_FAILED

        /** Picture in picture accepts aspect ratios between 1:2.39 and 2.39:1. */
        fun clampAspect(width: Int, height: Int): Rational {
            val ratio = width.toDouble() / height
            return when {
                ratio > 2.39 -> Rational(239, 100)
                ratio < 1 / 2.39 -> Rational(100, 239)
                else -> Rational(width, height)
            }
        }
    }
}
