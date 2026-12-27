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
}

/** How the person looks from inside the room; [GlintRoomView.setOutside] goes from there to the view from outside. */
class RoomLookRecord : Record {
  @Field val yaw: Double = 0.0
  @Field val pitch: Double = 0.0
  /** dp for each unit of tan(angle), so the room can start exactly where the camera picture was; null = the design's 500 */
  @Field val focalDp: Double? = null
}

/**
 * The 3D room (handoff docs/07-rendering.md, reference/shaders/room.vert and room.frag): up to 130,000 soft discs, drawn
 * from back to front. Draws only when something changed. The background is see-through.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class GlintRoomView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onProject by EventDispatcher()
  private val onRoomState by EventDispatcher()

  private val main = Handler(Looper.getMainLooper())
  private val density = context.resources.displayMetrics.density.toDouble()
  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "glint-room") }
  private val room = Room()
  private val surface = GlTextureView(context, "room", PX_PER_DP, MIN_FRAME_NS, room)
  private var gone = false

  init {
    addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  // ---------------------------------------------------------------- props (main thread)

  private var sourceKey: String? = null

  fun setSource(s: RoomSourceRecord?) {
    val key = when {
      s == null -> null
      s.kind == "asset" -> "asset:${s.name}"
      s.kind == "vault" -> "vault:${s.id}"
      else -> "unknown:"
    }
    if (key == sourceKey) return
    sourceKey = key
    surface.queue { room.show(null) }
    if (s == null || gone) return
    main.post { if (key == sourceKey) tell("loading", null) } // props can arrive before the view can send events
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
          main.post { if (key == sourceKey) tell("error", if (e is OutOfMemoryError) "Not enough memory" else e.message) }
          return@execute
        }
        main.post { if (key == sourceKey && !gone) surface.queue { room.show(model) } }
      }
    }
  }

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

  fun setMarkers(list: List<RoomMarkerRecord>?) = surface.queue {
    room.markers = list.orEmpty()
    room.lastSent = ""
  }

  private var gestures = true

  fun setGestures(on: Boolean?) {
    gestures = on != false
    if (!gestures) endDrag(false)
  }

  private fun GlSpring.toOrJump(v: Double, move: Boolean) = if (move) to(v) else jump(v)

  private fun tell(state: String, message: String?) {
    if (gone) return
    onRoomState(if (message == null) mapOf("state" to state) else mapOf("state" to state, "message" to message))
  }

  fun destroy() {
    gone = true
    endDrag(false)
    surface.release()
    worker.shutdownNow()
  }

  // ---------------------------------------------------------------- fingers (main thread)

  private var tracker: VelocityTracker? = null
  private var fingers = 0
  private var lastX = 0f
  private var lastY = 0f
  private var lastSpan = 0f

  private val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true
    override fun onDoubleTap(e: MotionEvent): Boolean {
      surface.queue { room.goHome() }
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
      }
      MotionEvent.ACTION_POINTER_DOWN -> anchor(e, -1)
      MotionEvent.ACTION_POINTER_UP -> { tracker?.clear(); anchor(e, e.actionIndex) }
      MotionEvent.ACTION_MOVE -> {
        tracker?.addMovement(e)
        val (x, y, span) = middle(e, -1)
        val dx = (x - lastX) / density
        val dy = (y - lastY) / density
        if (fingers == 1) surface.queue { room.turn(dx, dy) }
        else {
          val zoom = if (lastSpan > 0 && span > 0) (lastSpan / span).toDouble() else 1.0
          surface.queue { room.move(dx, dy, zoom) }
        }
        lastX = x; lastY = y; lastSpan = span
      }
      MotionEvent.ACTION_UP -> endDrag(fingers == 1)
      MotionEvent.ACTION_CANCEL -> endDrag(false)
    }
    return true
  }

  private fun endDrag(fling: Boolean) {
    val t = tracker ?: return
    tracker = null
    fingers = 0
    if (fling) {
      t.computeCurrentVelocity(1000)
      val vx = t.xVelocity / density
      if (abs(vx) > 40) surface.queue { room.letGo(vx) }
    }
    t.recycle()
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

  /** The camera: place, turn, lens and where the room's middle sits. Angles in radians, lengths in dp or metres. */
  private class Pose(val p: DoubleArray, val yaw: Double, val pitch: Double, val focal: Double, val cy: Double)

  /** Lives on the GL thread. */
  private inner class Room : GlTextureView.Renderer {
    // stiffness and damping: src/r3/tokens.ts SPRING az, el, ds, ro; the rest from GlintGuard.logic.js
    private val yaw = GlSpring(70.0, 16.0, YAW, 0.01)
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
    private val springs = listOf(yaw, pitch, distance, panX, panY, panZ, centreY, outside, reveal, layer, dim, mask)
    var look = RoomLookRecord()
    var coverage = FloatArray(72) { 1f }
    var hasCoverage = false
    var still = false
    var markers: List<RoomMarkerRecord> = emptyList()
    var lastSent = ""

    // what a double tap goes back to
    private var homeYaw = YAW
    private var homePitch = PITCH
    private var homeDistance = DISTANCE

    private var model: RoomModel? = null
    private var reach = 0.0
    private var told = false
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

    // ---- changes

    fun home(yaw: Double = homeYaw, pitch: Double = homePitch, distance: Double = homeDistance) {
      if (yaw != homeYaw) { homeYaw = yaw; aim(yaw) }
      if (pitch != homePitch) { homePitch = pitch; this.pitch.toOrJump(pitch, placed) }
      if (distance != homeDistance) { homeDistance = distance; this.distance.toOrJump(distance, placed) }
    }

    /** The short way round. */
    private fun aim(deg: Double) {
      if (placed) yaw.to(yaw.x + OrientationTracker.angleDiff(deg, yaw.x)) else yaw.jump(deg)
    }

    fun goHome() {
      aim(homeYaw)
      pitch.to(homePitch)
      distance.to(homeDistance)
      listOf(panX, panY, panZ).forEach { it.to(0.0) }
    }

    /** One finger, dp: the room follows it exactly. */
    fun turn(dx: Double, dy: Double) {
      yaw.jump(yaw.x + dx * TURN)
      pitch.jump((pitch.x + dy * TILT).coerceIn(6.0, 86.0))
    }

    /** The finger left at [vx] dp a second. */
    fun letGo(vx: Double) {
      if (still) return
      val v = (vx * TURN).coerceIn(-500.0, 500.0)
      yaw.fling(yaw.x + v * 0.24, v, 34.0, 11.5)
    }

    /** Two fingers: [zoom] < 1 comes closer, dx and dy (dp) slide the room under them. */
    fun move(dx: Double, dy: Double, zoom: Double) {
      val m = model ?: return
      distance.jump((distance.x * zoom).coerceIn(min(NEAR, homeDistance), max(FAR, homeDistance)))
      val c = pose()
      val k = back(m) / c.focal
      val limit = (m.hi[0] - m.lo[0]) * 0.6
      val sideways = -dx * k
      val up = dy * k
      panX.jump((panX.x + cos(c.yaw) * sideways - sin(c.yaw) * sin(c.pitch) * up).coerceIn(-limit, limit))
      panY.jump((panY.x - sin(c.yaw) * sideways - cos(c.yaw) * sin(c.pitch) * up).coerceIn(-limit, limit))
      panZ.jump((panZ.x + cos(c.pitch) * up).coerceIn(-1.5, 1.5))
    }

    fun show(next: RoomModel?) {
      model = next
      uploaded = false
      sortedFor = null
      drawCount = 0
      told = false
      placed = false
      lastSent = ""
      listOf(panX, panY, panZ).forEach { it.jump(0.0) }
      if (next == null) return
      reach = 0.0
      for (i in 0 until next.count) {
        val dx = next.xyz[i * 3] - next.eye[0]
        val dy = next.xyz[i * 3 + 1] - next.eye[1]
        val dz = next.xyz[i * 3 + 2] - next.eye[2]
        reach = max(reach, sqrt((dx * dx + dy * dy + dz * dz).toDouble()))
      }
    }

    // ---- camera (handoff logic, pose())

    private fun back(m: RoomModel) = 15.2 * m.fit * distance.x

    private fun smooth(v: Double): Double {
      val x = v.coerceIn(0.0, 1.0)
      return x * x * x * (x * (x * 6 - 15) + 10)
    }

    private fun pose(): Pose {
      val m = model
      val unit = width / density / 393.0
      val vh = height / density
      val az = Math.toRadians(yaw.x)
      val el = Math.toRadians(pitch.x)
      val cy = if (centreY.x >= 0) centreY.x else vh * 0.42
      if (m == null) return Pose(DoubleArray(3), az, -el, 880 * unit, cy)
      val d = back(m)
      val out = doubleArrayOf(
        m.centre[0] + panX.x - sin(az) * cos(el) * d,
        m.centre[1] + panY.x - cos(az) * cos(el) * d,
        m.centre[2] + panZ.x + sin(el) * d,
      )
      val t = outside.x.coerceIn(0.0, 1.0)
      if (t >= 1.0) return Pose(out, az, -el, 880 * unit, cy)
      // standing in the room at 0, out of it at 1: step back late, turn early
      val y0 = Math.toRadians(look.yaw)
      val turn = atan2(sin(az - y0), cos(az - y0))
      val go = ((t - 0.12) / 0.88).coerceIn(0.0, 1.0).pow(1.5)
      val f0 = max(100.0, look.focalDp ?: (500 * unit))
      return Pose(
        DoubleArray(3) { m.eye[it] + (out[it] - m.eye[it]) * go },
        y0 + turn * smooth(t * 3.4),
        Math.toRadians(look.pitch).let { it + (-el - it) * smooth(t * 2) },
        exp(ln(f0) + (ln(880 * unit) - ln(f0)) * go),
        vh / 2 + (cy - vh / 2) * t,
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
    }

    override fun onGlGone() {
      program = null
      uploaded = false
      drawCount = 0
      sortedFor = null
    }

    override fun onGlFailed(message: String) {
      main.post { tell("error", "The 3D room can't be drawn on this phone") }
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
    private fun sortFor(m: RoomModel, c: Pose) {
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
      // coverage hides what wasn't checked in the normal view, and colours it in the other one
      mask.to(if (hasCoverage) 1.0 - layer.target else 0.0)
      for (s in springs) if (still) s.jump(s.target) else s.step(dt)

      GLES30.glViewport(0, 0, w, h)
      GLES30.glClearColor(0f, 0f, 0f, 0f)
      GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
      val m = model
      val p = program
      if (m == null || p == null || width == 0 || height == 0) { lastNs = 0L; return false }
      if (!uploaded) upload(m)
      val c = pose()
      sortFor(m, c)
      if (drawCount > 0) {
        draw(p, m, c)
        if (!told) { told = true; main.post { tell("ready", null) } }
        placed = true
      }
      project(c, nowNs)
      if (!few && surface.frameMs > SLOW_MS) {
        few = true
        sortedFor = null
        surface.lowerQuality(PX_PER_DP_SLOW)
      }
      val busy = springs.any { it.moving }
      if (!busy) lastNs = 0L
      return busy
    }

    private fun draw(p: GlProgram, m: RoomModel, c: Pose) {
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
      p.set("Rv", if (reveal.x > 0.999) 40.0 else max(0.0, reveal.x) * (reach + 1.4))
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

    // ---- markers

    /** Tells JS where the markers are and how the room is turned: when it changed, at most 30 times a second. */
    private fun project(c: Pose, nowNs: Long) {
      if (nowNs - lastSentNs < SEND_NS) {
        if (!sendLater) {
          sendLater = true
          // the last position always arrives, also when the room stops right now
          surface.later(SEND_NS / 1_000_000) {
            sendLater = false
            if (model != null) project(pose(), System.nanoTime())
          }
        }
        return
      }
      val vw = width / density
      val vh = height / density
      val points = markers.map { k ->
        val x0 = k.x - c.p[0]
        val y0 = k.y - c.p[1]
        val z0 = k.z - c.p[2]
        val x = x0 * cos(c.yaw) - y0 * sin(c.yaw)
        val flat = x0 * sin(c.yaw) + y0 * cos(c.yaw)
        val depth = flat * cos(c.pitch) + z0 * sin(c.pitch)
        val up = -flat * sin(c.pitch) + z0 * cos(c.pitch)
        val near = max(depth, 0.05)
        val sx = vw / 2 + x / near * c.focal
        val sy = c.cy - up / near * c.focal
        mapOf<String, Any>(
          "id" to k.id, "x" to round1(sx), "y" to round1(sy), "depth" to round1(depth),
          "visible" to (depth > 0.1 && sx in 0.0..vw && sy in 0.0..vh),
        )
      }
      val data = mapOf<String, Any>(
        "points" to points, "yaw" to round1(OrientationTracker.angleDiff(yaw.x, 0.0)), "pitch" to round1(pitch.x),
        "distance" to Math.round(distance.x * 1000) / 1000.0,
      )
      val text = data.toString()
      if (text == lastSent) return
      lastSent = text
      lastSentNs = nowNs
      main.post { if (!gone) onProject(data) }
    }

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
