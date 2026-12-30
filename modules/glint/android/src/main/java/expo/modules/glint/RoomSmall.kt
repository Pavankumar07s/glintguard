package expo.modules.glint

import android.content.Context
import android.graphics.Bitmap
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLExt
import android.opengl.GLES30
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import org.json.JSONException
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * The camera of a small room picture: it looks at the room as the page of a room does when it opens, and stands just so far back
 * that all of it is in the picture, in the middle, with the same small edge on every room. [yaw]: degrees. Metres from the eye, z up. Pure, and
 * copied in tools/roommesh.py (SmallCamera).
 */
internal class SmallCamera private constructor(val yaw: Double) {
  val p = DoubleArray(3)
  private val ca = cos(Math.toRadians(yaw))
  private val sa = sin(Math.toRadians(yaw))
  val forward = doubleArrayOf(sa * CB, ca * CB, -SB)
  val right = doubleArrayOf(ca, -sa, 0.0)
  val up = doubleArrayOf(sa * SB, ca * SB, CB)

  /** To the right, ahead, up. */
  private fun see(x: Double, y: Double, z: Double) = doubleArrayOf(
    x * right[0] + y * right[1], x * forward[0] + y * forward[1] + z * forward[2], x * up[0] + y * up[1] + z * up[2],
  )

  /** 0..1 of the picture, from its upper left corner. */
  fun onto(x: Double, y: Double, z: Double): DoubleArray {
    val v = see(x - p[0], y - p[1], z - p[2])
    return doubleArrayOf(0.5 + v[0] / v[1] * LONG, 0.5 - v[2] / v[1] * LONG)
  }

  companion object {
    /** Degrees, as in GlintRoomView. The usual one: [choose] turns it to the finds. */
    const val YAW = -34.0
    const val PITCH = 54.0
    /** The focal length, for a picture of width 1: that of GlintRoomView, 880 / 393. */
    const val LONG = 2.2392
    /** What stays empty on the narrowest side. */
    const val MARGIN = 0.03
    private const val STEPS = 24

    private val CB = cos(Math.toRadians(PITCH))
    private val SB = sin(Math.toRadians(PITCH))
    /** Degrees from one yaw that is tried to the next. */
    const val TURN = 5
    /** So many of them to either side a find has to be seen as well. */
    const val ROUND = 5
    /** A dot nearer to the edge than this part of the picture is only taken when there is no better place. */
    const val EDGE = 0.06
    /** To choose, every so many points of the outline are enough. */
    private const val THIN = 4

    /**
     * From which side the picture is taken: from the usual one, unless a find is not to be seen from there. [marks] are the finds that
     * decide, the most important first. Each of them takes away the yaws that don't show it, unless none would be left, so the first
     * one always gets its place if there is any; of what is left the yaw nearest to the usual one is taken. The opened room turns
     * to the first find for the same reason. "Shows" means that it is also seen when the picture is turned by [ROUND] to
     * either side, and not at the edge: a wall that is seen almost from its side is a line with a dot on it. Only where no yaw is as good
     * as that, one that shows it with its neighbours will do, and then one that just shows it. [at]:
     * where a mark is on the picture of such a camera, null = on a wall that is left out, or behind something. [usual]: another usual side;
     * [may]: of the others only these yaws, as the opened room doesn't turn further either.
     */
    fun choose(
      x: FloatArray, y: FloatArray, low: Double, high: Double, marks: List<DoubleArray>, at: (SmallCamera, DoubleArray) -> DoubleArray?,
      usual: Double = YAW, may: (Double) -> Boolean = { true },
    ): SmallCamera {
      var left = (0 until 360 / TURN).filter { it == 0 || may(usual + it * TURN) }
      if (marks.isNotEmpty()) {
        val some = x.indices.filter { it % THIN == 0 || x.size < 40 }
        val sx = FloatArray(some.size) { x[some[it]] }
        val sy = FloatArray(some.size) { y[some[it]] }
        val cams = List(360 / TURN) { of(sx, sy, low, high, usual + it * TURN) }
        for (m in marks) {
          val on = cams.map { at(it, m) }
          fun shows(k: Int) = on[Math.floorMod(k, on.size)] != null
          val well = left.filter { k -> on[k]?.all { it in EDGE..1 - EDGE } == true && shows(k - 1) && shows(k + 1) }
          val seen = well.filter { shows(it - ROUND) && shows(it + ROUND) }.ifEmpty { well }.ifEmpty { left.filter { shows(it) } }
          if (seen.isNotEmpty()) left = seen
        }
      }
      val k = left.minBy { min(it, 360 / TURN - it) }
      return of(x, y, low, high, usual + k * TURN)
    }

    /** ([x], [y]) = the outline of what is drawn, from [low] to [high]. */
    fun of(x: FloatArray, y: FloatArray, low: Double, high: Double, yaw: Double): SmallCamera {
      val c = SmallCamera(yaw)
      val at = doubleArrayOf((x.min() + x.max()) / 2.0, (y.min() + y.max()) / 2.0, (low + high) / 2)
      var far = 3.0 * max(x.max() - x.min(), y.max() - y.min())
      repeat(STEPS) {
        var left = 1e9
        var most = -1e9
        var down = 1e9
        var top = -1e9
        for (k in x.indices) for (z in doubleArrayOf(low, high)) {
          val v = c.see(x[k] - at[0], y[k] - at[1], z - at[2])
          val ahead = max(0.1, v[1] + far)
          left = min(left, v[0] / ahead); most = max(most, v[0] / ahead)
          down = min(down, v[2] / ahead); top = max(top, v[2] / ahead)
        }
        for (k in 0..2) at[k] += (c.right[k] * (left + most) + c.up[k] * (down + top)) / 2 * far
        far *= max(most - left, top - down) * LONG / (1 - 2 * MARGIN)
      }
      for (k in 0..2) c.p[k] = at[k] - c.forward[k] * far
      return c
    }
  }
}

/**
 * The small picture of a room, for lists and reports (docs/ROOMVIEW.md, 5.10): the opened room seen from above. With the room from above
 * ([SpaceView]) or a map of distances it is that room: the same one, or the same [RoomShape], drawn once by [PanoBox] into a picture nobody
 * sees. Without them, or when that fails for any reason, it is the assumed box, worked out here without the graphics chip: straight walls of one height and a floor,
 * with the picture where a view saw it and else a plain tone taken from what was seen next to it.
 *
 * Round the room it is transparent. Nothing here throws for want of graphics; what is left is an entry that can't be read.
 */
internal object RoomSmall {
  private const val TAG = "GlintSmall"
  /** Goes up when all small pictures have to be made again: SMALL_PICTURE in src/r3/data/records.ts is the same number. */
  const val VERSION = 4
  /** px of the picture, and how many are drawn for each of them, both ways */
  const val SIZE = 384
  const val FINE = 2
  private const val QUALITY = 88
  /** The box has this long, and the shape gets the rest, if that is not too short: 0.35 s on an A52s to work it out, and one frame. */
  private const val BOX_MS = 1_500L
  private const val SHAPE_LEAST_MS = 1_000L
  private const val STORED_MS = 60_000L
  private const val SLICES = 2_000
  /** Drawn whole: further than any room. */
  private const val WHOLE = 40.0

  // ---- the box
  /** z of the cut edge, from the floor. A real room is cut 7 cm below its ceiling. */
  const val BOX_CUT = 2.53
  /** What is darker than this part of most of it, a window at night or something black, gives no tone. */
  private const val DARK = 0.6f
  /** The tone of the floor comes from so many degrees above the lower edge of the picture. */
  private const val NEXT_TO = 8.0
  /** How much colour it has, of the mean there: a red blanket is not the floor. */
  private const val CALM = 0.6f
  /** So many places of the picture, or the tone comes from all of it. */
  private const val FEW = 12
  /** The band that is made of discs: degrees for each px */
  private const val DISC_W = 256
  private const val DISC_H = 128

  /** [look] goes to JS and is kept with the room: ThumbLook in src/r3/data/types.ts. */
  class Made(val thumb: String, val look: Map<String, Any?>)

  /** Somebody opened a camera: later. */
  class Busy : Exception("A camera is open")

  /**
   * [marks]: directions on the sharp picture, (rel, elevation) in degrees; [Made.look] says where each of them is. The first [open] of
   * them, the most important one first, decide from which side the picture is taken: [SmallCamera.choose]. [ms]: how long it may
   * take. The box always gets its part of that, so the real shape has to be there before; a box that stands for a shape says "again".
   * [free] is asked before each long part: false = [Busy]. Throws when it can't be made at all, also OutOfMemoryError.
   */
  fun of(pano: PanoSource, lift: Double, marks: List<DoubleArray>, open: Int, ms: Long, free: () -> Boolean = { true }): Made {
    val t = SystemClock.elapsedRealtime()
    val real = pano.depth != null || pano.sphere?.space != null
    if (real) {
      try {
        if (ms - BOX_MS < SHAPE_LEAST_MS) error("no time")
        return within(ms - BOX_MS) { shape(pano, lift, marks, open, free) }.also { Log.i(TAG, "the real shape in ${SystemClock.elapsedRealtime() - t} ms") }
      } catch (e: Throwable) { // incl. OutOfMemoryError and TimeoutException: the box needs neither
        if (e is Busy || e is InterruptedException) throw e
        Log.w(TAG, "the box instead: ${e.message ?: e.javaClass.simpleName}")
      }
    }
    if (!free()) throw Busy()
    // Decoded again: the thread of the shape may still have the other one
    val s = pano.run { PanoSource(width, height, topDeg, heightDeg, ppd, preview, seen, tiles) }
    val r = PanoBox.prepare(s)
    return box(Band(r.preview, r.previewW, r.previewH, r.soft, r.seenW, r.seenH, s.topDeg.toDouble(), s.heightDeg.toDouble()), lift, marks, open, real)
      .also { Log.i(TAG, "the box in ${SystemClock.elapsedRealtime() - t} ms") }
  }

  private fun shape(pano: PanoSource, lift: Double, marks: List<DoubleArray>, open: Int, free: () -> Boolean): Made {
    if (!free()) throw Busy()
    // With the photos of the inside view when the room has them, as the opened room; else the plain floor, whatever the switch says
    val r = PanoBox.prepare(pano.with(floor = null), pano.sphere != null)
    val new = r.source.takeIf { it.final }?.sphere
    r.space?.let { v ->
      if (!free()) throw Busy()
      try {
        return above(r, v, lift, marks, open)
      } catch (e: Throwable) { // incl. OutOfMemoryError: the shape can still be drawn, as on the opened room
        if (e is InterruptedException) throw e
        Log.w(TAG, "the shape instead: ${e.message ?: e.javaClass.simpleName}")
      }
    }
    val shape = r.shape ?: error("no shape")
    if (!free()) throw Busy()
    fun at(c: SmallCamera, old: DoubleArray): DoubleArray? {
      val m = new?.moved(old[0], old[1]) ?: old // JS keeps the place in the old band
      val place = shape.place(m[0], m[1])
      val on = shape.underCut(place)
      val away = if (place[2] > shape.cut) shape.cutAway(on, c.p) else shape.turnedAway(on, c.p)
      val gone = away || shape.hides(on, c.p, shape.cut) || shape.covered(on, c.p)
      return if (gone) null else c.onto(on[0], on[1], on[2])
    }
    val c = SmallCamera.choose(shape.rimX, shape.rimY, shape.ground - RoomShape.PLATE_THICK, shape.cut, marks.take(open), ::at)
    val plain = if (r.space == null) r else r.run { PanoBox.Ready(source, previewW, previewH, preview, soft, seen, seenW, seenH, shape, floor, sphere, low) }
    return Made(pack(draw(plain, lift, c)), look("shape", false, marks, open) { at(c, it) })
  }

  /** The room from above, from the side from which it opens: only as far round as it turns there. */
  private fun above(r: PanoBox.Ready, v: SpaceView, lift: Double, marks: List<DoubleArray>, open: Int): Made {
    val gone = HashMap<SmallCamera, BooleanArray>()
    val spots = HashMap<DoubleArray, SpaceView.Spot>()
    fun at(c: SmallCamera, old: DoubleArray): DoubleArray? {
      val spot = spots.getOrPut(old) { (r.source.sphere?.moved(old[0], old[1]) ?: old).let { v.place(it[0], it[1]) } }
      if (v.hides(spot, c.p, gone.getOrPut(c) { v.room.hidden(c.p[0], c.p[1], c.p[2]) })) return null
      return c.onto(spot.at[0], spot.at[1], min(spot.at[2], SpaceRoom3.WALL_TOP.toDouble()))
    }
    val ends = v.room.ends
    val c = SmallCamera.choose(
      FloatArray(8) { ends[2 * it] }, FloatArray(8) { ends[2 * it + 1] }, v.room.g.toDouble(), SpaceRoom3.WALL_TOP.toDouble(), marks.take(open), ::at,
      v.best,
    ) { v.nearest(it) == it }
    return Made(pack(draw(r, lift, c)), look("shape", false, marks, open) { at(c, it) })
  }

  /** Without a sharp picture; [again]: there is one, but not now. [place]: x, y, z of each disc from the eye; [colour]: 0xrrggbb, before the lift. */
  fun ofDiscs(count: Int, place: FloatArray, colour: IntArray, lift: Double, marks: List<DoubleArray>, open: Int, again: Boolean = false): Made {
    val n = IntArray(DISC_W * DISC_H)
    val sum = Array(3) { IntArray(DISC_W * DISC_H) }
    for (i in 0 until count) {
      val x = place[i * 3].toDouble()
      val y = place[i * 3 + 1].toDouble()
      val turn = Math.toDegrees(atan2(x, y)) / 360
      val row = (90 - Math.toDegrees(atan2(place[i * 3 + 2].toDouble(), hypot(x, y)))) / 180
      val k = (row * DISC_H).toInt().coerceIn(0, DISC_H - 1) * DISC_W + ((turn - floor(turn)) * DISC_W).toInt().coerceIn(0, DISC_W - 1)
      n[k]++
      for (c in 0..2) sum[c][k] += colour[i] shr (16 - 8 * c) and 0xFF
    }
    val seen = BooleanArray(n.size) { n[it] > 0 }
    val px = ByteBuffer.allocateDirect(n.size * 4).order(ByteOrder.nativeOrder())
    for (k in n.indices) {
      for (c in 0..2) px.put(k * 4 + c, (if (seen[k]) sum[c][k] / n[k] else 0).toByte())
      px.put(k * 4 + 3, -1)
    }
    PanoBox.cover(px, DISC_W, DISC_H, 0, DISC_W, seen, DISC_W, DISC_H)
    return box(Band(px, DISC_W, DISC_H, PanoBox.soften(seen, DISC_W, DISC_H, 180.0), DISC_W, DISC_H, 90.0, 180.0), lift, marks, open, again)
  }

  /**
   * For a room that is stored already. Null = its picture is gone, damaged or from a newer version, and trying again won't help.
   * Throws like Vault.read, and [Busy], see [of]. Slow, and never on the vault's thread.
   */
  fun stored(ctx: Context, id: String, marks: List<DoubleArray>, open: Int, free: () -> Boolean): Made? = within(STORED_MS) {
    Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND) // of a thread of its own: nobody waits for this
    if (!free()) throw Busy()
    val m = try {
      RoomFiles.stored(ctx, id)
    } catch (e: IllegalStateException) {
      Log.w(TAG, "not read: ${e.message}")
      null
    } catch (e: JSONException) {
      Log.w(TAG, "not read: damaged")
      null
    }
    m?.let { room ->
      val pano = room.pano
      try {
        if (pano != null) return@within of(pano, room.lift, marks, open, STORED_MS / 2, free)
      } catch (e: Exception) { // the band can't be read: the discs are in the same entry
        if (e is Busy) throw e
        Log.w(TAG, "from the discs: ${e.javaClass.simpleName}")
      }
      val place = FloatArray(room.count * 3) { room.xyz[it] - room.eye[it % 3] }
      val colour = IntArray(room.count) { k ->
        val o = (k * 4 + 2) * 4
        fun part(c: Int) = room.pixels.get(o + c).toInt() and 0xFF
        part(0) shl 16 or (part(1) shl 8) or part(2)
      }
      ofDiscs(room.count, place, colour, room.lift, marks, open)
    }
  }

  /** On a thread of its own, as urgent as this one, which is left alone when it takes longer than [ms]: TimeoutException. */
  fun <T> within(ms: Long, run: () -> T): T {
    if (ms <= 0) throw TimeoutException()
    val level = Process.getThreadPriority(Process.myTid())
    val task = FutureTask(Callable {
      Process.setThreadPriority(level)
      run()
    })
    Thread(task, "glint-small").start()
    try {
      return task.get(ms, TimeUnit.MILLISECONDS)
    } catch (e: ExecutionException) {
      throw e.cause ?: e
    }
  }

  /**
   * x and y are 0..1 of the picture, or -1 when that place is not to be seen in it: behind something from every side, or a less
   * important find that the chosen side doesn't show. Then there is no dot, never one in a wrong place. What is on the ceiling has its dot at
   * the height of the cut, straight below: nothing is drawn above that. [again]: something
   * better can be made of this room. "open" says how many of the marks decided, so that JS doesn't ask for the same again.
   */
  private fun look(from: String, again: Boolean, marks: List<DoubleArray>, open: Int, onto: (DoubleArray) -> DoubleArray?): Map<String, Any?> = mapOf(
    "v" to VERSION, "from" to from, "again" to again, "open" to min(open, marks.size),
    "marks" to marks.map { m ->
      val at = onto(m)?.takeIf { a -> a.all { it in 0.0..1.0 } }
      listOf(m[0], m[1], at?.let { round(it[0]) } ?: -1.0, at?.let { round(it[1]) } ?: -1.0)
    },
  )

  private fun round(v: Double) = (v * 10_000).roundToInt() / 10_000.0

  // ---------------------------------------------------------------- the real shape, on the graphics chip

  /** One frame of [PanoBox] from above, without a view. Its thread has no other graphics. */
  private fun draw(r: PanoBox.Ready, lift: Double, c: SmallCamera): IntArray {
    val side = SIZE * FINE
    val d = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    if (d == null || d == EGL14.EGL_NO_DISPLAY) error("no display")
    val version = IntArray(2)
    if (!EGL14.eglInitialize(d, version, 0, version, 1)) error("initialise (${EGL14.eglGetError()})")
    var context = EGL14.EGL_NO_CONTEXT
    var target = EGL14.EGL_NO_SURFACE
    try {
      val want = intArrayOf(
        EGL14.EGL_RENDERABLE_TYPE, EGLExt.EGL_OPENGL_ES3_BIT_KHR,
        EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
        EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
        EGL14.EGL_NONE,
      )
      val found = arrayOfNulls<EGLConfig>(1)
      val n = IntArray(1)
      if (!EGL14.eglChooseConfig(d, want, 0, found, 0, 1, n, 0) || n[0] == 0) error("no OpenGL ES 3")
      context = EGL14.eglCreateContext(d, found[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE), 0)
      if (context == null || context == EGL14.EGL_NO_CONTEXT) error("no context (${EGL14.eglGetError()})")
      target = EGL14.eglCreatePbufferSurface(d, found[0], intArrayOf(EGL14.EGL_WIDTH, side, EGL14.EGL_HEIGHT, side, EGL14.EGL_NONE), 0)
      if (target == null || target == EGL14.EGL_NO_SURFACE) error("no surface (${EGL14.eglGetError()})")
      if (!EGL14.eglMakeCurrent(d, target, target, context)) error("make current (${EGL14.eglGetError()})")

      val box = PanoBox({ false }, {}) // the small band is enough: it never asks for the sharp one
      box.show(r)
      box.created()
      var k = 0
      while (!box.up && k++ < SLICES) box.step(0L, 1.0)
      fun whole() = box.up && if (r.space != null) box.space != null else box.shape != null
      if (!whole()) error("not drawn")
      val eye = floatArrayOf(0f, 0f, RoomPicture.EYE.toFloat())
      val m = RoomModel(0, FloatArray(3), FloatArray(3), eye, FloatArray(3), 1.0, lift, 1, 1, ByteBuffer.allocateDirect(4))
      val at = DoubleArray(3) { c.p[it] + eye[it] }
      val camera = PanoBox.Camera(at, Math.toRadians(c.yaw), -Math.toRadians(SmallCamera.PITCH), 0.0, SmallCamera.LONG, 0.5, 1.0, 1.0, 1.0)
      box.draw(side, side, m, camera, WHOLE, 0.0, 0.0, 1.0, FloatArray(72) { 1f })
      if (!whole()) error("not drawn") // it fell back to the shape, or to a box of its own
      return read(side)
    } finally { // everything that was made goes with the context
      EGL14.eglMakeCurrent(d, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
      if (target != null && target != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(d, target)
      if (context != null && context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(d, context)
      EGL14.eglReleaseThread()
      EGL14.eglTerminate(d) // counted by Android, see GlTextureView
    }
  }

  /** What was drawn, [FINE] x [FINE] px made into one. A few rows at a time, so that it is never there twice. */
  private fun read(side: Int): IntArray {
    val rows = ByteBuffer.allocateDirect(side * FINE * 4).order(ByteOrder.nativeOrder())
    val out = IntArray(SIZE * SIZE)
    val sum = FloatArray(4)
    GLES30.glPixelStorei(GLES30.GL_PACK_ALIGNMENT, 4)
    for (y in 0 until SIZE) {
      rows.position(0)
      GLES30.glReadPixels(0, side - (y + 1) * FINE, side, FINE, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, rows)
      for (x in 0 until SIZE) {
        sum.fill(0f)
        for (b in 0 until FINE) for (a in 0 until FINE) {
          val o = (b * side + x * FINE + a) * 4
          for (c in 0..3) sum[c] += (rows.get(o + c).toInt() and 0xFF) / 255f
        }
        out[y * SIZE + x] = mean(sum)
      }
    }
    val bad = GLES30.glGetError()
    if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
    if (out.none { it != 0 }) error("an empty frame")
    return out
  }

  /** From sums of FINE x FINE premultiplied colours to what a Bitmap wants. */
  private fun mean(sum: FloatArray): Int {
    val a = sum[3]
    if (a < 1e-3f) return 0
    fun byte(v: Float) = (v * 255).roundToInt().coerceIn(0, 255)
    return byte(a / (FINE * FINE)) shl 24 or (byte(sum[0] / a) shl 16) or (byte(sum[1] / a) shl 8) or byte(sum[2] / a)
  }

  /** WebP: as small as a JPEG, and it can be transparent. */
  @Suppress("DEPRECATION")
  private fun pack(px: IntArray): String {
    val bmp = Bitmap.createBitmap(px, SIZE, SIZE, Bitmap.Config.ARGB_8888)
    val out = ByteArrayOutputStream()
    val ok = bmp.compress(if (Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP, QUALITY, out)
    bmp.recycle()
    if (!ok) error("not packed")
    return "data:image/webp;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  }

  // ---------------------------------------------------------------- the box, without it

  /** The picture by direction, RGBA without black, and how much of it counts: [PanoBox.Ready]. */
  private class Band(
    val pixels: ByteBuffer, val w: Int, val h: Int, val soft: ByteBuffer, val softW: Int, val softH: Int, val top: Double, val high: Double,
  ) {
    /** Between the middles of four px, round from left to right. */
    private fun at(from: ByteBuffer, size: Int, c: Int, w: Int, h: Int, u: Double, t: Double): Float {
      val x = u * w - 0.5
      val y = (t * h - 0.5).coerceIn(0.0, h - 1.0)
      val i = floor(x).toInt()
      val j = min(y.toInt(), h - 2)
      val f = (x - i).toFloat()
      val g = (y - j).toFloat()
      val a = Math.floorMod(i, w)
      val b = Math.floorMod(i + 1, w)
      fun px(row: Int, column: Int) = (from.get((row * w + column) * size + c).toInt() and 0xFF) / 255f
      return (px(j, a) * (1 - f) + px(j, b) * f) * (1 - g) + (px(j + 1, a) * (1 - f) + px(j + 1, b) * f) * g
    }
    fun colour(u: Double, t: Double, c: Int) = at(pixels, 4, c, w, h, u, t)
    /** 0..1 */
    fun known(u: Double, t: Double): Float {
      if (t < 0 || t > 1) return 0f
      val s = at(soft, 1, 0, softW, softH, u, t)
      return s * s * (3 - 2 * s)
    }
  }

  /**
   * One plain tone for the walls, from what was seen on them: [n] colours one after the other in [seen]. The middle one of the half
   * with the least colour, because walls are calmer than what hangs there. Null = too little was seen.
   */
  private fun plain(seen: FloatArray, n: Int): FloatArray? {
    fun middle(v: FloatArray) = v.also { it.sort() }[v.size / 2]
    if (n <= FEW) return null
    val light = FloatArray(n) { seen[it * 3] + seen[it * 3 + 1] + seen[it * 3 + 2] }
    val least = DARK * middle(light.copyOf())
    fun vivid(k: Int) = max(seen[k * 3], max(seen[k * 3 + 1], seen[k * 3 + 2])) - min(seen[k * 3], min(seen[k * 3 + 1], seen[k * 3 + 2]))
    val lit = (0 until n).filter { light[it] >= least }
    val most = middle(FloatArray(lit.size) { vivid(lit[it]) })
    val use = lit.filter { vivid(it) <= most }
    val c = FloatArray(3) { k -> middle(FloatArray(use.size) { seen[use[it] * 3 + k] }) }
    val g = c[0] * 0.3f + c[1] * 0.6f + c[2] * 0.1f // as RoomShape.quiet
    return FloatArray(3) { (g + (c[it] - g) * RoomShape.QUIET_COLOUR) * RoomShape.QUIET }
  }

  private fun box(band: Band, lift: Double, marks: List<DoubleArray>, open: Int, again: Boolean): Made {
    val half = RoomPicture.HALF
    val outer = half + RoomShape.WALL_THICK
    val low = -RoomPicture.EYE
    val high = low + BOX_CUT
    val o = outer.toFloat()
    /** The wall at +[k] or -[k] (0 = x, 1 = y) is left out when we are behind it. */
    fun leftOut(c: SmallCamera, k: Int, plus: Boolean) = if (plus) c.p[k] >= half else c.p[k] <= -half
    fun at(c: SmallCamera, m: DoubleArray): DoubleArray? {
      val q = RoomPicture.place(m[0], m[1])
      val away = (0..1).any { k -> abs(q[k]) > half - 1e-6 && leftOut(c, k, q[k] > 0) }
      val air = q[2] > BOX_CUT && RoomShape.inTheAir(q, c.p, half - max(abs(q[0]), abs(q[1])))
      return if (away || air) null else c.onto(q[0], q[1], min(q[2], BOX_CUT) - RoomPicture.EYE) // as RoomShape.underCut
    }
    val cam = SmallCamera.choose(floatArrayOf(-o, o, o, -o), floatArrayOf(-o, -o, o, o), low - RoomShape.PLATE_THICK, high, marks.take(open), ::at)

    // One tone for the walls, and one for the floor: the mean of what lies along the lower edge of the picture, with less colour
    val onWalls = FloatArray(band.softW * band.softH * 3)
    var walls = 0
    val onFloor = FloatArray(3)
    var floors = 0
    fun counts(x: Int, y: Int) = band.soft.get(y * band.softW + x).toInt() and 0xFF >= 128
    for (x in 0 until band.softW) {
      val last = (band.softH - 1 downTo 0).firstOrNull { counts(x, it) } ?: continue
      for (y in 0..last) {
        if (!counts(x, y)) continue
        val u = (x + 0.5) / band.softW
        val t = (y + 0.5) / band.softH
        val z = RoomPicture.place(u * 360, band.top - t * band.high)[2]
        if (z < 0.01) {
          if ((last - y) * band.high / band.softH >= NEXT_TO) continue
          for (k in 0..2) onFloor[k] += band.colour(u, t, k)
          floors++
        } else if (z < RoomPicture.HEIGHT - 0.01) {
          for (k in 0..2) onWalls[walls * 3 + k] = band.colour(u, t, k)
          walls++
        }
      }
    }
    val below = if (floors > FEW) FloatArray(3) { onFloor[it] / floors } else null
    val wall = plain(onWalls, walls) ?: below ?: FloatArray(3) { 0.4f }
    val ground = below ?: FloatArray(3) { wall[it] * DARK }
    val grey = ground[0] * 0.3f + ground[1] * 0.6f + ground[2] * 0.1f
    for (k in 0..2) ground[k] = grey + (ground[k] - grey) * CALM

    fun lifted(v: Float) = v.coerceIn(0f, 1f).toDouble().pow(lift).toFloat()
    val cap = lifted(RoomShape.CAP) * 0.93f
    val rim = lifted(RoomShape.PLATE * 1.5f)
    val plate = lifted(RoomShape.PLATE) * 0.85f
    val sum = FloatArray(4)
    fun add(v: Float) { for (k in 0..2) sum[k] += v; sum[3] += 1f }
    val from = cam.p
    val dir = DoubleArray(3)
    // What one look meets. The walls between us and the room are left out
    fun ray(sx: Double, sy: Double) {
      for (k in 0..2) dir[k] = cam.forward[k] + (cam.right[k] * sx + cam.up[k] * sy) / SmallCamera.LONG
      // the cut edge of the walls
      val a = (high - from[2]) / dir[2]
      val ex = from[0] + dir[0] * a
      val ey = from[1] + dir[1] * a
      if (max(abs(ex), abs(ey)) in half..outer && !(if (abs(ex) > abs(ey)) leftOut(cam, 0, ex > 0) else leftOut(cam, 1, ey > 0))) return add(cap)
      // the inside of the box: where the look leaves it
      var enter = 0.0
      var leave = 1e9
      var side = 0
      for (k in 0..2) {
        val v = if (abs(dir[k]) < 1e-9) 1e-9 else dir[k]
        val one = ((if (k == 2) low else -half) - from[k]) / v
        val two = ((if (k == 2) high else half) - from[k]) / v
        enter = max(enter, min(one, two))
        if (max(one, two) < leave) { leave = max(one, two); side = k }
      }
      if (leave > enter) {
        val x = from[0] + dir[0] * leave
        val y = from[1] + dir[1] * leave
        val z = from[2] + dir[2] * leave
        val turn = Math.toDegrees(atan2(x, y)) / 360
        val u = turn - floor(turn)
        val t = (band.top - Math.toDegrees(atan2(z, hypot(x, y)))) / band.high
        val s = band.known(u, t)
        val c = if (side == 2) ground else wall
        // as MESH_FRAG lights a wall that looks along x, or along y
        val light = if (side == 2) 1f
          else (RoomShape.LOW_LIGHT + (1 - RoomShape.LOW_LIGHT) * min(1.0, (z - low) / RoomPicture.HEIGHT * 3).toFloat()) * (if (side == 0) 0.926f else 0.878f)
        for (k in 0..2) sum[k] += lifted(if (s > 0f) c[k] * (1 - s) + band.colour(u, t, k) * s else c[k]) * light
        sum[3] += 1f
        return
      }
      // the plate it stands on: its rim, and its sides that look at us
      val b = (low - from[2]) / dir[2]
      if (max(abs(from[0] + dir[0] * b), abs(from[1] + dir[1] * b)) <= outer) return add(rim)
      for (k in 0..1) {
        if (abs(from[k]) <= outer) continue
        val e = ((if (from[k] > 0) outer else -outer) - from[k]) / dir[k]
        val z = from[2] + dir[2] * e
        if (e > 0 && z <= low && z >= low - RoomShape.PLATE_THICK && abs(from[1 - k] + dir[1 - k] * e) <= outer) return add(plate)
      }
    }
    val side = (SIZE * FINE).toDouble()
    val px = IntArray(SIZE * SIZE)
    for (y in 0 until SIZE) for (x in 0 until SIZE) {
      sum.fill(0f)
      for (b in 0 until FINE) for (a in 0 until FINE) ray((x * FINE + a + 0.5) / side - 0.5, 0.5 - (y * FINE + b + 0.5) / side)
      px[y * SIZE + x] = mean(sum)
    }
    return Made(pack(px), look("box", again, marks, open) { at(cam, it) })
  }
}
