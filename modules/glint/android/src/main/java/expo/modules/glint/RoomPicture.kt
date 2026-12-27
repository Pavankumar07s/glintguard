package expo.modules.glint

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.os.Process
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.ContinuationInterceptor
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A room made of small soft discs, as GlintRoomView draws it (handoff docs/07-rendering.md): four pixels a disc in a picture
 * 768 wide. Metres: x to the right of the start direction, y along it, z up.
 */
class RoomModel(
  val count: Int,
  val lo: FloatArray,
  val hi: FloatArray,
  /** where the person stood */
  val eye: FloatArray,
  /** the point the camera turns around, and how far back it stands (handoff logic, RO) */
  val centre: FloatArray,
  val fit: Double,
  /** power the colours are raised to before drawing */
  val lift: Double,
  val texW: Int,
  val texH: Int,
  /** RGBA, direct */
  val pixels: ByteBuffer,
) {
  /** x, y, z of every disc, for sorting. */
  val xyz: FloatArray

  init {
    val a = ByteArray(count * 16)
    pixels.duplicate().apply { position(0) }.get(a)
    xyz = FloatArray(count * 3) { k ->
      val o = (k / 3) * 16 + k % 3
      val j = k % 3
      lo[j] + ((a[o].toInt() and 0xFF) * 256 + (a[o + 4].toInt() and 0xFF)) / 65535f * (hi[j] - lo[j])
    }
  }
}

/** Reads and writes [RoomModel]s: the sample rooms in the app, and the user's own rooms in the vault. */
object RoomFiles {
  const val TEX_W = 768
  /** Vault entry names of room pictures start with this. */
  const val PREFIX = "roompic."
  private const val MAX_DISCS = 130_000

  private class Sample(
    val count: Int, val lo: FloatArray, val hi: FloatArray, val eye: FloatArray, val centre: FloatArray, val fit: Double,
  )

  // handoff reference/sample-data.json (roomFiles, spots) and GlintGuard.logic.js (RO)
  private val SAMPLES = mapOf(
    "bedroom" to Sample(128_000, floatArrayOf(-0.0093f, -1.6f, -0.0923f), floatArrayOf(4.921f, 4.2248f, 2.7197f),
      floatArrayOf(2.55f, 0.35f, 1.5f), floatArrayOf(2.4f, 1.3f, 0.7f), 1.22),
    "bathroom" to Sample(62_000, floatArrayOf(0f, 0f, 0f), floatArrayOf(2.7f, 2.3f, 2.4f),
      floatArrayOf(1.35f, 0.7f, 1.5f), floatArrayOf(1.35f, 1.15f, 0.8f), 0.62),
    "changing-room" to Sample(46_000, floatArrayOf(0f, 0f, 0f), floatArrayOf(1.5f, 1.6f, 2.3f),
      floatArrayOf(0.7f, 0.75f, 1.55f), floatArrayOf(0.75f, 0.8f, 1f), 0.5),
  )

  /** Slow: not on the main or GL thread. Throws when there is no such room. */
  fun sample(ctx: Context, name: String): RoomModel {
    val s = SAMPLES[name] ?: throw IllegalArgumentException("No such sample room")
    val bytes = ctx.assets.open("r3rooms/$name.splat.png").use { it.readBytes() }
    val (px, h) = pixels(bytes, s.count)
    return RoomModel(s.count, s.lo, s.hi, s.eye, s.centre, s.fit, 0.6, TEX_W, h, px)
  }

  /** Slow, and waits for the vault's own thread. Throws like Vault.read, or when the entry is missing. */
  fun stored(ctx: Context, id: String): RoomModel {
    require(id.startsWith(PREFIX)) { "Not a room picture" }
    val text = onVault { Vault.read(ctx, id) } ?: throw IllegalStateException("This room picture is gone")
    val o = JSONObject(text)
    if (o.getInt("v") != 1) throw IllegalStateException("Made by a newer version of the app")
    val n = o.getInt("n")
    val lo = floats(o.getJSONArray("lo"))
    val hi = floats(o.getJSONArray("hi"))
    val (px, h) = pixels(Base64.decode(o.getString("png"), Base64.DEFAULT), n)
    val dx = (hi[0] - lo[0]).toDouble()
    val dy = (hi[1] - lo[1]).toDouble()
    val dz = (hi[2] - lo[2]).toDouble()
    // the sample rooms' own distances are all close to 0.15 x the room's diagonal
    val fit = 0.15 * sqrt(dx * dx + dy * dy + dz * dz)
    val centre = floatArrayOf((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2] + 0.33f * (hi[2] - lo[2]))
    return RoomModel(n, lo, hi, floats(o.getJSONArray("eye")), centre, fit, o.getDouble("lift"), TEX_W, h, px)
  }

  /** [rgb]: TEX_W wide, 0xFFrrggbb. Returns the vault name. */
  fun store(ctx: Context, count: Int, lo: FloatArray, hi: FloatArray, eye: FloatArray, lift: Double, rgb: IntArray): String {
    // Opaque pixels go through PNG unchanged: nothing is premultiplied and no colour profile is applied.
    val bmp = Bitmap.createBitmap(rgb, TEX_W, rgb.size / TEX_W, Bitmap.Config.ARGB_8888)
    val png = ByteArrayOutputStream()
    val ok = bmp.compress(Bitmap.CompressFormat.PNG, 100, png)
    bmp.recycle()
    if (!ok) throw IllegalStateException("The picture could not be packed")
    val text = JSONObject()
      .put("v", 1).put("n", count).put("lo", array(lo)).put("hi", array(hi)).put("eye", array(eye)).put("lift", lift)
      .put("png", Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP))
      .toString()
    val id = PREFIX + UUID.randomUUID().toString().replace("-", "")
    onVault { Vault.write(ctx, id, text) }
    return id
  }

  /** Vault only works on its own thread; this waits for it. Never call it from there. */
  private fun <T> onVault(block: () -> T): T =
    runBlocking(Vault.scope.coroutineContext[ContinuationInterceptor]!!) { block() }

  private fun floats(a: JSONArray) = FloatArray(a.length()) { a.getDouble(it).toFloat() }
  private fun array(a: FloatArray) = JSONArray().also { j -> a.forEach { v -> j.put(v.toDouble()) } }

  /** The stored bytes exactly: no colour management, no scaling, no premultiplying. */
  private fun pixels(png: ByteArray, count: Int): Pair<ByteBuffer, Int> {
    if (count !in 1..MAX_DISCS) throw IllegalStateException("The room picture is damaged")
    val opts = BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
      inPremultiplied = false
      inScaled = false
    }
    val b = BitmapFactory.decodeByteArray(png, 0, png.size, opts) ?: throw IllegalStateException("The room picture is damaged")
    try {
      if (b.width != TEX_W || b.config != Bitmap.Config.ARGB_8888 || b.rowBytes != TEX_W * 4 || b.width * b.height < count * 4) {
        throw IllegalStateException("The room picture is damaged")
      }
      val out = ByteBuffer.allocateDirect(b.rowBytes * b.height).order(ByteOrder.nativeOrder())
      b.copyPixelsToBuffer(out)
      out.position(0)
      return out to b.height
    } finally {
      b.recycle()
    }
  }
}

/**
 * The picture of the user's own room (docs/ROUND3.md, decision 6). While they turn, each view the sweep keeps is shrunk
 * and painted on the inside of a box of ASSUMED size around them, so "Shape is approximate". Parts no view saw stay empty.
 *
 * It only reads frames the sweep already made, on a background-priority thread. When it can't keep up it skips views, so
 * the sweep never waits for it. It holds at most [MAX_QUEUED] frames (1.8 MB each) and about 2 MB of its own.
 */
class RoomPicture(private val focalPx: Double) {
  class Result(val id: String, val thumb: String, val views: Int, val discs: Int)

  private val exec = Executors.newSingleThreadExecutor { r ->
    Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
      r.run()
    }, "glint-roompic")
  }
  private val queued = AtomicInteger(0)
  @Volatile private var cancelled = false

  // ---- worker thread only
  private var box: Box? = null
  private var views = 0
  private var broken = false

  /** From the camera thread; returns at once. [nv21] is upright and must not change afterwards. */
  fun offer(nv21: ByteArray, w: Int, h: Int, matrix: FloatArray, startBearing: Double) {
    if (cancelled) return
    if (queued.incrementAndGet() > MAX_QUEUED) { queued.decrementAndGet(); return }
    try {
      exec.execute {
        try {
          if (!cancelled && !broken) paint(nv21, w, h, matrix, startBearing)
        } catch (e: Throwable) { // incl. OutOfMemoryError: the scan goes on without a picture
          Log.w(TAG, "view skipped: ${e.javaClass.simpleName}")
          if (e is OutOfMemoryError) { broken = true; box = null }
        } finally {
          queued.decrementAndGet()
        }
      }
    } catch (e: Exception) { // stopped in the meantime
      queued.decrementAndGet()
    }
  }

  fun cancel() {
    cancelled = true
    exec.shutdownNow()
  }

  /**
   * Builds and stores the picture. Blocks: call it off the camera and main threads. [onStep] gets (done, [STEPS]) as each
   * real step ends. Null = too little was seen, it took too long, or it failed; the scan's finds don't depend on it.
   */
  fun finish(ctx: Context, onStep: (Int) -> Unit): Result? {
    val f = try {
      exec.submit(Callable { build(ctx, onStep) })
    } catch (e: Exception) {
      return null
    }
    exec.shutdown()
    return try {
      f.get(MAX_BUILD_S, TimeUnit.SECONDS)
    } catch (e: Exception) {
      Log.w(TAG, "no picture: ${(e.cause ?: e).javaClass.simpleName}")
      cancel()
      null
    }
  }

  // ---------------------------------------------------------------- worker

  /** The points of the box that get painted, and what has been seen there so far. */
  private class Box {
    val count: Int
    val pos: FloatArray
    /** 0 floor, 1..4 walls (the format's numbers), 5 ceiling */
    val side: ByteArray
    val red: FloatArray
    val green: FloatArray
    val blue: FloatArray
    val weight: FloatArray

    init {
      val nx = (2 * HALF / PITCH).toInt()
      val nz = (HEIGHT / PITCH).toInt()
      val nc = (2 * HALF / PITCH_TOP).toInt()
      count = 4 * nx * nz + nx * nx + nc * nc
      pos = FloatArray(count * 3)
      side = ByteArray(count)
      red = FloatArray(count); green = FloatArray(count); blue = FloatArray(count); weight = FloatArray(count)
      var i = 0
      fun put(s: Int, x: Double, y: Double, z: Double) {
        pos[i * 3] = x.toFloat(); pos[i * 3 + 1] = y.toFloat(); pos[i * 3 + 2] = z.toFloat()
        side[i++] = s.toByte()
      }
      fun along(k: Int, n: Int) = ((k + 0.5) / n * 2 - 1) * HALF
      for (a in 0 until nx) {
        val u = along(a, nx)
        for (b in 0 until nz) {
          val z = (b + 0.5) / nz * HEIGHT
          put(1, -HALF, u, z); put(2, HALF, u, z); put(3, u, -HALF, z); put(4, u, HALF, z)
        }
        for (b in 0 until nx) put(0, u, along(b, nx), 0.0)
      }
      for (a in 0 until nc) for (b in 0 until nc) put(5, along(a, nc), along(b, nc), HEIGHT)
    }
  }

  private fun paint(nv21: ByteArray, w: Int, h: Int, m: FloatArray, startBearing: Double) {
    val b = box ?: Box().also { box = it }
    val step = max(1, (min(w, h) / 160.0).roundToInt())
    val sw = w / step
    val sh = h / step
    val small = shrink(nv21, w, h, step, sw, sh)

    // box -> world (turned by the start bearing) -> phone, in one matrix
    val beta = Math.toRadians(startBearing)
    val cb = cos(beta)
    val sb = sin(beta)
    val t = DoubleArray(9)
    for (r in 0..2) { // row r of R^T is column r of the row-major device -> world matrix
      val a = m[r].toDouble()
      val c = m[3 + r].toDouble()
      t[r * 3] = a * cb - c * sb
      t[r * 3 + 1] = a * sb + c * cb
      t[r * 3 + 2] = m[6 + r].toDouble()
    }
    val f = focalPx / step
    val hw = sw / 2.0
    val hh = sh / 2.0
    for (i in 0 until b.count) {
      val x = b.pos[i * 3].toDouble()
      val y = b.pos[i * 3 + 1].toDouble()
      val z = b.pos[i * 3 + 2] - EYE
      val front = -(t[6] * x + t[7] * y + t[8] * z)
      if (front < 0.05) continue
      val u = f * (t[0] * x + t[1] * y + t[2] * z) / front
      val v = -f * (t[3] * x + t[4] * y + t[5] * z) / front
      val px = hw + u - 0.5
      val py = hh + v - 0.5
      if (px < 0 || py < 0 || px >= sw - 1 || py >= sh - 1) continue
      // The middle of a view wins by far: views were taken a few centimetres apart and don't line up exactly.
      val rr = (u * u + v * v) / (hw * hw + hh * hh)
      val near = 1.0 - 0.95 * rr
      val g = (near * near * near).let { (it * it).toFloat() }
      val x0 = px.toInt()
      val y0 = py.toInt()
      val fx = (px - x0).toFloat()
      val fy = (py - y0).toFloat()
      val o = (y0 * sw + x0) * 3
      val below = o + sw * 3
      val w00 = (1 - fx) * (1 - fy) * g
      val w10 = fx * (1 - fy) * g
      val w01 = (1 - fx) * fy * g
      val w11 = fx * fy * g
      b.red[i] += small[o] * w00 + small[o + 3] * w10 + small[below] * w01 + small[below + 3] * w11
      b.green[i] += small[o + 1] * w00 + small[o + 4] * w10 + small[below + 1] * w01 + small[below + 4] * w11
      b.blue[i] += small[o + 2] * w00 + small[o + 5] * w10 + small[below + 2] * w01 + small[below + 5] * w11
      b.weight[i] += g
    }
    views++
  }

  /** NV21 to a small RGB picture (0..255 floats), averaging [step] x [step] pixels. */
  private fun shrink(nv21: ByteArray, w: Int, h: Int, step: Int, sw: Int, sh: Int): FloatArray {
    val out = FloatArray(sw * sh * 3)
    val chroma = w * h
    for (y in 0 until sh) for (x in 0 until sw) {
      var luma = 0
      for (j in 0 until step) {
        val row = (y * step + j) * w + x * step
        for (i in 0 until step) luma += nv21[row + i].toInt() and 0xFF
      }
      // one colour sample a block is enough: colour is already at half size
      val c = chroma + (((y * step + step / 2) / 2).coerceAtMost(h / 2 - 1)) * w + (((x * step + step / 2) / 2).coerceAtMost(w / 2 - 1)) * 2
      val vr = (nv21[c].toInt() and 0xFF) - 128
      val ub = (nv21[c + 1].toInt() and 0xFF) - 128
      val l = luma.toFloat() / (step * step)
      val o = (y * sw + x) * 3
      out[o] = (l + 1.402f * vr).coerceIn(0f, 255f)
      out[o + 1] = (l - 0.344f * ub - 0.714f * vr).coerceIn(0f, 255f)
      out[o + 2] = (l + 1.772f * ub).coerceIn(0f, 255f)
    }
    return out
  }

  private fun build(ctx: Context, onStep: (Int) -> Unit): Result? {
    // the sweep is over and the user is waiting
    Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT)
    val b = box ?: return null
    if (broken || views < MIN_VIEWS) return null
    val seen = (0 until b.count).filter { b.weight[it] > 0f }.toIntArray()
    if (seen.size < MIN_DISCS) return null

    // The sweep exposes for the glints, which leaves rooms dark. One gain for the whole picture keeps it truthful.
    val histogram = IntArray(256)
    for (i in seen) {
      val l = (0.3f * b.red[i] + 0.6f * b.green[i] + 0.1f * b.blue[i]) / b.weight[i]
      histogram[l.toInt().coerceIn(0, 255)]++
    }
    var bright = 255
    var above = histogram[255]
    while (bright > 1 && above < seen.size / 20) above += histogram[--bright]
    val gain = (205f / bright).coerceIn(1f, 3f)
    onStep(1)

    val lo = floatArrayOf(-HALF.toFloat(), -HALF.toFloat(), 0f)
    val hi = floatArrayOf(HALF.toFloat(), HALF.toFloat(), HEIGHT.toFloat())
    val rows = ceil(seen.size * 4.0 / RoomFiles.TEX_W).toInt()
    val rgb = IntArray(rows * RoomFiles.TEX_W) { 0xFF000000.toInt() }
    val colours = IntArray(seen.size)
    for ((k, i) in seen.withIndex()) {
      var high = 0
      var low = 0
      for (j in 0..2) {
        val q = ((b.pos[i * 3 + j] - lo[j]) / (hi[j] - lo[j]) * 65535f).roundToInt().coerceIn(0, 65535)
        high = high shl 8 or (q shr 8)
        low = low shl 8 or (q and 0xFF)
      }
      val s = gain / b.weight[i]
      val c = grey(b.red[i] * s) shl 16 or (grey(b.green[i] * s) shl 8) or grey(b.blue[i] * s)
      val side = b.side[i].toInt()
      val facing = FACING[side] shl 8 or (if (side == 5) SIZE_TOP else (if (side in 1..4) side * 32 else 0) + SIZE)
      colours[k] = c
      rgb[k * 4] = rgb[k * 4] or high
      rgb[k * 4 + 1] = rgb[k * 4 + 1] or low
      rgb[k * 4 + 2] = rgb[k * 4 + 2] or c
      rgb[k * 4 + 3] = rgb[k * 4 + 3] or facing
    }
    onStep(2)

    val thumb = thumbnail(b, seen, colours)
    onStep(3)
    if (cancelled) return null
    val id = RoomFiles.store(ctx, seen.size, lo, hi, floatArrayOf(0f, 0f, EYE.toFloat()), LIFT, rgb)
    onStep(STEPS)
    val used = views
    box = null
    return Result(id, thumb, used, seen.size)
  }

  private fun grey(v: Float) = v.roundToInt().coerceIn(0, 255)

  /** The room from outside at the design's angle (-34 and 33 degrees), as a small JPEG for lists. */
  private fun thumbnail(b: Box, seen: IntArray, colours: IntArray): String {
    val yaw = Math.toRadians(-34.0)
    val pitch = Math.toRadians(-33.0)
    val fwd = doubleArrayOf(sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), sin(pitch))
    val back = 9.0
    val focal = THUMB * 1.45
    val cx = -fwd[0] * back
    val cy = -fwd[1] * back
    val cz = 0.86 - fwd[2] * back
    val depth = FloatArray(seen.size)
    val order = ArrayList<Int>(seen.size)
    for (k in seen.indices) {
      val i = seen[k]
      val dx = b.pos[i * 3] - cx
      val dy = b.pos[i * 3 + 1] - cy
      val dz = b.pos[i * 3 + 2] - cz
      val facesUs = when (b.side[i].toInt()) { // walls and the ceiling between us and the room are left out
        0 -> true
        1 -> dx < 0
        2 -> dx > 0
        3 -> dy < 0
        4 -> dy > 0
        else -> false
      }
      if (!facesUs) continue
      depth[k] = (dx * fwd[0] + dy * fwd[1] + dz * fwd[2]).toFloat()
      order.add(k)
    }
    order.sortByDescending { depth[it] }
    val px = IntArray(THUMB * THUMB) { NIGHT }
    val lift = IntArray(256) { (255 * Math.pow(it / 255.0, LIFT)).roundToInt() }
    for (k in order) {
      val i = seen[k]
      val dx = b.pos[i * 3] - cx
      val dy = b.pos[i * 3 + 1] - cy
      val dz = b.pos[i * 3 + 2] - cz
      val x = dx * cos(yaw) - dy * sin(yaw)
      val flat = dx * sin(yaw) + dy * cos(yaw)
      val up = -flat * sin(pitch) + dz * cos(pitch)
      val sx = THUMB / 2 + x / depth[k] * focal
      val sy = THUMB / 2 - up / depth[k] * focal
      val r = max(1.0, PITCH * 0.75 * focal / depth[k])
      val c = colours[k]
      val argb = 0xFF000000.toInt() or (lift[c shr 16 and 0xFF] shl 16) or (lift[c shr 8 and 0xFF] shl 8) or lift[c and 0xFF]
      for (yy in max(0, (sy - r).roundToInt())..min(THUMB - 1, (sy + r).roundToInt())) {
        for (xx in max(0, (sx - r).roundToInt())..min(THUMB - 1, (sx + r).roundToInt())) px[yy * THUMB + xx] = argb
      }
    }
    val bmp = Bitmap.createBitmap(px, THUMB, THUMB, Bitmap.Config.ARGB_8888)
    val out = ByteArrayOutputStream()
    bmp.compress(Bitmap.CompressFormat.JPEG, 86, out)
    bmp.recycle()
    return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  }

  companion object {
    private const val TAG = "GLINT_ROOMPIC"
    /** Steps reported by [finish]: views painted and measured, discs made, small picture made, saved. */
    const val STEPS = 4
    /** The assumed room: 4 x 4 x 2.6 m, seen from its middle at 1.5 m. */
    const val HALF = 2.0
    const val HEIGHT = 2.6
    const val EYE = 1.5
    private const val PITCH = 0.035
    private const val PITCH_TOP = 0.06
    /** Disc sizes as exponents of the format (0.005 x 1.11^n m): just big enough to close the gaps between points. */
    private const val SIZE = 17
    private const val SIZE_TOP = 22
    private const val LIFT = 0.85
    private const val MAX_QUEUED = 2
    private const val MIN_VIEWS = 4
    private const val MIN_DISCS = 4000
    private const val MAX_BUILD_S = 12L
    private const val THUMB = 288
    private const val NIGHT = 0xFF050807.toInt()
    /** Octahedral directions of [Box.side]: up; the walls face +x, -x, +y, -y; down. */
    private val FACING = intArrayOf(0x8080, 0xFF80, 0x0080, 0x80FF, 0x8000, 0xFFFF)

    /**
     * Where a direction from the middle of the assumed room meets its walls, floor or ceiling: a find's place in the
     * picture. NOT a measured position, so never make a distance from it.
     */
    fun place(relBearing: Double, elevation: Double): DoubleArray {
      val b = Math.toRadians(relBearing)
      val e = Math.toRadians(elevation)
      val d = doubleArrayOf(cos(e) * sin(b), cos(e) * cos(b), sin(e))
      fun reach(v: Double, room: Double) = if (abs(v) < 1e-9) Double.MAX_VALUE else room / abs(v)
      val t = min(min(reach(d[0], HALF), reach(d[1], HALF)), reach(d[2], if (d[2] > 0) HEIGHT - EYE else EYE))
      return doubleArrayOf(d[0] * t, d[1] * t, EYE + d[2] * t)
    }
  }
}
