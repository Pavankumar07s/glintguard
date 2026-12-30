package expo.modules.glint

import android.annotation.SuppressLint
import android.content.Context
import android.opengl.GLES30
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.VelocityTracker
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.IntBuffer
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** Which room to show: a sample room of the app ('asset' + name) or one of the user's own ('vault' + id). */
class RoomSourceRecord : Record {
  @Field val kind: String = ""
  @Field val name: String? = null
  @Field val id: String? = null
}

/** A place in the room whose position on the screen JS wants to know. */
class RoomMarkerRecord : Record {
  @Field val id: String = ""
  @Field val x: Double = 0.0
  @Field val y: Double = 0.0
  @Field val z: Double = 0.0
  /** 'likely', 'unsure', 'fine' or 'unseen': drawn here on a sharp picture. Null = JS draws it. */
  @Field val look: String? = null
}

/** dp at the top and the bottom that bars and panels cover. */
class RoomInsetsRecord : Record {
  @Field val top: Double = 0.0
  @Field val bottom: Double = 0.0
}

/** How the person looks from inside the room; [GlintRoomView.setOutside] goes from there to the view from outside. */
class RoomLookRecord : Record {
  @Field val yaw: Double = 0.0
  @Field val pitch: Double = 0.0
  /** dp for each unit of tan(angle), so the room can start exactly where the camera picture was; null = the design's 500 */
  @Field val focalDp: Double? = null
}

/**
 * The 3D room. A room with a sharp picture (docs/ROOMVIEW.md) is seen from inside, where the person stood, or from above:
 * [PanoBox]. From inside it is the photos alone, each in its direction. From above it is the room made of those very photos ([SpaceDraw]);
 * before there is one, with a distance map (docs/ROOM3D.md), the shape of the room, else one textured box. Every other room,
 * and every room when the sharp picture can't be drawn, is made of up to 130,000 soft discs, drawn from back to front (handoff
 * docs/07-rendering.md, reference/shaders/room.vert and room.frag).
 * Draws only when something changed. The background is see-through.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class GlintRoomView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onProject by EventDispatcher()
  private val onRoomState by EventDispatcher()
  private val onLook by EventDispatcher()
  private val onTap by EventDispatcher()

  private val main = Handler(Looper.getMainLooper())
  private val density = context.resources.displayMetrics.density.toDouble()
  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "glint-room") }
  private val room = Room()
  private val surface = GlTextureView(context, "room", PX_PER_DP, MIN_FRAME_NS, room)
  private val motion = RoomMotion(context) { surface.requestFrame() }
  private var gone = false
  private val floorCame: (String) -> Unit = { id -> main.post { layFloor(id) } }

  init {
    addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    RoomFloor.watchers.add(floorCame)
  }

  // ---------------------------------------------------------------- props (main thread)

  private var sourceKey: String? = null
  private var source: RoomSourceRecord? = null
  /** Goes up with every room that is opened: what comes late from an earlier one is not told. */
  private var opening = 0
  /** what JS knows, for [syncMotion] and [reload] */
  private var sharp = "none"
  private var glFailed = false

  fun setSource(s: RoomSourceRecord?) {
    val key = when {
      s == null -> null
      s.kind == "asset" -> "asset:${s.name}"
      s.kind == "vault" -> "vault:${s.id}"
      else -> "unknown:"
    }
    if (key == sourceKey) return
    sourceKey = key
    source = s
    open()
  }

  private fun open() {
    val s = source
    val mine = ++opening
    sharp = "none"
    syncMotion()
    surface.queue { room.show(null, null, mine) }
    if (s == null || gone) return
    // props can arrive before the view can send events
    main.post { if (mine == opening) { if (glFailed) tell("error", CANT_DRAW, "none") else tell("loading", null, "none") } }
    val app = context.applicationContext
    runCatching {
      worker.execute {
        val model = try {
          when (s.kind) {
            "asset" -> RoomFiles.sample(app, s.name.orEmpty())
            "vault" -> RoomFiles.stored(app, s.id.orEmpty())
            else -> throw IllegalArgumentException("Unknown room source")
          }
        } catch (e: Throwable) { // incl. OutOfMemoryError: the screen shows the flat map instead
          Log.w(TAG, "room not opened: ${e.javaClass.simpleName}")
          main.post { if (mine == opening) tell("error", if (e is OutOfMemoryError) "Not enough memory" else e.message, "none") }
          return@execute
        }
        val picture = try {
          model.pano?.takeIf { sharpOn(app) }?.let { PanoBox.prepare(it, sphereOn(app)) }
        } catch (e: Throwable) { // incl. OutOfMemoryError: the discs are still there
          Log.w(TAG, "no sharp picture: ${e.javaClass.simpleName}")
          null
        }
        main.post { if (mine == opening && !gone) surface.queue { room.show(model, picture, mine) } }
      }
    }
  }

  /** The real floor of the room on the screen is there, or the photos of it: they are laid into the open picture, and the look stays as it is. */
  private fun layFloor(id: String) {
    if (gone || source?.kind != "vault" || source?.id != id) return
    val mine = opening
    val app = context.applicationContext
    runCatching {
      worker.execute {
        val pano = try {
          RoomFiles.stored(app, id).pano
        } catch (e: Throwable) { // incl. OutOfMemoryError: the room stays as it is
          Log.w(TAG, "nothing to lay: ${e.javaClass.simpleName}")
          null
        } ?: return@execute
        val floor = try {
          pano.floor?.let { PanoBox.floor(it) }
        } catch (e: Throwable) { // incl. OutOfMemoryError: the plain floor stays
          Log.w(TAG, "plain floor: ${e.javaClass.simpleName}")
          null
        }
        val next = try {
          if (pano.sphere != null && sharpOn(app) && sphereOn(app)) PanoBox.prepare(pano, true) else null
        } catch (e: Throwable) { // incl. OutOfMemoryError: the room stays as it is
          Log.w(TAG, "no inside view: ${e.message ?: e.javaClass.simpleName}")
          null
        }
        if (floor == null && next == null) return@execute
        main.post { if (mine == opening && !gone) surface.queue { room.lay(floor, next, mine) } }
      }
    }
  }

  /** The switch "room.sharp" (docs/ROOMVIEW.md, 5.8): "off" = every room as before sharp pictures. */
  private fun sharpOn(app: Context) =
    app.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.sharp", null) != "off"

  /** The switch "room.sphere": "off" = from inside too the photos lie on the shape of the room, as before. */
  private fun sphereOn(app: Context) =
    app.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.sphere", null) != "off"

  fun setYaw(v: Double?) = surface.queue { room.home(yaw = v ?: YAW) }
  fun setPitch(v: Double?) = surface.queue { room.home(pitch = v ?: PITCH) }
  fun setDistance(v: Double?) = surface.queue { room.home(distance = (v ?: DISTANCE).coerceIn(0.2, 6.0)) }
  fun setCentreY(v: Double?) = surface.queue { room.centreY.toOrJump(v ?: -1.0, room.placed && v != null && room.centreY.target >= 0) }
  fun setReveal(v: Double?) = surface.queue { room.reveal.to((v ?: 1.0).coerceIn(0.0, 1.0)) }
  fun setOutside(v: Double?) = surface.queue { room.outside.toOrJump((v ?: 1.0).coerceIn(0.0, 1.0), room.placed) }
  fun setLook(v: RoomLookRecord?) = surface.queue { room.look = v ?: RoomLookRecord() }
  fun setLayer(v: Int?) = surface.queue { room.layer.to(if (v == 2) 1.0 else 0.0) }
  fun setDim(v: Double?) = surface.queue { room.dim.to((v ?: 0.0).coerceIn(0.0, 1.0)) }
  fun setStill(on: Boolean?) = surface.queue { room.still = on == true }

  fun setCoverage(values: List<Double>?) {
    val c = coverage72(values, 1f)
    surface.queue { room.coverage = c; room.hasCoverage = values != null }
  }

  fun setMarkers(list: List<RoomMarkerRecord>?) = surface.queue { room.mark(list.orEmpty()) }
  fun setChosen(id: String?) = surface.queue { room.chosen = id }

  fun setInsets(v: RoomInsetsRecord?) = surface.queue {
    room.insetTop.toOrJump((v?.top ?: 0.0).coerceAtLeast(0.0), room.placed)
    room.insetBottom.toOrJump((v?.bottom ?: 0.0).coerceAtLeast(0.0), room.placed)
  }

  private var mode: String? = null
  private var wantsMotion = false
  private var inView = false

  fun setMode(v: String?) {
    mode = v?.takeIf { it == INSIDE || it == ABOVE }
    val next = mode
    surface.queue { room.stand(next) }
    syncMotion()
  }

  fun setMotion(on: Boolean?) {
    wantsMotion = on == true
    syncMotion()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    inView = isVisible
    syncMotion()
  }

  override fun onDetachedFromWindow() {
    inView = false
    syncMotion()
    super.onDetachedFromWindow()
  }

  /** The sensor is only on while somebody stands in a sharp picture that is on the screen. */
  private fun syncMotion() {
    val want = wantsMotion && mode == INSIDE && inView && sharp != "none" && !gone
    if (want == motion.on) return
    if (want) motion.start() else motion.stop()
    surface.requestFrame()
  }

  // ---------------------------------------------------------------- calls (main thread; none of them waits)

  /**
   * [zoom] null = as it is. [how]: 'cut' = at once, under a short fade; 'drag' = at once and no fade, a finger moves it. Before
   * the picture is there, the last call is kept.
   */
  fun lookAt(rel: Double, elevation: Double, zoom: Double?, how: String) {
    if (!rel.isFinite() || !elevation.isFinite()) return
    surface.queue { room.lookAt(Look(rel, elevation, zoom?.takeIf { it.isFinite() }, how == "cut", how == "drag")) }
  }

  fun zoomTo(zoom: Double) {
    if (zoom.isFinite()) surface.queue { room.zoomTo(zoom) }
  }

  /** Level again. The phone's zero is where it points now: only its movement counts. */
  fun centre() {
    motion.touch()
    surface.queue { room.level() }
  }

  /** "Try again": the sharp part, or everything when there is no picture at all. */
  fun reload() {
    if (gone) return
    if (sharp == "failed") surface.queue { room.retry() } else open()
  }

  private var gestures = true

  fun setGestures(on: Boolean?) {
    gestures = on != false
    if (!gestures) endDrag(false)
  }

  private fun GlSpring.toOrJump(v: Double, move: Boolean) = if (move) to(v) else jump(v)

  private fun tell(state: String, message: String?, sharp: String, deep: Boolean = false) {
    if (gone) return
    this.sharp = sharp
    syncMotion()
    onRoomState(buildMap<String, Any> {
      put("state", state)
      put("sharp", sharp)
      put("deep", deep)
      if (message != null) put("message", message)
    })
  }

  fun destroy() {
    gone = true
    opening++
    RoomFloor.watchers.remove(floorCame)
    syncMotion()
    endDrag(false)
    surface.queue { room.show(null, null, 0) }
    surface.release()
    worker.shutdownNow()
  }

  // ---------------------------------------------------------------- fingers (main thread)

  private var tracker: VelocityTracker? = null
  private var fingers = 0
  private var lastX = 0f
  private var lastY = 0f
  private var lastSpan = 0f
  private var pinchedAt = 0L

  private val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true
    override fun onDoubleTap(e: MotionEvent): Boolean {
      val x = e.x / density
      val y = e.y / density
      surface.queue { room.twice(x, y) }
      return true
    }
    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
      val x = e.x / density
      val y = e.y / density
      surface.queue { room.tap(x, y) }
      return true
    }
  })

  override fun onTouchEvent(e: MotionEvent): Boolean {
    if (!gestures) return super.onTouchEvent(e)
    taps.onTouchEvent(e)
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        // a list or pager round us must not take the drag
        parent?.requestDisallowInterceptTouchEvent(true)
        tracker?.recycle()
        tracker = VelocityTracker.obtain()
        tracker?.addMovement(e)
        anchor(e, -1)
        pinchedAt = 0L
        motion.touch()
        surface.queue { room.down() }
      }
      MotionEvent.ACTION_POINTER_DOWN -> anchor(e, -1)
      MotionEvent.ACTION_POINTER_UP -> { tracker?.clear(); pinchedAt = e.eventTime; anchor(e, e.actionIndex) }
      MotionEvent.ACTION_MOVE -> {
        if (tracker == null) return true // it began while gestures were off
        tracker?.addMovement(e)
        val (x, y, span) = middle(e, -1)
        val x0 = lastX / density
        val y0 = lastY / density
        val x1 = x / density
        val y1 = y / density
        if (fingers == 1) surface.queue { room.finger(x0, y0, x1, y1) }
        else {
          val zoom = if (lastSpan > 0 && span > 0) (lastSpan / span).toDouble() else 1.0
          surface.queue { room.fingers(x0, y0, x1, y1, zoom) }
        }
        lastX = x; lastY = y; lastSpan = span
      }
      // Two fingers never leave at the same moment: what the last one does then is not a fling
      MotionEvent.ACTION_UP -> endDrag(fingers == 1, pinchedAt != 0L && e.eventTime - pinchedAt < PINCH_END_MS)
      MotionEvent.ACTION_CANCEL -> endDrag(false)
    }
    return true
  }

  private fun endDrag(fling: Boolean, afterPinch: Boolean = false) {
    val t = tracker ?: return
    tracker = null
    fingers = 0
    var vx = 0.0
    var vy = 0.0
    if (fling) {
      t.computeCurrentVelocity(1000)
      vx = t.xVelocity / density
      vy = t.yVelocity / density
    }
    t.recycle()
    val x = lastX / density
    val y = lastY / density
    surface.queue { room.up(x, y, vx, vy, afterPinch) }
  }

  private fun anchor(e: MotionEvent, without: Int) {
    val (x, y, span) = middle(e, without)
    lastX = x; lastY = y; lastSpan = span
    fingers = e.pointerCount - if (without >= 0) 1 else 0
  }

  /** Middle of the fingers and their mean distance from it (px). */
  private fun middle(e: MotionEvent, without: Int): Triple<Float, Float, Float> {
    var x = 0f
    var y = 0f
    var n = 0
    for (i in 0 until e.pointerCount) if (i != without) { x += e.getX(i); y += e.getY(i); n++ }
    if (n == 0) return Triple(lastX, lastY, 0f)
    x /= n; y /= n
    var span = 0f
    for (i in 0 until e.pointerCount) if (i != without) span += hypot(e.getX(i) - x, e.getY(i) - y)
    return Triple(x, y, span / n)
  }

  // ---------------------------------------------------------------- drawing

  /** Where to look, degrees. Null = as it is. */
  private class Look(val rel: Double?, val elevation: Double?, val zoom: Double?, val cut: Boolean, val drag: Boolean = false)

  /** A direction that stays at one point of the view (dp) while the zoom is on its way. */
  private class Anchor(var x: Double, var y: Double, var rel: Double, var elevation: Double, /** metres, 0 = a direction only */ val far: Double)

  private class Mark(val at: RoomMarkerRecord, val look: RoomMarks.Look?, val grow: GlSpring, /** 1 = in plain sight */ val clear: GlSpring) {
    /** on the surface, from the eye; null = where JS says */
    var on: DoubleArray? = null
    /** the same in a [SpaceView], and whether something hid it from [seenFrom] */
    var spot: SpaceView.Spot? = null
    var seenFrom: DoubleArray? = null
    var hidden = false
  }

  /** What the camera from above turns round, and how far back it stands. As in [RoomModel], but from the real shape if there is one. */
  private class Frame(val centre: DoubleArray, val fit: Double, val wide: Double, val reach: Double)

  /** Lives on the GL thread. */
  private inner class Room : GlTextureView.Renderer {
    // stiffness and damping: src/r3/tokens.ts SPRING az, el, ds, ro; the rest from GlintGuard.logic.js
    /** The way we look, for both views: from inside that direction is in the middle, from above it is at the back. */
    private val yaw = GlSpring(70.0, 16.0, YAW, 0.002)
    private val pitch = GlSpring(70.0, 16.0, PITCH, 0.01)
    private val distance = GlSpring(90.0, 18.0, DISTANCE)
    private val panX = GlSpring(60.0, 15.0)
    private val panY = GlSpring(60.0, 15.0)
    private val panZ = GlSpring(60.0, 15.0)
    val centreY = GlSpring(80.0, 17.0, -1.0, 0.05)
    val outside = GlSpring(15.0, 7.6, 1.0)
    val reveal = GlSpring(60.0, 15.0, 1.0)
    val layer = GlSpring(90.0, 18.0)
    val dim = GlSpring(90.0, 18.0)
    private val mask = GlSpring(60.0, 15.0)
    // ... and for the sharp picture: SPRING lv, el, ds, pnH, mnu
    /** 0 = inside, 1 = from above. Only with [mode]. */
    private val fly = GlSpring(95.0, 18.0, 1.0)
    /** Up and down inside, before the soft end: [tiltNow] is what is seen. */
    private val tilt = GlSpring(70.0, 16.0, 0.0, 0.002)
    /** ln(zoom), before the soft end */
    private val lens = GlSpring(90.0, 18.0, 0.0, 1e-4)
    /** dp for each unit of tan(angle) at 1x */
    private val focal1x = GlSpring(230.0, 26.0, 500.0, 0.01)
    val insetTop = GlSpring(230.0, 26.0, 0.0, 0.05)
    val insetBottom = GlSpring(230.0, 26.0, 0.0, 0.05)
    /** On the photos alone: how far what lies below the band has opened the look, 0..1. As [tilt], so that they go together. */
    private val opened = GlSpring(70.0, 16.0)
    /** Degrees that the phone in the hand may point further down and up than the photos go. When it lets go they close with [tilt]. */
    private val pastDown = GlSpring(70.0, 16.0, 0.0, 0.002)
    private val pastUp = GlSpring(70.0, 16.0, 0.0, 0.002)
    private val rings = GlSpring(300.0, 25.0)
    /** What is left of the roll that was on the screen when the phone took over, or let go. */
    private val rollRest = GlSpring(95.0, 18.0, 0.0, 0.02)
    private val springs = listOf(
      yaw, pitch, distance, panX, panY, panZ, centreY, outside, reveal, layer, dim, mask,
      fly, tilt, lens, focal1x, insetTop, insetBottom, opened, pastDown, pastUp, rings, rollRest,
    )
    var look = RoomLookRecord()
    var coverage = FloatArray(72) { 1f }
    var hasCoverage = false
    var still = false
    private var markers: List<Mark> = emptyList()
    var chosen: String? = null
    private var lastSent = ""
    private var lastLook = ""

    // what a double tap goes back to
    private var homeYaw = YAW
    private var homePitch = PITCH
    private var homeDistance = DISTANCE
    private var deep = false
    /** When [homeYaw] changed while somebody stood inside. JS sets it together with `mode`, and either can come first. */
    private var homedNs = 0L

    private var model: RoomModel? = null
    private var frame = Frame(DoubleArray(3), 1.0, 1.0, 0.0)
    /** the shape that [frame] and the marks belong to */
    private var framed: RoomShape? = null
    /** the same with the room made of the photos: one of the two is null */
    private var spaced: SpaceView? = null
    private var told: String? = null
    private var opening = 0
    /** a room has been drawn: from now on changes move instead of jumping */
    var placed = false; private set

    private var program: GlProgram? = null
    private var vao = 0
    private var texture = 0
    private var buffer = 0
    private var uploaded = false

    private var order: IntBuffer? = null
    private var drawCount = 0
    private var sortedFor: DoubleArray? = null
    private var sorting = false
    private var few = false
    private var lastNs = 0L
    private var lastSentNs = 0L
    private var sendLater = false

    // ---- the sharp picture
    private val pano = PanoBox({ block -> runCatching { worker.execute { block() } }.isSuccess }, { block -> surface.queue(block) })
    private val signs = RoomMarks(density)
    private val last = LastPicture()
    /** The three above were made in this context, or can't be. */
    private var tried = false
    private var mode: String? = null
    private var most = PanoView.ZOOM_LEAST
    /** How far one can zoom out: with the band alone 1x already shows all of it. */
    private var least = PanoView.ZOOM_OUT
    /** The height that was asked for last, by JS. Until the person takes over, the look goes back there when the panel gives way. */
    private var asked: Double? = null
    /** Which way JS wanted to look last, until the person turns it: from above the room may not turn that far. */
    private var askedRel: Double? = null
    /** ln(zoom) as one begins inside: closer than 1x where the photos would not fill the height. */
    private var startLens = 0.0
    /** Inside, and there is a picture to stand in. */
    private val inside get() = mode == INSIDE && pano.open
    private val vw get() = width / density
    private val vh get() = height / density

    // fingers
    private var touching = false
    private var travel = 0.0
    private var flung = false
    /** The last touch stopped a fling: it is no tap. */
    private var caught = false
    private var anchor: Anchor? = null
    /** For JS: the person turned or zoomed since the last lookAt. */
    private var byHand = false
    /** The person chose this view, so 1x stays what it is when the panel moves. */
    private var held = false
    private var fitTop = 0.0
    private var fitBottom = 0.0
    private var fitW = 0.0
    private var fitH = 0.0
    /** The phone is on its side: the picture is as wide as the view is high. */
    private var sideways = false

    // the phone in the hand
    private var phone: RoomMotion.Now? = null
    private var rolling = false
    private var rollTo = 0.0

    /** Asked for before there was a picture. */
    private var waiting: Look? = null
    /** Changes that are not shown on their way, but under one short fade. */
    private val cuts = ArrayList<() -> Unit>()
    private var cutFrom = 0L
    /** Other pictures for the room that is open. [bridge]: they are on their way to the graphics chip, and what was on the screen stays until then. */
    private var swap: PanoBox.Ready? = null
    private var bridge = false

    // ---- changes

    fun home(yaw: Double = homeYaw, pitch: Double = homePitch, distance: Double = homeDistance) {
      // Standing inside, a person's own direction stays: these three are about the view from above
      if (yaw != homeYaw) { homeYaw = yaw; if (inside) homedNs = System.nanoTime() else aim(startYaw()) }
      if (pitch != homePitch) { homePitch = pitch; this.pitch.toOrJump(homeTilt(), placed) }
      if (distance != homeDistance) { homeDistance = distance; this.distance.toOrJump(distance, placed) }
    }

    /** How the room from above is turned as it opens: so that it shows the most of its photographed sides, or as close to the find as that allows. */
    private fun startYaw() = spaced?.let { s -> if (homeYaw == YAW) s.best else s.nearest(homeYaw) } ?: homeYaw

    /** The short way round. */
    private fun aim(deg: Double) {
      if (placed) yaw.to(yaw.x + OrientationTracker.angleDiff(deg, yaw.x)) else yaw.jump(deg)
    }

    private fun goHome() {
      aim(startYaw())
      pitch.to(homeTilt())
      distance.to(homeDistance)
      listOf(panX, panY, panZ).forEach { it.to(0.0) }
    }

    /** At once, or under the fade when there is something to fade from. */
    private fun cut(change: () -> Unit) {
      if (placed) cuts.add(change) else change()
    }

    fun stand(next: String?) {
      if (next == mode) return
      if (mode == null) fly.jump(outside.x.coerceIn(0.0, 1.0))
      mode = next
      anchor = null
      if (next == INSIDE) held = false // 1x for the height that is free now
      else if (spaced != null) aim(aboveYaw())
      else if (homedNs != 0L && System.nanoTime() - homedNs < TOGETHER_NS) aim(homeYaw)
      if (next == INSIDE && spaced != null) askedRel?.let { aim(it) } // back to what was asked for
      homedNs = 0L
      val to = if (inside) 0.0 else 1.0
      if (!placed) fly.jump(to) else if (still) cut { fly.jump(to) } else fly.to(to)
    }

    /** On the way up: towards the find that is chosen, else to the best side. */
    private fun aboveYaw(): Double {
      val s = spaced ?: return homeYaw
      val on = markers.firstOrNull { it.at.id == chosen }?.on ?: return startYaw()
      return s.nearest(Math.toDegrees(atan2(on[0], on[1])))
    }

    fun lookAt(l: Look) {
      if (!placed) { waiting = l; return }
      byHand = false
      held = false
      if (l.drag) turnTo(l, true) else if (l.cut || still) cut { turnTo(l, true) } else turnTo(l, false)
    }

    fun zoomTo(zoom: Double) {
      if (!placed) {
        waiting = Look(waiting?.rel, waiting?.elevation, zoom, waiting?.cut ?: true)
        return
      }
      held = abs(zoom - 1) > 0.01
      if (held) byHand = true
      val l = Look(null, null, zoom, still)
      if (still) cut { turnTo(l, true) } else turnTo(l, false)
    }

    private fun turnTo(asIs: Look, atOnce: Boolean) {
      val l = shown(asIs)
      anchor = null
      flung = false
      if (l.rel != null) {
        askedRel = l.rel
        val to = (yaw.x + OrientationTracker.angleDiff(l.rel, yaw.x)).let { spaced?.takeIf { !inside }?.nearest(it) ?: it }
        if (atOnce) yaw.jump(to) else yaw.to(to)
      }
      val unseen = atOnce || !inside && fly.x >= 1.0 // from above nobody sees how the view inside stands
      if (l.zoom != null) { // first: how far down one may look goes with it
        val to = if (l.rel != null && l.zoom == 1.0) startLens else ln(l.zoom.coerceIn(least, most)) // the zoom buttons go to 1x itself
        if (unseen) lens.jump(to) else lens.to(to)
      }
      if (l.elevation != null) {
        asked = l.elevation
        // A button never leads past the photos, wherever the phone points
        val (lo, hi) = if (pano.spherical) edges(focal1x.target * exp(lens.target), open = opened.target) else ends()
        val to = l.elevation.coerceIn(lo, hi)
        if (unseen) tilt.jump(to) else tilt.to(to)
      }
    }

    fun level() {
      if (!inside || !placed) return
      cut {
        anchor = null
        if (flung) yaw.jump(yaw.x)
        flung = false
        asked = 0.0
        val (lo, hi) = ends()
        tilt.jump(levelTilt(focal1x.target * exp(lens.target)).coerceIn(lo, hi))
      }
    }

    fun retry() {
      pano.retry()
    }

    fun mark(list: List<RoomMarkerRecord>) {
      val old = markers.associateBy { it.at.id }
      markers = list.map { r ->
        Mark(
          r, RoomMarks.lookOf(r.look), old[r.id]?.grow ?: GlSpring(300.0, 25.0, if (r.id == chosen) GROWN else 1.0),
          old[r.id]?.clear ?: GlSpring(60.0, 15.0, 1.0),
        )
      }
      lastSent = ""
      settleMarks()
    }

    // ---- fingers

    fun down() {
      touching = true
      travel = 0.0
      caught = inside && flung && (yaw.moving || tilt.moving)
      if (caught) {
        yaw.jump(yaw.x)
        tilt.jump(tilt.x)
      }
      flung = false
    }

    /** One finger went from (x0, y0) to (x1, y1), dp. Inside, the picture under it goes with it. */
    fun finger(x0: Double, y0: Double, x1: Double, y1: Double) {
      travel += hypot(x1 - x0, y1 - y0)
      if (!inside) {
        if (travel >= SLOP) { byHand = true; askedRel = null }
        turn(x1 - x0, y1 - y0)
        return
      }
      if (travel < SLOP) return // the finger of a tap is never quite still
      take()
      val a = anchor
      if (a != null) { // the zoom of a double tap is still on its way: its point goes with the finger
        a.x += x1 - x0
        a.y += y1 - y0
        return
      }
      keep(under(x0, y0), x1, y1)
    }

    /** Two fingers or more: their middle moved, and [zoom] < 1 = they went apart. */
    fun fingers(x0: Double, y0: Double, x1: Double, y1: Double, zoom: Double) {
      if (!inside) {
        byHand = true
        move(x1 - x0, y1 - y0, zoom)
        return
      }
      travel = max(travel, SLOP)
      take()
      anchor = null
      val d = under(x0, y0)
      lens.jump((lens.x - ln(zoom)).coerceIn(ln(least) - 1.0, ln(most) + 1.0))
      keep(d, x1, y1)
    }

    /** The person takes over from whatever was moving. */
    private fun take() {
      askedRel = null
      held = true
      byHand = true
      flung = false
    }

    /** The fingers have left at (x, y) with this speed, dp a second. */
    fun up(x: Double, y: Double, vx: Double, vy: Double, afterPinch: Boolean) {
      touching = false
      if (!inside) {
        if (abs(vx) > FLING) letGo(vx)
        return
      }
      if (travel < SLOP) return
      if (lens.x < ln(least) || lens.x > ln(most)) { // springs back round the point between the fingers
        hold(x, y)
        return
      }
      if (still || afterPinch || anchor != null || hypot(vx, vy) < FLING) return
      // The speed the picture had under the finger, so that nothing changes at the moment it leaves
      val d = under(x, y)
      val q = turnFor(d[0], d[1], d[2], rayAt(x + vx * SOON, y + vy * SOON))
      val turning = ((q[0] - yaw.x) / SOON).coerceIn(-360.0, 360.0)
      val rising = ((q[1] - tilt.x) / SOON).coerceIn(-360.0, 360.0)
      val (lo, hi) = ends()
      yaw.fling(yaw.x + turning * 0.24, turning, 34.0, 11.5)
      tilt.fling((tilt.x + rising * 0.24).coerceIn(lo, hi), rising, 34.0, 11.5)
      flung = true
    }

    fun tap(x: Double, y: Double) {
      if (caught) return
      main.post { if (!gone) onTap(mapOf<String, Any>("x" to round1(x), "y" to round1(y))) }
    }

    fun twice(x: Double, y: Double) {
      if (!inside) { goHome(); return }
      val closer = abs(lens.target - startLens) < AT_1X || lens.target < startLens
      take()
      held = closer // back at 1x it follows the panel again
      val to = if (closer) ln(min(max(2.0, 1.4 * exp(startLens)), most)) else startLens
      yaw.jump(yaw.x)
      tilt.jump(tilt.x)
      if (closer) hold(x, y) else anchor = null
      if (still) cut { lens.jump(to) } else lens.to(to)
    }

    /** Keeps what is at (x, y) there until the zoom has arrived. */
    private fun hold(x: Double, y: Double) {
      val d = under(x, y)
      anchor = Anchor(x, y, d[0], d[1], d[2])
    }

    private fun rayAt(x: Double, y: Double) = PanoView.ray(x - vw / 2, y - middleY(), focalNow(), rollNow())

    /** Where the eye is, from the place the picture was made from. On the photos alone, without a shape, or with "Remove animations", it stays there. */
    private fun lean(yaw: Double, tilt: Double): DoubleArray =
      if (still || mode == null || pano.spherical) DoubleArray(3) else pano.shape?.lean(yaw, tilt) ?: DoubleArray(3)

    /** What is at (x, y): its direction (rel, elevation) and distance from where the picture was made; 0 = only a direction. */
    private fun under(x: Double, y: Double): DoubleArray {
      val d = PanoView.direction(yaw.x, tilt.x, rayAt(x, y))
      val s = pano.shape?.takeIf { !pano.spherical } ?: return doubleArrayOf(d[0], d[1], 0.0)
      val p = s.hit(lean(yaw.x, tilt.x), RoomShape.unit(d[0], d[1])) ?: return doubleArrayOf(d[0], d[1], 0.0)
      val level = hypot(p[0], p[1])
      val rel = Math.toDegrees(atan2(p[0], p[1]))
      return doubleArrayOf(d[0] + OrientationTracker.angleDiff(rel, d[0]), Math.toDegrees(atan2(p[2], level)), hypot(level, p[2]))
    }

    /**
     * (yaw, tilt) that bring this place under [ray]. The eye moves with the look, and that moves the place again: each round is
     * at least twice as close, because the eye keeps away from everything.
     */
    private fun turnFor(rel: Double, elevation: Double, far: Double, ray: DoubleArray): DoubleArray {
      if (far <= 0) return PanoView.aim(rel, elevation, ray)
      val p = RoomShape.unit(rel, elevation)
      for (k in 0..2) p[k] *= far
      var q = doubleArrayOf(yaw.x, tilt.x)
      repeat(TURN_ROUNDS) {
        val c = lean(q[0], q[1])
        val x = p[0] - c[0]
        val y = p[1] - c[1]
        val to = rel + OrientationTracker.angleDiff(Math.toDegrees(atan2(x, y)), rel)
        q = PanoView.aim(to, Math.toDegrees(atan2(p[2] - c[2], hypot(x, y))), ray)
      }
      return q
    }

    private fun keep(what: DoubleArray, x: Double, y: Double) {
      val q = turnFor(what[0], what[1], what[2], rayAt(x, y))
      yaw.jump(q[0])
      tilt.jump(q[1])
    }

    // ---- standing inside

    /** The middle of what bars and panels leave free. */
    private fun middleY() = (insetTop.x + vh - insetBottom.x) / 2
    private fun zoomNow() = exp(PanoView.soft(lens.x, ln(least), ln(most), PanoView.ZOOM_GIVE))
    private fun focalNow() = focal1x.x * zoomNow()
    private fun rollNow() = rollTo + rollRest.x

    /**
     * How far up and down one may look, degrees. On the photos alone the upper end of the whole view, also behind the bars, stops at their last
     * row. On the shape the end of the free part goes a little past the pictures.
     */
    private fun edges(focal: Double = focalNow(), floored: Boolean = pano.floored, open: Double = opened.x): Pair<Double, Double> {
      if (pano.spherical) return photoEdges(focal, open.coerceIn(0.0, 1.0))
      val r = Math.toRadians(rollNow())
      val reach = (abs(cos(r)) * (vh - insetTop.x - insetBottom.x) + abs(sin(r)) * vw) / 2
      return PanoView.tilts(pano.topDeg, pano.heightDeg, Math.toDegrees(atan2(max(reach, 0.0), focal)), floored)
    }

    private fun photoEdges(focal: Double, open: Double): Pair<Double, Double> {
      val above = middleY()
      val below = vh - insetBottom.x - above
      val (up, down) = PanoView.reach(above, below, vw, rollNow())
      val top = pano.bandTop + (pano.lowTop - pano.bandTop) * open
      val (lo, hi) = PanoView.sphereTilts(top, pano.bandBottom, pano.plainDeg, open, up, down, focal)
      // What was asked for, a find under the very edge of the photos, comes out from under the bars
      val a = asked ?: return lo to hi
      val (over, under) = PanoView.reach(above - insetTop.x - CLEAR, below - CLEAR, vw, rollNow())
      return min(lo, a + Math.toDegrees(atan(under / focal))) to max(hi, a - Math.toDegrees(atan(over / focal)))
    }

    /** As level as the pictures of the turn allow, also in a room with a real floor. */
    private fun levelTilt(focal: Double) = edges(focal, false).let { 0.0.coerceIn(it.first, it.second) }

    /**
     * The same for the zoom that is on its way: closer up one gets further down, to a find on the floor. And the phone may point
     * further: then the way back starts where it really is again.
     */
    private fun ends(): Pair<Double, Double> {
      val (lo, hi) = edges(focal1x.target * exp(lens.target), open = opened.target)
      val e = phone?.takeIf { rolling }?.elevation ?: return lo to hi
      return min(lo, max(e, -85.0)) to max(hi, min(e, 85.0))
    }

    private fun tiltNow(): Double {
      val (lo, hi) = edges()
      return PanoView.soft(tilt.x, lo - pastDown.x, hi + pastUp.x, PanoView.TILT_GIVE)
    }

    /**
     * 1x: on the photos alone always as wide, whatever the panel does and however the phone is held. On the shape the seen band fills the
     * free height; that follows the panel, unless the person chose the view.
     */
    private fun fit() {
      if (!pano.open) return
      least = if (pano.spherical && !pano.lowUp) 1.0 else PanoView.ZOOM_OUT
      val wide = if (pano.spherical && pano.lowUp) 1.0 else 0.0
      if (wide != opened.target) { if (!placed) opened.jump(wide) else if (still) cut { opened.jump(wide) } else opened.to(wide) }
      if (!held || !placed) { fitTop = insetTop.target; fitBottom = insetBottom.target }
      val tilted = abs(OrientationTracker.angleDiff(rollNow(), 0.0)).let { min(it, 180 - it) }
      sideways = tilted > if (sideways) 40.0 else 50.0
      // the turn alone: never more than there are photos for from top to bottom, so 1x begins closer
      val closer = if (pano.spherical && pano.mostHigh > 0) (vh - insetBottom.target) / 2 / tan(Math.toRadians(min(pano.mostHigh, 170.0) / 2)) else 0.0
      val f = if (pano.spherical) max(PanoView.sphere1x(vw, vh), closer) else if (sideways) PanoView.focal1x(vh, vw, pano.heightDeg) else PanoView.focal1x(vw, vh - fitTop - fitBottom, pano.heightDeg)
      if (!placed || vw != fitW || vh != fitH) focal1x.jump(f) else if (f != focal1x.target) focal1x.to(f)
      fitW = vw
      fitH = vh
      most = PanoView.maxZoom(pano.ppd, f)
      if (closer > 0) least = max(least, min(1.0, closer / f))
      // An old picture of the turn is not as high as the screen: it begins so close that it fills it, and one can still go back to 1x
      val high = if (pano.spherical && !pano.lowUp && closer == 0.0) (pano.bandTop - pano.bandBottom - EDGE_ROOM).coerceIn(10.0, 170.0) else 0.0
      val begins = if (high == 0.0) 0.0 else ln(((vh - insetBottom.target) / 2 / tan(Math.toRadians(high / 2)) / f).coerceIn(1.0, most))
      if (begins != startLens) {
        val follows = abs(lens.target - startLens) < 1e-6
        startLens = begins
        if (follows) if (placed && !still) lens.to(begins) else lens.jump(begins)
      }
    }

    /** Nothing stays past its end when no finger holds it there. */
    private fun settle() {
      if (touching || !pano.open) return
      spaced?.takeIf { !inside }?.let { s -> // the ends of the good part are soft
        val back = s.nearest(yaw.target)
        if (abs(back - yaw.target) > 1e-6) yaw.to(back)
        val steep = pitch.target.coerceIn(SpaceView.PITCH_LEAST, SpaceView.PITCH_MOST)
        if (steep != pitch.target) pitch.to(steep)
      }
      val zoom = lens.target.coerceIn(ln(least), ln(most))
      if (zoom != lens.target) lens.to(zoom)
      if (anchor != null) return
      val (lo, hi) = ends()
      val to = (asked?.takeIf { pano.spherical && inside && !byHand && !rolling } ?: tilt.target).coerceIn(lo, hi)
      if (to != tilt.target) tilt.to(to)
    }

    /** The phone's movement since the last frame is added to whatever is on the screen; the horizon stays level. */
    private fun followPhone() {
      val n = if (motion.on) motion.now else null
      if (n == null || !inside) {
        phone = n
        if (rolling) {
          rolling = false
          byHand = true
          roll(0.0)
        }
        pastDown.to(0.0)
        pastUp.to(0.0)
        return
      }
      val was = phone?.takeIf { it.session == n.session }
      val zoom = zoomNow()
      val turned = (n.turn - (was?.turn ?: 0.0)) / zoom
      val lifted = (n.lift - (was?.lift ?: 0.0)) / zoom
      yaw.shift(turned)
      tilt.shift(lifted)
      anchor?.let { it.rel += turned; it.elevation += lifted }
      if (!rolling || was == null || was.flat && !n.flat || was.down && !n.down) roll(n.roll) else rollTo = n.roll
      rolling = true
      phone = n
      if (!pano.spherical) return
      val (lo, hi) = edges()
      pastDown.jump(max(0.0, lo - max(n.elevation, -PanoView.SPHERE_END)))
      pastUp.jump(max(0.0, min(n.elevation, PanoView.SPHERE_END) - hi))
    }

    /** From here on the roll is [to], and the picture gets there softly. */
    private fun roll(to: Double) {
      rollRest.start(OrientationTracker.angleDiff(rollNow(), to), 0.0)
      rollTo = to
    }

    private fun motionState() = when {
      !motion.on -> "off"
      phone?.paused == true -> "paused"
      phone?.flat == true -> "flat"
      else -> "on"
    }

    /** The first frame of a room: nothing moves to its place, it is there. */
    private fun begin() {
      fit()
      fly.jump(if (inside) 0.0 else 1.0)
      if (mode != null) { // not as the last room was left
        yaw.jump(if (inside) 0.0 else startYaw())
        lens.jump(startLens)
        val (lo, hi) = edges(focalNow(), false)
        tilt.jump(if (inside && pano.startMiddle.isFinite()) pano.startMiddle.coerceIn(lo, hi) else levelTilt(focalNow()))
        // The room settles into its place: a small step closer, and a small turn
        if (!inside && deep && !still) {
          distance.jump(homeDistance * COME_FROM)
          distance.to(homeDistance)
          yaw.jump(startYaw() - COME_TURN)
          yaw.to(startYaw())
        }
      } else if (spaced != null) yaw.jump(startYaw())
      val l = waiting ?: return
      if (l.cut || l.drag || still) {
        waiting = null
        turnTo(l, true)
      }
    }

    /** One finger, dp: the room follows it exactly. */
    private fun turn(dx: Double, dy: Double) {
      spaced?.let { s ->
        yaw.jump(yaw.x + s.turned(yaw.x, dx * TURN))
        pitch.jump((pitch.x + s.tipped(pitch.x, dy * TILT)).coerceIn(6.0, 86.0))
        return
      }
      yaw.jump(yaw.x + dx * TURN)
      pitch.jump((pitch.x + dy * TILT).coerceIn(6.0, 86.0))
    }

    /** The finger left at [vx] dp a second. */
    private fun letGo(vx: Double) {
      if (still) return
      var v = (vx * TURN).coerceIn(-500.0, 500.0)
      val s = spaced
      if (s != null) v = s.turned(yaw.x, v)
      yaw.fling(s?.flung(yaw.x, v * 0.24) ?: (yaw.x + v * 0.24), v, 34.0, 11.5)
    }

    /** Two fingers: [zoom] < 1 comes closer, dx and dy (dp) slide the room under them. */
    private fun move(dx: Double, dy: Double, zoom: Double) {
      if (model == null) return
      distance.jump((distance.x * zoom).coerceIn(min(NEAR, homeDistance), max(FAR, homeDistance)))
      val c = pose()
      val k = back() / c.focal
      val limit = frame.wide * 0.6
      val sideways = -dx * k
      val up = dy * k
      panX.jump((panX.x + cos(c.yaw) * sideways - sin(c.yaw) * sin(c.pitch) * up).coerceIn(-limit, limit))
      panY.jump((panY.x - sin(c.yaw) * sideways - cos(c.yaw) * sin(c.pitch) * up).coerceIn(-limit, limit))
      panZ.jump((panZ.x + cos(c.pitch) * up).coerceIn(-1.5, 1.5))
    }

    fun show(next: RoomModel?, picture: PanoBox.Ready?, opening: Int) {
      model = next
      this.opening = opening
      pano.show(picture)
      if (picture != null && program != null) makePano()
      last.drop()
      cuts.clear()
      cutFrom = 0L
      swap = null
      bridge = false
      anchor = null
      flung = false
      held = false
      byHand = false
      asked = null
      askedRel = null
      pastDown.jump(0.0)
      pastUp.jump(0.0)
      lastLook = ""
      uploaded = false
      sortedFor = null
      drawCount = 0
      told = null
      placed = false
      lastSent = ""
      listOf(panX, panY, panZ).forEach { it.jump(0.0) }
      if (next == null) return
      pace()
      framed = null
      spaced = null
      var reach = 0.0
      for (i in 0 until next.count) {
        val dx = next.xyz[i * 3] - next.eye[0]
        val dy = next.xyz[i * 3 + 1] - next.eye[1]
        val dz = next.xyz[i * 3 + 2] - next.eye[2]
        reach = max(reach, sqrt((dx * dx + dy * dy + dz * dz).toDouble()))
      }
      // the box reaches further than the discs on it
      if (picture != null) reach = max(reach, sqrt((0..2).sumOf { max(next.hi[it] - next.eye[it], next.eye[it] - next.lo[it]).toDouble().pow(2) }))
      frame = Frame(DoubleArray(3) { next.centre[it].toDouble() }, next.fit, (next.hi[0] - next.lo[0]).toDouble(), reach)
      settleMarks()
    }

    fun lay(floor: PanoBox.Floor?, next: PanoBox.Ready?, opening: Int) {
      if (opening != this.opening) return
      if (next != null && (pano.open || pano.waits) && !pano.shows(next.source.sphere)) swap = next // its floor is in it
      else {
        floor?.let { pano.lay(it) }
        next?.space?.let { pano.lay(it) } // the photos are the same: only the room from above is new
      }
    }

    /** The new pictures take the place of the old ones, never beside them: together they would be too much for the graphics memory. The look stays. */
    private fun trade(w: Int, h: Int, m: RoomModel, nowNs: Long) {
      val next = swap ?: return
      if (placed && !pano.up) return // the first ones are still on their way
      swap = null
      if (placed) {
        wipe(w, h)
        paint(w, h, m, pose())
        last.keep(w, h)
        cutFrom = nowNs
        bridge = true
      }
      pano.show(next)
      settleMarks() // things have other places in it
    }

    /** The camera and the marks go with what is really drawn: the shape can turn out to be too much for this phone. */
    private fun settleFrame(m: RoomModel) {
      val s = pano.shape
      val v = pano.space
      if (s === framed && v === spaced) return
      framed = s
      if (v !== spaced) {
        spaced = v
        if (v != null) return settleSpace(m, v)
      }
      steep(s != null)
      if (s != null) {
        val lo = DoubleArray(3) { m.eye[it] + s.lo[it] }
        val hi = DoubleArray(3) { m.eye[it] + s.hi[it] }
        val reach = sqrt((0..2).sumOf { max(hi[it] - m.eye[it], m.eye[it] - lo[it]).pow(2) })
        val centre = doubleArrayOf(m.eye[0] + s.middleX, m.eye[1] + s.middleY, m.eye[2] + s.aim)
        frame = Frame(centre, s.fit(homeYaw, homeTilt()), hi[0] - lo[0], reach)
        settleMarks()
        return
      }
      // the assumed box: as the room was opened, the same rules as in RoomFiles.model
      val reach = sqrt((0..2).sumOf { max(m.hi[it] - m.eye[it], m.eye[it] - m.lo[it]).toDouble().pow(2) })
      frame = Frame(DoubleArray(3) { m.centre[it].toDouble() }, m.fit, (m.hi[0] - m.lo[0]).toDouble(), reach)
      settleMarks()
    }

    /** The room made of the photos stands round the same eye. The look goes to where it may be, at once: that is under a fade, or nobody has seen the room yet. */
    private fun settleSpace(m: RoomModel, v: SpaceView) {
      deep = true
      frame = Frame(DoubleArray(3) { m.eye[it] + v.middle[it] }, v.fit(startYaw(), homeTilt()), v.wide, v.reach)
      pitch.jump(homeTilt())
      if (placed && !inside) yaw.jump(yaw.x + OrientationTracker.angleDiff(if (byHand) v.nearest(yaw.x) else aboveYaw(), yaw.x))
      settleMarks()
    }

    /** The room from above has come while this one is open: under a fade when one sees the shape that it takes the place of. */
    private fun takeSpace(m: RoomModel) {
      if (!pano.spaceCame) return
      if (!placed || inside && fly.x <= 0.0) { pano.take(); settleFrame(m) } else cut { pano.take(); settleFrame(m) }
    }

    /** One looks steeper into a real shape than at the box: the floor shows, and an upright screen is filled. */
    private fun steep(on: Boolean) {
      if (on == deep) return
      deep = on
      pitch.toOrJump(homeTilt(), placed)
    }

    private fun homeTilt() = if (spaced != null) SpaceView.PITCH else if (deep) max(homePitch, RoomShape.PITCH) else homePitch

    /** A mark lies on the surface, in the direction it has from where the picture was made. */
    private fun settleMarks() {
      val m = model
      val s = framed
      for (k in markers) {
        k.on = null
        k.spot = null
        k.seenFrom = null
        if (m == null) continue
        val from = direction(k, m)
        val to = pano.moved(from[0], from[1]) // JS keeps the place in the old band
        k.spot = spaced?.place(to[0], to[1])
        k.on = if (k.spot != null) k.spot?.at else if (s != null) s.place(to[0], to[1]) else if (to[0] == from[0] && to[1] == from[1]) null else RoomShape.unit(to[0], to[1]).also { p -> for (e in 0..2) p[e] *= from[2] }
      }
    }

    /** Where JS has a mark: rel, elevation, and how far from the eye. */
    private fun direction(k: Mark, m: RoomModel): DoubleArray {
      val x = k.at.x - m.eye[0]
      val y = k.at.y - m.eye[1]
      val z = k.at.z - m.eye[2]
      return doubleArrayOf(Math.toDegrees(atan2(x, y)), Math.toDegrees(atan2(z, hypot(x, y))), sqrt(x * x + y * y + z * z))
    }

    /** A look at a find goes where the pictures show it; any other look stays as asked. */
    private fun shown(l: Look): Look {
      val m = model ?: return l
      if (l.rel == null || l.elevation == null || l.drag) return l
      markers.firstOrNull { k -> direction(k, m).let { abs(OrientationTracker.angleDiff(it[0], l.rel)) < 0.3 && abs(it[1] - l.elevation) < 0.3 } } ?: return l
      val to = pano.moved(l.rel, l.elevation)
      return Look(to[0], to[1], l.zoom, l.cut, l.drag)
    }

    /** Marks behind something, or on a wall that is left out, step back: they are still there, and still to be tapped. */
    private fun dimMarks(m: RoomModel, c: PanoBox.Camera) {
      val s = framed
      val from = DoubleArray(3) { c.p[it] - m.eye[it] }
      for (k in markers) {
        val on = k.on
        val spot = k.spot
        val v = spaced
        if (v != null && spot != null) {
          k.clear.to(if (k.at.id == chosen || c.above < PanoBox.STAYS || !behind(k, v, spot, from)) 1.0 else BEHIND)
          continue
        }
        k.clear.to(when {
          s == null || on == null || k.at.id == chosen -> 1.0
          pano.spherical && c.above < PanoBox.STAYS -> 1.0 // a mark stands on what the photo shows: nothing is in front of it
          s.hides(on, from, if (c.above > 0.5) s.cut else 1e3) || c.above > 0.5 && s.turnedAway(on, from) -> BEHIND
          else -> 1.0
        })
      }
    }

    private fun behind(k: Mark, v: SpaceView, spot: SpaceView.Spot, from: DoubleArray): Boolean {
      val was = k.seenFrom
      // while it moves now and then, and once more where it has come to rest
      val least = if (springs.any { it.moving }) LOOK_AGAIN else 1e-6
      if (was == null || (0..2).any { abs(was[it] - from[it]) > least }) {
        k.hidden = v.hides(spot, from, pano.gone(from) ?: return false)
        k.seenFrom = from.copyOf()
      }
      return k.hidden
    }

    /** All the pixels of the screen for the sharp picture; discs are soft anyway. */
    private fun pace() {
      surface.setQuality(if (pano.open) ALL_PIXELS else if (few) PX_PER_DP_SLOW else PX_PER_DP)
      surface.setMinFrame(if (pano.open) MIN_FRAME_SHARP_NS else MIN_FRAME_NS)
    }

    // ---- camera (handoff logic, pose())

    private fun back() = 15.2 * frame.fit * distance.x

    private fun smooth(v: Double): Double {
      val x = v.coerceIn(0.0, 1.0)
      return x * x * x * (x * (x * 6 - 15) + 10)
    }

    private fun pose(): PanoBox.Camera {
      val m = model
      val unit = width / density / 393.0
      val az = Math.toRadians(yaw.x)
      val el = Math.toRadians(pitch.x)
      // The middle of the room as it is drawn, not of its plan, is in the middle of what is free
      val cy = (if (centreY.x >= 0) centreY.x else vh * 0.42) + (spaced?.let { s -> s.frame(yaw.x, pitch.x, back()).let { (it[2] + it[3]) / 2 * 880 * unit } }
        ?: framed?.let { s -> s.frame(yaw.x, pitch.x, back()).let { (it[2] + it[3]) / 2 * 880 * unit } } ?: 0.0)
      fun camera(p: DoubleArray, yaw: Double, pitch: Double, focal: Double, cy: Double, above: Double, roll: Double = 0.0) =
        PanoBox.Camera(p, yaw, pitch, roll, focal, cy, vw, vh, above)
      if (m == null) return camera(DoubleArray(3), az, -el, 880 * unit, cy, 1.0)
      val d = back()
      val out = doubleArrayOf(
        frame.centre[0] + panX.x - sin(az) * cos(el) * d,
        frame.centre[1] + panY.x - cos(az) * cos(el) * d,
        frame.centre[2] + panZ.x + sin(el) * d,
      )
      val t = (if (mode == null) outside else fly).x.coerceIn(0.0, 1.0)
      if (t >= 1.0) return camera(out, az, -el, 880 * unit, cy, 1.0)
      val go = ((t - PanoBox.STAYS) / (1 - PanoBox.STAYS)).coerceIn(0.0, 1.0).pow(1.5)
      val from = lean(yaw.x, tiltNow())
      val p = DoubleArray(3) { val e = m.eye[it] + from[it]; e + (out[it] - e) * go }
      val f1 = 880 * unit
      if (mode != null) {
        // The same way up and back, and the direction stays: only the height of the look and the lens change
        val up = Math.toRadians(tiltNow())
        val f = focalNow()
        val mid = middleY()
        return camera(
          p, az, up + (-el - up) * smooth(t * 2), exp(ln(f) + (ln(f1) - ln(f)) * go), mid + (cy - mid) * smooth(t), t,
          Math.toRadians(rollNow()) * (1 - smooth(t * 2)),
        )
      }
      // standing in the room at 0, out of it at 1: step back late, turn early
      val y0 = Math.toRadians(look.yaw)
      val turn = atan2(sin(az - y0), cos(az - y0))
      val f0 = max(100.0, look.focalDp ?: (500 * unit))
      return camera(
        p, y0 + turn * smooth(t * 3.4), Math.toRadians(look.pitch).let { it + (-el - it) * smooth(t * 2) },
        exp(ln(f0) + (ln(f1) - ln(f0)) * go), vh / 2 + (cy - vh / 2) * t, t,
      )
    }

    // ---- GL

    override fun onGlCreated() {
      program = GlProgram(ROOM_VERT, ROOM_FRAG)
      val a = IntArray(1)
      GLES30.glGenVertexArrays(1, a, 0); vao = a[0]
      GLES30.glGenTextures(1, a, 0); texture = a[0]
      GLES30.glGenBuffers(1, a, 0); buffer = a[0]
      uploaded = false
      sortedFor = null
      drawCount = 0
      lastNs = 0L
      tried = false
      if (pano.waits) makePano()
      if (model != null) pace()
    }

    /** What the sharp picture needs, only once there is one: most rooms of the introduction have none. */
    private fun makePano() {
      if (tried) return
      tried = true
      try {
        pano.created()
        signs.created()
        last.created()
      } catch (e: Throwable) { // incl. OutOfMemoryError: this phone gets the discs
        Log.w(TAG, "no sharp pictures here: ${e.message}")
        pano.gone()
        signs.gone()
        last.gone()
        cutFrom = 0L
        if (mode != null) fly.jump(1.0)
      }
    }

    override fun onGlGone() {
      pano.gone()
      signs.gone()
      last.gone()
      tried = false
      cutFrom = 0L
      program = null
      uploaded = false
      drawCount = 0
      sortedFor = null
    }

    override fun onGlFailed(message: String) {
      main.post {
        glFailed = true
        tell("error", CANT_DRAW, "none")
      }
    }

    private fun upload(m: RoomModel) {
      val size = IntArray(1)
      GLES30.glGetIntegerv(GLES30.GL_MAX_TEXTURE_SIZE, size, 0)
      if (m.texH > size[0]) error("room picture too tall")
      GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
      m.pixels.position(0)
      GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, m.texW, m.texH, 0,
        GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, m.pixels)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST)
      uploaded = true
    }

    /** Back to front for the way we look, on the worker. The room keeps its last order until the new one is ready. */
    private fun sortFor(m: RoomModel, c: PanoBox.Camera) {
      val dir = doubleArrayOf(sin(c.yaw) * cos(c.pitch), cos(c.yaw) * cos(c.pitch), sin(c.pitch))
      val was = sortedFor
      if (sorting || was != null && abs(was[0] - dir[0]) + abs(was[1] - dir[1]) + abs(was[2] - dir[2]) < 0.02) return
      sorting = true
      // Sample discs are stored in random order, so the first part of them is an even, thinner room.
      val n = if (few) min(m.count, FEW_DISCS) else m.count
      val out = order?.takeIf { it.capacity() >= n }
        ?: ByteBuffer.allocateDirect(n * 4).order(ByteOrder.nativeOrder()).asIntBuffer().also { order = it }
      val started = runCatching {
        worker.execute {
          val ok = runCatching { sortDiscs(m.xyz, n, dir, out) }.isSuccess
          surface.queue {
            sorting = false
            if (!ok || model !== m || program == null) return@queue
            out.position(0)
            GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, buffer)
            GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, n * 4, out, GLES30.GL_DYNAMIC_DRAW)
            sortedFor = dir
            drawCount = n
          }
        }
      }.isSuccess
      if (!started) sorting = false // the view is being destroyed
    }

    override fun onGlFrame(w: Int, h: Int, nowNs: Long): Boolean {
      val dt = if (lastNs == 0L) 0.016 else ((nowNs - lastNs) / 1e9).coerceIn(0.0, 0.1)
      lastNs = nowNs
      val m = model
      val p = program
      val canDraw = m != null && p != null && width > 0 && height > 0
      var loading = false
      if (m != null && canDraw) {
        trade(w, h, m, nowNs)
        if (pano.open) {
          try {
            loading = pano.step(nowNs, if (still) CUT_MS else FADE_MS, if (inside) tilt.target < LOOKS_DOWN else spaced != null, still)
            takeSpace(m)
          } catch (e: Throwable) { // not even the small picture: discs
            Log.w(TAG, "no sharp picture: ${e.javaClass.simpleName}")
            pano.show(null)
            if (mode != null) fly.jump(1.0)
            pace()
          }
        }
        settleFrame(m)
        if (!placed && (!pano.open || pano.up)) begin()
        if (cuts.isNotEmpty()) {
          if (pano.open) { // what is on the screen now, to fade out over what comes
            wipe(w, h)
            paint(w, h, m, pose())
            if (cutFrom != 0L) last.draw(cutLeft(nowNs)) // a cut while the last one still fades
            last.keep(w, h)
            cutFrom = nowNs
          }
          val all = cuts.toList()
          cuts.clear()
          all.forEach { it() }
        }
        followPhone()
        fit()
        settle()
        rings.to(if (inside && zoomNow() >= if (rings.target > 0) RING_FROM - 0.06 else RING_FROM) 1.0 else 0.0)
      }
      // coverage hides what wasn't checked in the normal view, and colours it in the other one
      mask.to(if (hasCoverage) 1.0 - layer.target else 0.0)
      for (s in springs) if (still) s.jump(s.target) else s.step(dt)
      for (k in markers) {
        k.grow.to(if (k.at.id == chosen) GROWN else 1.0)
        if (still) k.grow.jump(k.grow.target) else k.grow.step(dt)
        if (still) k.clear.jump(k.clear.target) else k.clear.step(dt)
      }
      anchor?.let {
        if (inside) keep(doubleArrayOf(it.rel, it.elevation, it.far), it.x, it.y)
        if (!lens.moving && !focal1x.moving) anchor = null
      }

      wipe(w, h)
      if (m == null || p == null || !canDraw) { lastNs = 0L; return false }
      val c = pose()
      var drawn = false
      if (pano.open) {
        dimMarks(m, c)
        paint(w, h, m, c)
        drawn = pano.up
      } else {
        if (!uploaded) upload(m)
        sortFor(m, c)
        if (drawCount > 0) {
          draw(p, m, c)
          drawn = true
        }
      }
      if (bridge) { if (pano.open && !pano.up && cutFrom != 0L) cutFrom = nowNs else bridge = false }
      if (cutFrom != 0L) {
        val left = cutLeft(nowNs)
        if (left > 0) last.draw(left) else { last.drop(); cutFrom = 0L }
      }
      if (drawn) {
        val sharp = pano.state
        val real = spaced != null && pano.space != null || framed != null && pano.shape != null
        if (told != "$sharp $real") {
          told = "$sharp $real"
          val mine = opening
          main.post { if (mine == this@GlintRoomView.opening) tell("ready", null, sharp, real) }
        }
        if (!placed) {
          placed = true
          waiting?.let { waiting = null; lookAt(it) }
        }
      }
      report(c, nowNs)
      keepUp(loading)
      // The shape was given up in this very frame: once more, with the camera and the marks of the box
      val busy = loading || pano.shape !== framed || pano.space !== spaced || pano.fading || cutFrom != 0L || cuts.isNotEmpty() || phone?.moving == true || springs.any { it.moving } || markers.any { it.grow.moving || it.clear.moving }
      if (!busy) lastNs = 0L
      return busy
    }

    /** How much of the picture before the cut is still there, 1..0. */
    private fun cutLeft(nowNs: Long) = (1 - (nowNs - cutFrom) / 1e6 / CUT_MS).coerceIn(0.0, 1.0)

    private fun wipe(w: Int, h: Int) {
      GLES30.glViewport(0, 0, w, h)
      GLES30.glClearColor(0f, 0f, 0f, 0f)
      GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
    }

    /** Fewer pixels, or fewer discs, when the phone is too slow. */
    private fun keepUp(loading: Boolean) {
      if (!pano.open) {
        if (!few && surface.frameMs > SLOW_MS) {
          few = true
          sortedFor = null
          surface.lowerQuality(PX_PER_DP_SLOW)
        }
        return
      }
      if (loading) { surface.forgetTiming(); return } // sending the picture to the chip costs time only once
      val mean = surface.meanMs
      if (mean <= SLOW_SHARP_MS || mean <= 1.4 * surface.paceMs()) return // a 60 Hz screen is not a slow phone
      val now = surface.quality()
      if (now > PX_PER_DP_SLOW) surface.setQuality(max(PX_PER_DP_SLOW, now * 0.8f))
    }

    /** The sharp picture with its marks. */
    private fun paint(w: Int, h: Int, m: RoomModel, c: PanoBox.Camera) {
      pano.draw(w, h, m, c, rim(), layer.x.coerceIn(0.0, 1.0), mask.x.coerceIn(0.0, 1.0), 1.0 - dim.x.coerceIn(0.0, 1.0), coverage, reveal.x.coerceIn(0.0, 1.0))
      if (!pano.up || markers.none { it.look != null }) return
      signs.begin(c.vw, c.vh)
      // The first in the list lies on top, as in JS, and the chosen one over all
      for (i in markers.indices.reversed()) if (markers[i].at.id != chosen) sign(markers[i], c)
      markers.firstOrNull { it.at.id == chosen }?.let { sign(it, c) }
      signs.end()
    }

    private fun sign(k: Mark, c: PanoBox.Camera) {
      val look = k.look ?: return
      val at = onScreen(k, c)
      if (at[2] <= 0.1) return
      signs.draw(look, at[0], at[1], k.grow.x, reveal.x.coerceIn(0.0, 1.0) * k.clear.x.coerceIn(0.0, 1.0), rings.x)
    }

    /** How far the room has appeared, metres from where the person stood. */
    private fun rim() = if (reveal.x > 0.999) 40.0 else max(0.0, reveal.x) * (frame.reach + 1.4)

    private fun draw(p: GlProgram, m: RoomModel, c: PanoBox.Camera) {
      p.use()
      GLES30.glBindVertexArray(vao)
      GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, buffer)
      GLES30.glEnableVertexAttribArray(0)
      GLES30.glVertexAttribIPointer(0, 1, GLES30.GL_UNSIGNED_INT, 0, 0)
      GLES30.glVertexAttribDivisor(0, 1)
      GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
      GLES30.glUniform1i(p.at("D"), 0)
      GLES30.glUniform3fv(p.at("Lo3"), 1, m.lo, 0)
      GLES30.glUniform3fv(p.at("Hi3"), 1, m.hi, 0)
      GLES30.glUniform3fv(p.at("Rc"), 1, m.eye, 0)
      p.set("P0", c.p[0], c.p[1], c.p[2])
      p.set("Yp", c.yaw, c.pitch)
      p.set("Vw", width / density, height / density)
      p.set("Fo", c.focal)
      p.set("Cy", c.cy)
      p.set("Rv", rim())
      // fewer discs have to be bigger to cover the same walls, and a bit more because they are spread by chance
      p.set("Sz", if (drawCount < m.count) 1.2 * sqrt(m.count.toDouble() / drawCount) else 1.0)
      p.set("Ex", m.lift)
      p.set("Ly", layer.x.coerceIn(0.0, 1.0))
      p.set("Cu", mask.x.coerceIn(0.0, 1.0))
      p.set("Op", 1.0 - dim.x.coerceIn(0.0, 1.0))
      p.set("Cv", coverage)
      GLES30.glEnable(GLES30.GL_BLEND)
      GLES30.glBlendFunc(GLES30.GL_ONE, GLES30.GL_ONE_MINUS_SRC_ALPHA)
      GLES30.glDrawArraysInstanced(GLES30.GL_TRIANGLE_STRIP, 0, 4, drawCount)
      GLES30.glDisable(GLES30.GL_BLEND)
    }

    // ---- what JS hears

    /** Where a place of the room is on the screen: x and y in dp, and how far in front of us in metres. */
    private fun onScreen(k: Mark, c: PanoBox.Camera): DoubleArray {
      val on = k.on
      val eye = model?.eye
      val x0 = (if (on != null && eye != null) eye[0] + on[0] else k.at.x) - c.p[0]
      val y0 = (if (on != null && eye != null) eye[1] + on[1] else k.at.y) - c.p[1]
      val z0 = (if (on != null && eye != null) eye[2] + on[2] else k.at.z) - c.p[2]
      val x = x0 * cos(c.yaw) - y0 * sin(c.yaw)
      val flat = x0 * sin(c.yaw) + y0 * cos(c.yaw)
      val depth = flat * cos(c.pitch) + z0 * sin(c.pitch)
      val up = -flat * sin(c.pitch) + z0 * cos(c.pitch)
      val near = max(depth, 0.05)
      return doubleArrayOf(
        c.vw / 2 + (x * cos(c.roll) - up * sin(c.roll)) / near * c.focal,
        c.cy - (x * sin(c.roll) + up * cos(c.roll)) / near * c.focal,
        depth,
      )
    }

    /** Where the markers are, how the room is turned and how we stand in it: when it changed, at most 30 times a second. */
    private fun report(c: PanoBox.Camera, nowNs: Long) {
      if (nowNs - lastSentNs < SEND_NS) {
        if (!sendLater) {
          sendLater = true
          // the last position always arrives, also when the room stops right now
          surface.later(SEND_NS / 1_000_000) {
            sendLater = false
            if (model != null && width > 0 && height > 0) report(pose(), System.nanoTime())
          }
        }
        return
      }
      val points = markers.map { k ->
        val (sx, sy, depth) = onScreen(k, c)
        mapOf<String, Any>(
          "id" to k.at.id, "x" to round1(sx), "y" to round1(sy), "depth" to round1(depth),
          "visible" to (depth > 0.1 && sx in 0.0..c.vw && sy in 0.0..c.vh),
        )
      }
      val data = mapOf<String, Any>(
        "points" to points, "yaw" to round1(OrientationTracker.angleDiff(yaw.x, 0.0)), "pitch" to round1(pitch.x),
        "distance" to Math.round(distance.x * 1000) / 1000.0,
      )
      val text = data.toString()
      if (text != lastSent) {
        lastSent = text
        lastSentNs = nowNs
        main.post { if (!gone) onProject(data) }
      }
      if (mode == null || !placed) return
      val stance = stance()
      val words = stance.toString()
      if (words == lastLook) return
      lastLook = words
      lastSentNs = nowNs
      main.post { if (!gone) onLook(stance) }
    }

    /** For onLook. From above, elevation, across and zoom are those of the view inside that one would come back to. */
    private fun stance(): Map<String, Any> = mapOf(
      "rel" to round1(OrientationTracker.angleDiff(yaw.x, 0.0)),
      "elevation" to round1(tiltNow()),
      "across" to round1(if (pano.open) Math.toDegrees(2 * atan(vw / 2 / focalNow())) else PanoView.ACROSS_MAX),
      "zoom" to if (pano.open) round2(zoomNow()) else 1.0,
      "maxZoom" to if (pano.open) round2(most) else 1.0,
      "dark" to round2(dark()),
      "moving" to (touching && travel >= SLOP || cutFrom != 0L || phone?.moving == true ||
        listOf(yaw, tilt, lens, focal1x, fly, pitch, distance, panX, panY, panZ, rollRest).any { it.moving }),
      "motion" to motionState(),
      "roll" to Math.round(OrientationTracker.angleDiff(rollNow(), 0.0)).toDouble(),
      "byHand" to byHand,
    )

    /** How much of the free part nobody saw, 0..1. */
    private fun dark(): Double {
      if (!inside || fly.x > 0.5) return 0.0
      val top = insetTop.x
      val tall = vh - insetBottom.x - top
      if (tall < 20) return 0.0
      val up = tiltNow()
      val s = pano.shape?.takeIf { !pano.spherical }
      val from = lean(yaw.x, up)
      var n = 0
      for (i in 0 until DARK_GRID) for (j in 0 until DARK_GRID) {
        val d = PanoView.direction(yaw.x, up, rayAt((i + 0.5) / DARK_GRID * vw, top + (j + 0.5) / DARK_GRID * tall))
        // The eye leans a little, so what it looks at lies in another direction from where the picture was made
        val p = s?.let { val w = RoomShape.unit(d[0], d[1]); val r = it.far(d[0], d[1]); DoubleArray(3) { k -> from[k] + w[k] * r } }
        val rel = if (p == null) d[0] else Math.toDegrees(atan2(p[0], p[1]))
        val elevation = if (p == null) d[1] else Math.toDegrees(atan2(p[2], hypot(p[0], p[1])))
        if (!pano.saw(rel, elevation)) n++
      }
      return n.toDouble() / (DARK_GRID * DARK_GRID)
    }

    private fun round2(v: Double) = Math.round(v * 100) / 100.0
    private fun round1(v: Double) = Math.round(v * 10) / 10.0
  }

  companion object {
    private const val TAG = "GLINT_ROOM"
    private const val YAW = -34.0
    private const val PITCH = 33.0
    private const val DISTANCE = 1.1
    /** pinch limits */
    private const val NEAR = 0.42
    private const val FAR = 1.35
    /** degrees for each dp of finger */
    private const val TURN = 0.42
    private const val TILT = 0.28
    private const val PX_PER_DP = 2f
    private const val PX_PER_DP_SLOW = 1.5f
    /** Just over 90 frames a second at most: 60 on 60 and 120 Hz screens, 90 on 90 Hz. */
    private const val MIN_FRAME_NS = 10_000_000L
    /** Slower than about 42 frames a second. */
    private const val SLOW_MS = 24.0
    private const val FEW_DISCS = 60_000
    private const val SEND_NS = 33_000_000L
    /** Props of one update of JS arrive within this. */
    private const val TOGETHER_NS = 100_000_000L

    // ---- the sharp picture
    private const val INSIDE = "inside"
    private const val ABOVE = "above"
    private const val CANT_DRAW = "The 3D room can't be drawn on this phone"
    /** More than any screen has: every pixel is drawn. */
    private const val ALL_PIXELS = 100f
    /** Up to 120 frames a second. */
    private const val MIN_FRAME_SHARP_NS = 8_000_000L
    private const val SLOW_SHARP_MS = 12.0
    /** The sharp picture over the small one, and a cut over the last picture. */
    private const val FADE_MS = 200.0
    private const val CUT_MS = 90.0
    /** dp a finger moves before the picture goes with it: less is a tap. */
    private const val SLOP = 3.0
    /** dp that a place that was asked for keeps from the bars and the ends of the view. */
    private const val CLEAR = 40.0
    /** Degrees: below this one looks at the floor. */
    private const val LOOKS_DOWN = -45.0
    /** dp a second: slower is not a fling */
    private const val FLING = 40.0
    private const val SOON = 0.008
    private const val PINCH_END_MS = 120L
    /** ln(zoom): this close to 1x counts as 1x */
    private const val AT_1X = 0.05
    /** Discs become rings from this zoom, so that the thing itself is free. */
    private const val RING_FROM = 1.5
    private const val GROWN = 1.3
    /** What is left of a mark behind something. */
    private const val BEHIND = 0.32
    /** A real shape opens a little further away, and turned by so many degrees. */
    private const val COME_FROM = 1.14
    private const val COME_TURN = 14.0
    /** Metres the eye from above moves before it is asked again what stands before a find. */
    private const val LOOK_AGAIN = 0.05
    /** Degrees that an old picture of the turn keeps past the upper and the lower end of the view, both together. */
    private const val EDGE_ROOM = 1.0
    /** Rounds of [Room.turnFor]: after 8 less than a hundredth of a degree is left. */
    private const val TURN_ROUNDS = 8
    private const val DARK_GRID = 8

    /** Counting sort on 16 bits of depth, farthest first. */
    private fun sortDiscs(xyz: FloatArray, n: Int, dir: DoubleArray, out: IntBuffer) {
      val dx = dir[0].toFloat()
      val dy = dir[1].toFloat()
      val dz = dir[2].toFloat()
      val depth = FloatArray(n)
      var lo = Float.MAX_VALUE
      var hi = -Float.MAX_VALUE
      for (i in 0 until n) {
        val q = xyz[i * 3] * dx + xyz[i * 3 + 1] * dy + xyz[i * 3 + 2] * dz
        depth[i] = q
        if (q < lo) lo = q
        if (q > hi) hi = q
      }
      val s = 65534f / max(hi - lo, 1e-6f)
      val first = IntArray(65537)
      for (i in 0 until n) {
        val key = ((hi - depth[i]) * s).toInt().coerceIn(0, 65535)
        depth[i] = key.toFloat() // exact up to 2^24
        first[key + 1]++
      }
      for (i in 1..65536) first[i] += first[i - 1]
      val sorted = IntArray(n)
      for (i in 0 until n) sorted[first[depth[i].toInt()]++] = i
      out.clear()
      out.put(sorted)
    }
  }
}

/**
 * Names follow the handoff shader. Changes: the screen size is a uniform; "checked well" (Ly) is coloured by the
 * coverage JS passes, not by fixed places of the sample room; the prototype's night view and "not seen" patch are left out.
 * Cv[0] is the direction the scan started in (+y), clockwise.
 */
internal const val ROOM_VERT = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D D;uniform vec3 Lo3,Hi3,P0,Rc;uniform vec2 Yp,Vw;uniform float Fo,Cy,Rv,Sz,Ex,Ly,Cu,Cv[72];
layout(location=0) in uint I;out vec4 vC;out vec2 vP;
const float TAU=6.2831853;float h(float n){return fract(sin(n*12.9898)*43758.5453);}
vec3 g(int i){return texelFetch(D,ivec2(i%768,i/768),0).rgb*255.;}
void main(){int i=int(I)*4;vec3 a=g(i),b=g(i+1),c=g(i+2),d=g(i+3);vec3 w=mix(Lo3,Hi3,(a*256.+b)/65535.);
 vec3 col=pow(c/255.,vec3(Ex));vec2 o=d.xy/255.*2.-1.;vec3 n=vec3(o,1.-abs(o.x)-abs(o.y));
 if(n.z<0.)n.xy=(1.-abs(n.yx))*vec2(n.x<0.?-1.:1.,n.y<0.?-1.:1.);n=normalize(n);
 float bz=floor(d.z+.5),wd=floor(bz/32.),s=.005*pow(1.11,bz-wd*32.)*Sz,rnd=h(float(I)*.0137),al=1.;
 float x=fract(atan(w.x-Rc.x,w.y-Rc.y)/TAU+1.)*72.,cv=Cv[int(floor(x))%72];al*=mix(1.,smoothstep(.2,.9,cv),Cu);
 float f=1.-smoothstep(Rv-.9,Rv,length(w-Rc)+rnd*.5),fr=smoothstep(0.,.5,f)*(1.-smoothstep(.5,1.,f))*step(Rv,30.);
 al*=smoothstep(0.,.25,f);w+=n*fr*.10+vec3(0,0,fr*.12*rnd);s*=1.+fr*.8;col=mix(col,vec3(.18,.95,.56),clamp(fr*1.4,0.,1.)*.85);
 float L=dot(col,vec3(.3,.6,.1));col=mix(col,mix(vec3(1.,.60,.18),vec3(.15,.80,.49),smoothstep(.52,.86,cv))*(.16+L*1.25),Ly);
 vec3 v=w-P0;float ca=cos(Yp.x),sa=sin(Yp.x),cb=cos(Yp.y),sb=sin(Yp.y);
 vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);
 vec3 fn=wd<.5?n:wd<1.5?vec3(1,0,0):wd<2.5?vec3(-1,0,0):wd<3.5?vec3(0,1,0):vec3(0,-1,0);
 al*=smoothstep(-.02,.10,dot(fn,-normalize(v)));
 if(q.y<.12||al<.01){vC=vec4(0);vP=vec2(9);gl_Position=vec4(2,2,2,1);return;}
 vec3 t=normalize(abs(n.z)<.9?cross(n,vec3(0,0,1)):cross(n,vec3(1,0,0))),bt=cross(n,t);
 vec2 k=vec2(gl_VertexID&1,(gl_VertexID>>1)&1)*2.-1.;vec3 e=(t*k.x+bt*k.y)*s*2.1;
 e=vec3(e.x*ca-e.y*sa,e.x*sa+e.y*ca,e.z);e=vec3(e.x,e.y*cb+e.z*sb,-e.y*sb+e.z*cb);
 vec3 p=q+e;p.y=max(p.y,.08);vec2 cx=vec2(Vw.x*.5,Cy),sp=cx+vec2(p.x,-p.z)/p.y*Fo,cp=cx+vec2(q.x,-q.z)/q.y*Fo;
 if(length(sp-cp)<.7)sp=cp+k*.7;
 vP=k*2.1;vC=vec4(col,al);gl_Position=vec4(sp.x/Vw.x*2.-1.,1.-sp.y/Vw.y*2.,0.,1.);}"""

internal const val ROOM_FRAG = """#version 300 es
precision highp float;precision highp int;
in vec4 vC;in vec2 vP;uniform float Op;out vec4 O;
void main(){float r=dot(vP,vP);if(r>4.4)discard;float a=min(1.,exp(-r*.9)*1.9)*vC.a;O=vec4(clamp(vC.rgb,0.,1.)*a*Op,a);}"""
