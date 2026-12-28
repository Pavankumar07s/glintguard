package expo.modules.glint

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.os.Process
import android.os.SystemClock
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
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.DeflaterOutputStream
import java.util.zip.Inflater
import kotlin.coroutines.ContinuationInterceptor
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The sharp picture of a room (docs/ROOMVIEW.md 5.4): a band all the way round, seen from where the person stood. Column
 * u = fract(rel / 360), so the left edge is the start of the scan; row v = (topDeg - elevation) / heightDeg. Plain sRGB,
 * the room's `lift` still to be applied.
 */
class PanoSource(
  /** px of the whole band: width = 360 degrees, height a multiple of 16 */
  val width: Int, val height: Int,
  /** elevation of the first row, and how far down the rows go in even steps */
  val topDeg: Float, val heightDeg: Float,
  /** real picture px a degree, for the zoom limit */
  val ppd: Float,
  /** JPEG, the whole band, 2048 wide */
  val preview: ByteArray,
  /** PNG, 8 bit grey, 512 x 96, 0 = no view saw it */
  val seen: ByteArray,
  /** JPEG, left to right, each 1024 wide */
  val tiles: List<ByteArray>,
  /** how far everything is, an estimate. Null = no depth model, it didn't work that time, or a picture from before it */
  val depth: RoomDepth? = null,
)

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
  /** the sharp picture. Null = a room from before it, or one where it didn't work */
  val pano: PanoSource? = null,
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
  /** First bytes of an entry with a sharp picture; one without starts with "{". */
  private const val MAGIC = "GRM2"
  /** The same with a map of distances as its last part (docs/ROOM3D.md 4.1). */
  private const val MAGIC_DEPTH = "GRM3"
  /** An entry never gets bigger than this: the sharp picture is left out then. */
  private const val MAX_ENTRY = 8_000_000
  private const val TILE_W = 1024
  private const val TAG = "GLINT_ROOMPIC"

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
    fresh?.let { if (it.id == id) return model(it.header, it.discs, it.pano) }
    val plain = onVault { Vault.plainDoc(ctx, id) } ?: throw IllegalStateException("This room picture is gone")
    val deep = starts(plain, MAGIC_DEPTH)
    if (!deep && !starts(plain, MAGIC)) {
      val o = JSONObject(plain.toString(Charsets.UTF_8))
      if (o.getInt("v") != 1) throw IllegalStateException("Made by a newer version of the app")
      return model(o, Base64.decode(o.getString("png"), Base64.DEFAULT), null)
    }
    val size = if (plain.size < 8) -1 else ByteBuffer.wrap(plain, 4, 4).int // big endian
    if (size !in 2..plain.size - 8) throw IllegalStateException("The room picture is damaged")
    val o = JSONObject(String(plain, 8, size, Charsets.UTF_8))
    if (o.getInt("v") != if (deep) 3 else 2) throw IllegalStateException("Made by a newer version of the app")
    var discs: ByteArray? = null
    var preview: ByteArray? = null
    var seen: ByteArray? = null
    var far: ByteArray? = null
    val tiles = ArrayList<ByteArray>()
    var at = 8 + size
    val parts = o.getJSONArray("parts")
    for (k in 0 until parts.length()) {
      val p = parts.getJSONObject(k)
      val len = p.getInt("len")
      if (len < 0 || len > plain.size - at) throw IllegalStateException("The room picture is damaged")
      fun part() = plain.copyOfRange(at, at + len)
      when (p.getString("k")) { // others are from a newer version
        "discs" -> discs = part()
        "preview" -> preview = part()
        "seen" -> seen = part()
        "tile" -> tiles.add(part())
        "depth" -> far = part()
      }
      at += len
    }
    val b = o.optJSONObject("pano")
    // Without a complete band the discs are still a room.
    val pano = if (b == null || preview == null || seen == null) null else band(b, preview, seen, tiles, runCatching { depth(o.optJSONObject("depth"), far) }.getOrNull())
    return model(o, discs ?: throw IllegalStateException("The room picture is damaged"), pano)
  }

  /** Null = there is none, or it is damaged: the band is a room without it. */
  private fun depth(o: JSONObject?, packed: ByteArray?): RoomDepth? {
    if (o == null || packed == null) return null
    val w = o.getInt("w")
    val h = o.getInt("h")
    if (w !in 1..DepthMath.MAP_W || h !in 1..DepthMath.MAP_W) return null
    val raw = ByteArray(w * h * 2)
    val from = Inflater()
    try {
      from.setInput(packed)
      var n = 0
      while (n < raw.size) {
        val k = from.inflate(raw, n, raw.size - n)
        if (k <= 0) return null
        n += k
      }
    } finally {
      from.end()
    }
    val mm = ShortArray(w * h)
    ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(mm)
    val ceil = if (o.isNull("ceil")) null else o.getDouble("ceil").toFloat()
    return RoomDepth(w, h, mm, o.getDouble("floor").toFloat(), ceil, o.getDouble("eye").toFloat(), o.optString("by", "floor"),
      o.optJSONArray("open")?.let { a -> IntArray(a.length()) { a.getInt(it) } } ?: IntArray(0))
  }

  private fun packed(d: RoomDepth): ByteArray {
    val raw = ByteBuffer.allocate(d.mm.size * 2).order(ByteOrder.LITTLE_ENDIAN)
    raw.asShortBuffer().put(d.mm)
    return ByteArrayOutputStream().also { out -> DeflaterOutputStream(out).use { it.write(raw.array()) } }.toByteArray()
  }

  private fun band(o: JSONObject, preview: ByteArray, seen: ByteArray, tiles: List<ByteArray>, depth: RoomDepth?): PanoSource? {
    val w = o.optInt("width")
    val h = o.optInt("height")
    val top = o.optDouble("topDeg").toFloat()
    val high = o.optDouble("heightDeg").toFloat()
    val ppd = o.optDouble("ppd").toFloat()
    val fine = w > 0 && w == tiles.size * TILE_W && h in 16..4096 && h % 16 == 0 && top > -90f && top <= 90f && high > 0f && high <= 180f && ppd > 0f
    return if (fine) PanoSource(w, h, top, high, ppd, preview, seen, tiles, depth) else null // NaN is not fine either
  }

  private fun starts(a: ByteArray, with: String) = a.size >= with.length && with.indices.all { a[it] == with[it].code.toByte() }

  /** [o] has n, lo, hi, eye and lift, the same in all versions. */
  private fun model(o: JSONObject, png: ByteArray, pano: PanoSource?): RoomModel {
    val n = o.getInt("n")
    val lo = floats(o.getJSONArray("lo"))
    val hi = floats(o.getJSONArray("hi"))
    val (px, h) = pixels(png, n)
    val dx = (hi[0] - lo[0]).toDouble()
    val dy = (hi[1] - lo[1]).toDouble()
    val dz = (hi[2] - lo[2]).toDouble()
    // the sample rooms' own distances are all close to 0.15 x the room's diagonal
    val fit = 0.15 * sqrt(dx * dx + dy * dy + dz * dz)
    val centre = floatArrayOf((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2] + 0.33f * (hi[2] - lo[2]))
    return RoomModel(n, lo, hi, floats(o.getJSONArray("eye")), centre, fit, o.getDouble("lift"), TEX_W, h, px, pano)
  }

  /** The picture that was just made, so the first look at it doesn't wait for the vault. Only one, and only until it is deleted. */
  private class Fresh(val id: String, val header: JSONObject, val discs: ByteArray, val pano: PanoSource)
  @Volatile private var fresh: Fresh? = null

  /** The entry has gone (null = perhaps all of them): its picture must not stay in memory. */
  fun forget(id: String? = null) {
    RoomLater.forget(id)
    if (id == null || fresh?.id == id) fresh = null
  }

  class Stored(val id: String, /** false: it holds the discs only */ val sharp: Boolean)

  /**
   * [rgb]: TEX_W wide, 0xFFrrggbb. Without [pano] the entry is version 1, as it always was. [keep] is asked once it is in the
   * vault, on the vault's thread: false = nobody waits for it any more. Then it is deleted, and this gives null.
   */
  fun store(
    ctx: Context, count: Int, lo: FloatArray, hi: FloatArray, eye: FloatArray, lift: Double, rgb: IntArray, pano: RoomPano.Result?,
    keep: () -> Boolean,
  ): Stored? {
    // Opaque pixels go through PNG unchanged: nothing is premultiplied and no colour profile is applied.
    val bmp = Bitmap.createBitmap(rgb, TEX_W, rgb.size / TEX_W, Bitmap.Config.ARGB_8888)
    val png = ByteArrayOutputStream()
    val ok = bmp.compress(Bitmap.CompressFormat.PNG, 100, png)
    bmp.recycle()
    if (!ok) throw IllegalStateException("The picture could not be packed")
    val id = PREFIX + UUID.randomUUID().toString().replace("-", "")
    fun header(v: Int) = JSONObject()
      .put("v", v).put("n", count).put("lo", array(lo)).put("hi", array(hi)).put("eye", array(eye)).put("lift", lift)
    if (pano != null) {
      val discs = png.toByteArray()
      var head = header(if (pano.source.depth != null) 3 else 2)
      var entry = try {
        pack(head, discs, pano, pano.source.depth)
      } catch (e: OutOfMemoryError) {
        null
      }
      if (entry == null && pano.source.depth != null) { // a sharp picture without distances is still better than none
        head = header(2)
        entry = try {
          pack(head, discs, pano, null)
        } catch (e: OutOfMemoryError) {
          null
        }
      }
      val whole = entry
      val headed = head
      if (whole != null) {
        val kept = onVault {
          Vault.writeBytes(ctx, id, whole)
          // on the vault's thread: "delete everything" can't come between the two
          if (keep()) { fresh = Fresh(id, headed, discs, pano.source); true } else { Vault.delete(ctx, id); false }
        }
        return if (kept) Stored(id, true) else null
      }
      Log.w(TAG, "no room for the sharp picture")
    }
    val text = header(1).put("png", Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP)).toString()
    val kept = onVault {
      Vault.write(ctx, id, text)
      keep().also { if (!it) Vault.delete(ctx, id) }
    }
    return if (kept) Stored(id, false) else null
  }

  private fun about(d: RoomDepth, bytes: Int) = JSONObject().put("w", d.w).put("h", d.h).put("bytes", bytes).put("floor", d.floor.toDouble())
    .put("ceil", d.ceil?.toDouble() ?: JSONObject.NULL).put("eye", d.eye.toDouble()).put("by", d.by)
    .put("open", JSONArray().also { a -> d.open.forEach { a.put(it) } })

  /**
   * Gives a stored sharp picture that has no distances its map; everything else in it stays, byte for byte. [keep] is asked last, on
   * the vault's thread. False = the picture has gone, isn't such a one, would get too big, or nobody wants it any more. Slow.
   */
  fun addDepth(ctx: Context, id: String, d: RoomDepth, keep: () -> Boolean): Boolean {
    require(id.startsWith(PREFIX)) { "Not a room picture" }
    val far = packed(d)
    return onVault { // read and written in one go: a picture that is deleted in the meantime can't come back
      val old = Vault.plainDoc(ctx, id) ?: return@onVault false
      val size = if (old.size < 8 || !starts(old, MAGIC)) -1 else ByteBuffer.wrap(old, 4, 4).int
      if (size !in 2..old.size - 8) return@onVault false
      val head = JSONObject(String(old, 8, size, Charsets.UTF_8))
      head.put("v", 3).put("depth", about(d, far.size)).getJSONArray("parts").put(JSONObject().put("k", "depth").put("len", far.size))
      val h = head.toString().toByteArray(Charsets.UTF_8)
      val from = 8 + size
      val all = 8 + h.size + old.size - from + far.size
      if (all > MAX_ENTRY || !keep()) return@onVault false
      val out = ByteBuffer.allocate(all).put(MAGIC_DEPTH.toByteArray(Charsets.US_ASCII)).putInt(h.size).put(h).put(old, from, old.size - from).put(far)
      Vault.writeBytes(ctx, id, out.array())
      fresh?.let { f ->
        if (f.id == id) fresh = Fresh(id, head, f.discs, f.pano.run { PanoSource(width, height, topDeg, heightDeg, ppd, preview, seen, tiles, d) })
      }
      true
    }
  }

  /** "GRM2" or, with [depth], "GRM3"; length of the header (4, big endian), header, the parts one after the other. Null = too big. */
  private fun pack(head: JSONObject, discs: ByteArray, pano: RoomPano.Result, depth: RoomDepth?): ByteArray? {
    val s = pano.source
    val far = depth?.let { packed(it) }
    val parts = listOf("discs" to discs, "preview" to s.preview, "seen" to s.seen) + s.tiles.map { "tile" to it } +
      (if (far == null) emptyList() else listOf("depth" to far))
    if (depth != null && far != null) {
      head.put("depth", about(depth, far.size))
    }
    head.put("pano", JSONObject()
      .put("width", s.width).put("height", s.height).put("topDeg", s.topDeg.toDouble()).put("heightDeg", s.heightDeg.toDouble())
      .put("ppd", s.ppd.toDouble()).put("views", pano.views).put("rhoMedian", pano.rhoMedian))
    head.put("patches", JSONArray()) // the place for a later zoom picture
    head.put("parts", JSONArray().also { a -> parts.forEach { (k, b) -> a.put(JSONObject().put("k", k).put("len", b.size)) } })
    val h = head.toString().toByteArray(Charsets.UTF_8)
    val size = 8 + h.size + parts.sumOf { it.second.size }
    if (size > MAX_ENTRY) return null
    val out = ByteBuffer.allocate(size).put((if (depth != null) MAGIC_DEPTH else MAGIC).toByteArray(Charsets.US_ASCII)).putInt(h.size).put(h)
    parts.forEach { out.put(it.second) }
    return out.array()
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
  class Result(val id: String, val thumb: String, val views: Int, val discs: Int, /** the entry has the sharp picture */ val sharp: Boolean)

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

  /** Views that are not painted yet. */
  val waiting get() = queued.get()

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

  /** From any thread, also while [finish] waits: that then has no picture, at once. One that is stored already stays. */
  fun cancel() {
    if (!drop()) return
    exec.shutdownNow().forEach { (it as? Future<*>)?.cancel(false) } // [finish] must not wait for what never starts
  }

  private var stored = false // guarded by this

  /** The picture is in the vault, and from here on somebody waits for it. False = nobody does: it has to go again. */
  @Synchronized private fun keep(): Boolean {
    if (cancelled) return false
    stored = true
    return true
  }

  /** False = too late, it is stored and will be told. */
  @Synchronized private fun drop(): Boolean {
    if (stored) return false
    cancelled = true
    return true
  }

  /**
   * Builds and stores the picture. Blocks: call it off the camera and main threads. [onStep] gets (done, [STEPS]) as each
   * real step ends. Null = too little was seen, [deadlineMs] (SystemClock.elapsedRealtime) has passed, or it failed; the
   * scan's finds don't depend on it. [pano] goes into the same entry.
   */
  fun finish(ctx: Context, pano: RoomPano.Result?, deadlineMs: Long, onStep: (Int) -> Unit): Result? {
    val f = try {
      exec.submit(Callable { build(ctx, pano, onStep) })
    } catch (e: Exception) {
      return null
    }
    exec.shutdown()
    return try {
      f.get(max(1L, deadlineMs - SystemClock.elapsedRealtime()), TimeUnit.MILLISECONDS)
    } catch (e: Exception) {
      Log.w(TAG, "no picture: ${(e.cause ?: e).javaClass.simpleName}")
      cancel()
      // Stored in the very last moment: then it only has to come back from the vault's thread
      if (cancelled || e !is TimeoutException) null else runCatching { f.get(1, TimeUnit.SECONDS) }.getOrNull()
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

  private fun build(ctx: Context, pano: RoomPano.Result?, onStep: (Int) -> Unit): Result? {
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

    val thumb = pano?.let { sharpThumbnail(it.source) } ?: thumbnail(b, seen, colours)
    onStep(3)
    if (cancelled) return null
    val stored = RoomFiles.store(ctx, seen.size, lo, hi, floatArrayOf(0f, 0f, EYE.toFloat()), LIFT, rgb, pano, ::keep) ?: return null
    onStep(STEPS)
    val used = views
    box = null
    return Result(stored.id, thumb, used, seen.size, stored.sharp)
  }

  private fun grey(v: Float) = v.roundToInt().coerceIn(0, 255)

  /** Both thumbnails look at the room from outside at the design's angle (-34 and 33 degrees). */
  private object ThumbView {
    val yaw = Math.toRadians(-34.0)
    val pitch = Math.toRadians(-33.0)
    val fwd = doubleArrayOf(sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), sin(pitch))
    val back = 9.0
    val focal = THUMB * 1.45
    val cx = -fwd[0] * back
    val cy = -fwd[1] * back
    val cz = 0.86 - fwd[2] * back
  }

  /** The same view of the box as [thumbnail], coloured from the band. Null = it can't be read: the discs do. */
  private fun sharpThumbnail(pano: PanoSource): String? = try {
    val v = ThumbView
    val small = decode(pano.preview, 2) // 1024 wide: about two pixels of it for each of ours
    val seen = decode(pano.seen, 1)
    val lift = IntArray(256) { (255 * Math.pow(it / 255.0, LIFT)).roundToInt() }
    val px = IntArray(THUMB * THUMB)
    val right = doubleArrayOf(cos(v.yaw), -sin(v.yaw), 0.0)
    val up = doubleArrayOf(-sin(v.pitch) * sin(v.yaw), -sin(v.pitch) * cos(v.yaw), cos(v.pitch))
    val from = doubleArrayOf(v.cx, v.cy, v.cz)
    val lo = doubleArrayOf(-HALF, -HALF, 0.0)
    val hi = doubleArrayOf(HALF, HALF, HEIGHT)
    val dir = DoubleArray(3)
    /** What a ray meets where it leaves the box: the walls away from us and the floor. */
    fun colour(sx: Double, sy: Double): Int {
      var enter = 0.0
      var leave = Double.MAX_VALUE
      for (k in 0..2) {
        dir[k] = v.fwd[k] + right[k] * (sx - THUMB / 2) / v.focal + up[k] * (THUMB / 2 - sy) / v.focal
        if (abs(dir[k]) < 1e-9) continue // this view has no ray along a wall
        val a = (lo[k] - from[k]) / dir[k]
        val b = (hi[k] - from[k]) / dir[k]
        enter = max(enter, min(a, b))
        leave = min(leave, max(a, b))
      }
      if (leave <= enter) return NIGHT
      val x = from[0] + dir[0] * leave
      val y = from[1] + dir[1] * leave
      val z = from[2] + dir[2] * leave - EYE
      val turn = Math.toDegrees(atan2(x, y)) / 360
      val u = turn - floor(turn)
      val t = (pano.topDeg - Math.toDegrees(atan2(z, hypot(x, y)))) / pano.heightDeg
      if (t < 0 || t >= 1) return NIGHT
      if (seen.at(u, t) and 0xFF < 128) return NIGHT
      val c = small.at(u, t)
      return (lift[c shr 16 and 0xFF] shl 16) or (lift[c shr 8 and 0xFF] shl 8) or lift[c and 0xFF]
    }
    for (y in 0 until THUMB) for (x in 0 until THUMB) {
      var r = 0
      var g = 0
      var b = 0
      for (k in 0..3) {
        val c = colour(x + 0.25 + 0.5 * (k and 1), y + 0.25 + 0.5 * (k shr 1))
        r += c shr 16 and 0xFF
        g += c shr 8 and 0xFF
        b += c and 0xFF
      }
      px[y * THUMB + x] = 0xFF000000.toInt() or (r / 4 shl 16) or (g / 4 shl 8) or b / 4
    }
    jpegUri(px)
  } catch (e: Throwable) { // incl. OutOfMemoryError
    Log.w(TAG, "thumbnail from the discs: ${e.javaClass.simpleName}")
    null
  }

  private class Pixels(val w: Int, val h: Int, val argb: IntArray) {
    fun at(u: Double, t: Double) = argb[(t * h).toInt().coerceIn(0, h - 1) * w + (u * w).toInt().coerceIn(0, w - 1)]
  }

  private fun decode(file: ByteArray, every: Int): Pixels {
    val opts = BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inScaled = false
      inSampleSize = every
    }
    val b = BitmapFactory.decodeByteArray(file, 0, file.size, opts) ?: throw IllegalStateException("not a picture")
    try {
      return Pixels(b.width, b.height, IntArray(b.width * b.height).also { b.getPixels(it, 0, b.width, 0, 0, b.width, b.height) })
    } finally {
      b.recycle()
    }
  }

  /** The room from outside, as a small JPEG for lists. */
  private fun thumbnail(b: Box, seen: IntArray, colours: IntArray): String {
    val v = ThumbView
    val (yaw, pitch) = v.yaw to v.pitch
    val fwd = v.fwd
    val focal = v.focal
    val (cx, cy, cz) = Triple(v.cx, v.cy, v.cz)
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
    return jpegUri(px)
  }

  private fun jpegUri(px: IntArray): String {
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
    /** From the end of the analysis, and of the depth model where there is one: the sharp picture may take this long, everything together this long. */
    const val BAND_MS = 8_000L
    const val ALL_MS = 12_000L
    /** A room with a sharp picture has at least this long for the rest: discs, small picture, and sealing a few MB. */
    const val STORE_MS = 7_000L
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

    /** The same with a distance from the map (docs/ROOM3D.md 4.3): on the surface that is really there. */
    fun place(relBearing: Double, elevation: Double, metres: Double): DoubleArray {
      val b = Math.toRadians(relBearing)
      val e = Math.toRadians(elevation)
      return doubleArrayOf(metres * cos(e) * sin(b), metres * cos(e) * cos(b), EYE + metres * sin(e))
    }
  }
}
