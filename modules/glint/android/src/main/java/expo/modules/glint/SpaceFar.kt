package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import org.opencv.video.DISOpticalFlow
import java.io.Closeable
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The grid of the distances: [W] cells round from bearing 0, [H] rows from [TOP] degrees downwards, [DEG] degrees each. Row by row, bearing first: cell = y * W + x.
 * Room as in SphereGeo: x right of the turn's start, y ahead, z up, metres from the standing point.
 */
internal object SpaceGrid {
  const val DEG = 0.5
  const val TOP = 18.0
  const val W = 720
  const val H = 172
  /** distances tried for each cell */
  const val STEPS = 96
  const val RAD = PI / 180

  /** Middle of a column, a row, in degrees. */
  fun bearing(x: Int) = (x + 0.5) * DEG
  fun elevation(y: Int) = TOP - (y + 0.5) * DEG

  /**
   * The ways (x, y, z, 1 long) of the middles of a sheet that goes all round: [perDeg] cells a degree, [rows] rows from [top] degrees downwards. Three numbers for each cell.
   */
  fun ways(perDeg: Double, rows: Int, top: Double = TOP): FloatArray {
    val w = (360 * perDeg).roundToInt()
    val out = FloatArray(w * rows * 3)
    val s = DoubleArray(w) { sin((it + 0.5) / perDeg * RAD) }
    val c = DoubleArray(w) { cos((it + 0.5) / perDeg * RAD) }
    var o = 0
    for (y in 0 until rows) {
      val e = (top - (y + 0.5) / perDeg) * RAD
      for (x in 0 until w) {
        out[o++] = (s[x] * cos(e)).toFloat()
        out[o++] = (c[x] * cos(e)).toFloat()
        out[o++] = sin(e).toFloat()
      }
    }
    return out
  }
}

/**
 * The finished sphere, asked by direction: the band, and over it the round picture of what lies below, laid out as in [SpherePainted]. Nothing is copied: the Mats
 * stay the caller's and must live as long as this. From any thread.
 */
internal class SpaceLook(private val band: Mat, /** elevation of its upper edge */ private val bandTop: Double, private val disc: Mat?, discOn: Mat?) {
  constructor(p: SpherePainted) : this(p.band, p.top, p.disc, p.discOn)

  private val bandW = band.cols()
  private val bandH = band.rows()
  private val perDeg = bandW / 360.0
  private val onW = discOn?.cols() ?: 0
  private val on = discOn?.let { m -> ByteArray(onW * onW).also { m.get(0, 0, it) } }
  /** px of the round picture a degree */
  private val round = (disc?.cols() ?: 0) / (2 * SpherePaint.EDGE)

  /**
   * The picture laid out by direction: RGB, 8 bit, 360 * [perDeg] wide, [rows] rows from [top] degrees downwards. Each pixel is the mean of what it covers
   * (as INTER_AREA). Python's picture(k, kh) = sheet(k, kh). Above the band its first row goes on. Belongs to who asked. Ask from outside of [crew]'s jobs.
   */
  fun sheet(perDeg: Int, rows: Int, top: Double = SpaceGrid.TOP, crew: Crew = Crew(null)): Mat {
    if (perDeg != 4 || rows > KEPT || top != SpaceGrid.TOP) return made(perDeg, rows, top, crew)
    // nearly every step asks for this one
    val all = synchronized(this) {
      kept ?: made(perDeg, KEPT, top, crew).let { m -> try { ByteArray(KEPT * m.cols() * 3).also { m.get(0, 0, it) } } finally { m.release() } }.also { kept = it }
    }
    return Mat(rows, 360 * perDeg, CvType.CV_8UC3).also { it.put(0, 0, all, 0, rows * 360 * perDeg * 3) }
  }

  private var kept: ByteArray? = null

  private fun made(perDeg: Int, rows: Int, top: Double, crew: Crew): Mat = Bag().use { b ->
    // laid out finer first, then the mean
    val m = max(1, ceil(FINE / perDeg).toInt())
    val w = 360 * perDeg * m
    val fine = perDeg * m.toDouble()
    val sin = FloatArray(w) { sin((it + 0.5) / fine * SpaceGrid.RAD).toFloat() }
    val cos = FloatArray(w) { cos((it + 0.5) / fine * SpaceGrid.RAD).toFloat() }
    val out = b.add(Mat(rows, 360 * perDeg, CvType.CV_8UC3))
    crew.each((rows + PART - 1) / PART) { part ->
      val from = part * PART
      val many = min(PART, rows - from)
      Bag().use { g ->
        val big = if (m == 1) null else g.add(Mat(many * m, w, CvType.CV_8UC3))
        val to = g.add(out.rowRange(from, from + many))
        lay(w, many * m, big ?: to) { y, l ->
          val e = top - (from * m + y + 0.5) / fine
          l.high = e
          if (y == 0) for (x in 0 until w) l.across[x] = ((x + 0.5) / fine * this.perDeg - 0.5).toFloat()
          l.down.fill(((bandTop - e) * this.perDeg - 0.5).toFloat())
          val r = ((90 + e) * round).toFloat()
          if (e <= SpherePaint.EDGE - 90) for (x in 0 until w) {
            l.right[x] = r * sin[x]
            l.ahead[x] = r * cos[x]
          }
        }
        if (big != null) Imgproc.resize(big, to, to.size(), 0.0, 0.0, Imgproc.INTER_AREA)
      }
    }
    b.keep(out)
  }

  /** Colours in many directions, degrees, read between the pixels: R, G, B of each, 0..255. */
  fun colours(bearing: FloatArray, elevation: FloatArray): ByteArray = Bag().use { b ->
    val n = bearing.size
    val w = 1024
    val h = (n + w - 1) / w
    if (n == 0) return ByteArray(0)
    val out = b.add(Mat(h, w, CvType.CV_8UC3))
    lay(w, h, out) { y, l ->
      l.high = -90.0
      for (x in 0 until w) {
        val k = min(y * w + x, n - 1)
        val a = bearing[k].toDouble()
        val e = elevation[k].toDouble()
        l.across[x] = ((a - 360 * kotlin.math.floor(a / 360)) * perDeg - 0.5).toFloat()
        l.down[x] = ((bandTop - e) * perDeg - 0.5).toFloat()
        val r = (90 + e) * round
        l.right[x] = (r * sin(a * SpaceGrid.RAD)).toFloat()
        l.ahead[x] = (r * cos(a * SpaceGrid.RAD)).toFloat()
      }
    }
    ByteArray(w * h * 3).also { out.get(0, 0, it) }.copyOf(3 * n)
  }

  /** One row of places: on the band, px, and on the round picture, px right of and ahead of its middle. [high]: no place of the row lies lower than this, degrees. */
  private class Line(w: Int) {
    val across = FloatArray(w)
    val down = FloatArray(w)
    val right = FloatArray(w)
    val ahead = FloatArray(w)
    var high = -90.0
  }

  /** Fills [out], [w] x [h]. [places] says where each row looks. */
  private inline fun lay(w: Int, h: Int, out: Mat, places: (Int, Line) -> Unit) = Bag().use { b ->
    val none = b.mat()
    val line = Line(w)
    val at = b.add(Mat(h, w, CvType.CV_32FC2))
    val low = b.add(Mat(h, w, CvType.CV_32FC2))
    val put = FloatArray(2 * w)
    val cover = ByteArray(w * h)
    val any = BooleanArray(h)
    val half = (disc?.cols() ?: 0) / 2f
    val rim = ((SpherePaint.EDGE - 0.1) * round).toFloat().let { it * it }
    for (y in 0 until h) {
      places(y, line)
      for (x in 0 until w) {
        put[2 * x] = line.across[x]
        put[2 * x + 1] = line.down[x].coerceIn(0f, bandH - 1f)
      }
      at.put(y, 0, put)
      if (on == null || line.high > SpherePaint.EDGE - 90) continue
      for (x in 0 until w) {
        val u = line.right[x]
        val v = line.ahead[x]
        put[2 * x] = half + u - 0.5f
        put[2 * x + 1] = half - v - 0.5f
        if (u * u + v * v > rim) continue
        val c = covers((half + u) / (2 * half) * onW - 0.5f, (half - v) / (2 * half) * onW - 0.5f, on)
        cover[y * w + x] = c.toByte()
        if (c != 0) any[y] = true
      }
      low.put(y, 0, put)
    }
    // the rows go round
    Imgproc.remap(band, out, at, none, Imgproc.INTER_LINEAR, Core.BORDER_WRAP)
    val first = any.indexOf(true)
    if (first < 0) return@use
    val last = any.lastIndexOf(true) + 1
    val laid = b.mat()
    Imgproc.remap(disc!!, laid, b.add(low.rowRange(first, last)), none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    val a = ByteArray(3 * w)
    val c = ByteArray(3 * w)
    for (y in first until last) {
      if (!any[y]) continue
      out.get(y, 0, a)
      laid.get(y - first, 0, c)
      for (x in 0 until w) {
        val k = cover[y * w + x].toInt() and 255
        if (k != 0) for (o in 3 * x until 3 * x + 3) a[o] = (((a[o].toInt() and 255) * (255 - k) + (c[o].toInt() and 255) * k + 127) / 255).toByte()
      }
      out.put(y, 0, a)
    }
  }

  /** How much of the band the round picture covers there, 0..255. */
  private fun covers(x: Float, y: Float, on: ByteArray): Int {
    val u = x.coerceIn(0f, onW - 1.001f)
    val v = y.coerceIn(0f, onW - 1.001f)
    val i = u.toInt()
    val j = v.toInt()
    val f = u - i
    val g = v - j
    val o = j * onW + i
    fun a(k: Int) = (on[k].toInt() and 255).toFloat()
    return ((a(o) * (1 - f) + a(o + 1) * f) * (1 - g) + (a(o + onW) * (1 - f) + a(o + onW + 1) * f) * g + 0.5f).toInt()
  }

  private companion object {
    /** a sheet is laid out with at least this many px a degree before the mean is taken; the band has 22.8 */
    const val FINE = 16.0
    /** rows of the sheet of 4 px a degree that is kept */
    const val KEPT = 360
    /** rows of a sheet made in one go */
    const val PART = 24
  }
}

/** What the photos say about each of the [SpaceGrid.STEPS] distances: 1 / distance of step d is [rho0] + d * [step]. */
internal class SpaceVotes(
  /** cell * STEPS + d: 0..255 (as a byte), large = the photos don't agree there */
  val cost: ByteArray,
  /** each cell: 0..1, how much there is to compare */
  val conf: FloatArray,
  /** each cell: the photo that shows it first, -1 = none */
  val first: IntArray,
  val rho0: Float, val step: Float,
)

/** Distances straight from the photos, each cell: 1 / distance, and how much worse the next best is. */
internal class SpaceRaw(val rho: FloatArray, val sure: FloatArray)

/**
 * The distances in the sphere's own directions ([SpaceGrid]), bounded by the room. All arrays cell by cell.
 */
internal class SpaceDeep(
  /** 1 / distance (straight from the eye), in metres of the room: never behind a wall or under the floor */
  val rho: FloatArray,
  /** metres it stands off its wall or floor, straight away from that */
  val off: FloatArray,
  /** 1 / distance of the empty room, and which side it is: 0..3 = wall, 4 = floor */
  val shell: FloatArray, val which: ByteArray,
  /** 0..1: how much there was to compare; and how much worse the next best distance is */
  val conf: FloatArray, val sure: FloatArray,
  /** ln of the photos' size against the room: a place at 1 / distance r of the room lies at step (r * exp(cor) - rho0) / step of [cost] */
  val cor: FloatArray,
  /** what the photos say, moved into the sphere's directions, without any bounds: as [SpaceVotes.cost] (vols.npy) */
  val cost: ByteArray, val rho0: Float, val step: Float,
  /** each column: metres on the floor to the foot of what stands there, NaN = nothing */
  val foot: FloatArray,
  /**
   * numbers for the log: moved50, moved95 = degrees between the photos' and the sphere's directions; size10, size50, size90 = the photos' distances against the room
   * (about 1; far from it = room and photos do not belong together); off = share of cells more than 10 cm before their wall or floor; ms .. = time
   */
  val signs: Map<String, Double>,
) {
  /** all tried 1 / distances */
  val tried get() = DoubleArray(SpaceGrid.STEPS) { rho0.toDouble() + it * step.toDouble() }
}

/**
 * How far everything is from the standing point. In this order:
 *   val far = SpaceFar(solved, view, crew, check)
 *   far.votes()                                  // slowest: every direction, 96 distances, the photos asked whether they agree (mvs.py)
 *   far.first()                                  // distances from that alone (sgm.py)
 *   far.deep(look, walls, away, ground, diff)    // with the room of SpaceRoom (deep.py)
 *   far.close()                                  // the photos and the votes go
 * votes and first need no room: SpaceRoom can work before, after, or not at all.
 * [view]: as SphereIn.view: any size of the same photo, grey or RGB. Each is asked once.
 */
internal class SpaceFar(private val s: SphereSolved, private val view: (Int) -> Mat, private val crew: Crew, private val check: () -> Unit) : Closeable {
  private val n = s.cams.size
  private val f = s.lens.f
  /** the photos are used half as large, grey, without the bend of the lens */
  private val hw = s.lens.w / 2
  private val hh = s.lens.h / 2
  /** and to compare them a quarter */
  private val qw = hw / 2
  private val qh = hh / 2
  private val grey = arrayOfNulls<Mat>(n)
  private var votes: SpaceVotes? = null
  private var raw: SpaceRaw? = null

  override fun close() {
    for (k in grey.indices) { grey[k]?.release(); grey[k] = null }
    votes = null
    raw = null
  }

  // ---- 1: the photos vote ----

  fun votes(): SpaceVotes {
    votes?.let { return it }
    if (s.ground > -0.3 || n !in 3..250) error("no floor below the eye, or no photos")
    val far = 1 / (3.1 * abs(s.ground))
    val near = 1 / (0.33 * abs(s.ground))
    val rho0 = far.toFloat()
    val step = ((near - far) / (D - 1)).toFloat()
    val sharp = arrayOfNulls<ShortArray>(n)
    val way = unbend()
    try { crew.each(n) { k -> check(); sharp[k] = read(k, way) } } finally { way.release() }
    val first = firstPhoto()
    val cost = ByteArray(W * H * D)
    cost.fill(158.toByte())
    val conf = FloatArray(W * H)
    // the large ones first, so that nobody waits for one of them at the end
    val many = IntArray(n)
    for (k in first) if (k >= 0) many[k]++
    val order = (0 until n).filter { many[it] >= 12 }.sortedByDescending { many[it] }
    crew.each(order.size) { ask(order[it], first, sharp, rho0, step, cost, conf) }
    return SpaceVotes(cost, conf, first, rho0, step).also { votes = it }
  }

  /** Where the photo without a bend is found in the photo, both half as large. */
  private fun unbend(): Mat {
    val out = Mat(hh, hw, CvType.CV_32FC2)
    val row = FloatArray(2 * hw)
    val o = DoubleArray(2)
    for (y in 0 until hh) {
      for (x in 0 until hw) {
        s.lens.bent(2 * x + 1.0, 2 * y + 1.0, o)
        row[2 * x] = (o[0] / 2 - 0.5).toFloat()
        row[2 * x + 1] = (o[1] / 2 - 0.5).toFloat()
      }
      out.put(y, 0, row)
    }
    return out
  }

  /**
   * Keeps the grey photo for the pictures, and gives what is compared: root of the light (grain of the same size everywhere), without its slow changes, 1 / [ONE] a step.
   * A quarter as large as the photo: as sharp as the grid can hold anyway, and four times less to read through.
   */
  private fun read(k: Int, way: Mat): ShortArray = Bag().use { b ->
    val p = b.add(view(k))
    val g = if (p.channels() == 1) p else b.mat().also { Imgproc.cvtColor(p, it, Imgproc.COLOR_RGB2GRAY) }
    val half = if (g.cols() == hw && g.rows() == hh) g else b.mat().also { Imgproc.resize(g, it, Size(hw.toDouble(), hh.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA) }
    val flat = b.mat()
    val none = b.mat()
    Imgproc.remap(half, flat, way, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    // as sharp as the grid can hold; what making it smaller and reading between its pixels softens is taken off first (in half px, squared: .25, and .67 instead of .17)
    val big = b.mat()
    flat.convertTo(big, CvType.CV_32F)
    val soft = max(0.6, 0.5 * f / 2 * RAD * DEG) * 0.8
    Imgproc.GaussianBlur(big, big, Size(0.0, 0.0), sqrt(max(0.1, soft * soft - 0.75)))
    val a = b.mat()
    Imgproc.resize(big, a, Size(qw.toDouble(), qh.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
    Core.sqrt(a, a)
    val slow = b.mat()
    wideBlur(a, slow, 4 * DEG / 0.25 * 0.8)
    Core.subtract(a, slow, a)
    val fine = b.mat()
    a.convertTo(fine, CvType.CV_16S, 8.0 * ONE)
    grey[k]?.release()
    grey[k] = b.keep(flat)
    ShortArray(qw * qh).also { fine.get(0, 0, it) }
  }

  /** For each cell the photo whose middle is nearest to where it shows it. */
  private fun firstPhoto(): IntArray {
    val lab = ByteArray(W * H)
    val w = s.lens.w
    val h = s.lens.h
    // what is farther from a camera's middle than its corner needs no closer look
    val turned = s.cams.maxOf { abs(it.spin) } / 2 + 0.02
    val least = cos(min(1.4, kotlin.math.atan(hypot(w / 2.0, h / 2.0) / f) + turned))
    val ways = SpaceGrid.ways(1 / DEG, H)
    crew.each(H) { y ->
      check()
      val o = DoubleArray(3)
      for (x in 0 until W) {
        val i = 3 * (y * W + x)
        val z = ways[i + 2].toDouble()
        val r = if (z < -0.05) min(2.2, s.ground / z) else 2.2
        var best = 9.0
        for (k in 0 until n) {
          val c = s.cams[k]
          val vx = ways[i] * r - c.at[0]
          val vy = ways[i + 1] * r - c.at[1]
          val vz = z * r - c.at[2]
          if (vx * c.rows[6] + vy * c.rows[7] + vz * c.rows[8] < least * sqrt(vx * vx + vy * vy + vz * vz)) continue
          s.lens.pixel(c, vx, vy, vz, o)
          if (o[2] < 0.05 || o[0] < 20 || o[0] > w - 20 || o[1] < 20 || o[1] > h - 20) continue
          val far = hypot((o[0] - w / 2.0) / (w / 2.0), (o[1] - h / 2.0) / (h / 2.0) * 0.9)
          if (far < best) { best = far; lab[y * W + x] = (k + 1).toByte() }
        }
      }
    }
    return Bag().use { b ->
      val m = b.add(Mat(H, W, CvType.CV_8UC1))
      m.put(0, 0, lab)
      val even = b.add(round(m, 2) { p, q -> Imgproc.medianBlur(p, q, 5) })
      even.get(0, 0, lab)
      IntArray(W * H) { (lab[it].toInt() and 255) - 1 }
    }
  }

  /** The other photos that look the same way from another place, the better ones first; at most 8. */
  private fun partners(k: Int): List<Int> {
    val a = s.cams[k]
    fun turn(j: Int): Double { val b = s.cams[j].rows; return Math.toDegrees(kotlin.math.acos((a.rows[6] * b[6] + a.rows[7] * b[7] + a.rows[8] * b[8]).coerceIn(-1.0, 1.0))) }
    return (0 until n).filter { j -> j != k && apart(j, k) > 0.02 && turn(j) < (if (k >= s.level || j >= s.level) 46 else 36) }
      .sortedBy { j -> turn(j) / 40 + abs(apart(j, k) - 0.22) * 2 }.take(8)
  }

  private fun apart(j: Int, k: Int): Double {
    val a = s.cams[k].at
    val b = s.cams[j].at
    return sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]))
  }

  /** All distances for the cells photo [k] shows first. */
  private fun ask(k: Int, first: IntArray, sharp: Array<ShortArray?>, rho0: Float, step: Float, cost: ByteArray, conf: FloatArray) {
    // its part of the grid, with a rim for the windows; columns count from half a turn before its middle, so that the part never lies across the seam
    val r = s.cams[k].rows
    val from = (Math.toDegrees(atan2(r[6], r[7])) / DEG).roundToInt() - W / 2
    var top = H
    var bottom = -1
    var left = W
    var right = -1
    for (y in 0 until H) for (x in 0 until W) if (first[y * W + Math.floorMod(from + x, W)] == k) {
      top = min(top, y); bottom = max(bottom, y); left = min(left, x); right = max(right, x)
    }
    top = max(0, top - RIM); bottom = min(H, bottom + RIM + 1)
    left = max(0, left - RIM); right = min(W, right + RIM + 1)
    val w = right - left
    val h = bottom - top
    val cell = IntArray(w * h) { (top + it / w) * W + Math.floorMod(from + left + it % w, W) }
    val mine = BooleanArray(w * h) { first[cell[it]] == k }
    val ways = FloatArray(3 * w * h)
    for (y in 0 until h) for (x in 0 until w) {
      val b = (from + left + x + 0.5) * DEG * RAD
      val e = SpaceGrid.elevation(top + y) * RAD
      val o = 3 * (y * w + x)
      ways[o] = (sin(b) * cos(e)).toFloat()
      ways[o + 1] = (cos(b) * cos(e)).toFloat()
      ways[o + 2] = sin(e).toFloat()
    }
    // those that stand far enough away come first: where two of them see the place, the others are not asked
    val with = partners(k).sortedBy { if (apart(it, k) >= 0.11) 0 else 1 }
    val large = with.count { apart(it, k) >= 0.11 }
    val eye = Eye(s.cams[k], ways)
    val eyes = with.map { Eye(s.cams[it], ways) }
    // each row: what the windows of its own cells need, from .. before
    val part = IntArray(2 * h) { if (it % 2 == 0) w else 0 }
    for (y in 0 until h) for (x in 0 until w) if (mine[y * w + x]) for (q in max(0, y - 3)..min(h - 1, y + 3)) {
      part[2 * q] = min(part[2 * q], max(0, x - 3)); part[2 * q + 1] = max(part[2 * q + 1], min(w, x + 4))
    }
    val sum = Windows(w, h)
    val a = ShortArray(w * h)
    val b = ShortArray(w * h)
    val offA = ByteArray(w * h)
    val offB = ByteArray(w * h)
    // how much there is to compare
    val much = FloatArray(w * h)
    eye.see(sharp[k]!!, 0.5f, IntArray(2 * h) { if (it % 2 == 0) 0 else w }, w, a, offA)
    sum.spread(a, much)
    for (i in much.indices) much[i] = much[i] / (much[i] + 1.2f)
    val most = Array(3) { FloatArray(w * h) }
    val seen = ByteArray(w * h)
    for (t in 0 until D) {
      check()
      val rho = rho0 + t * step
      eye.see(sharp[k]!!, rho, part, w, a, offA)
      sum.of(a)
      most.forEach { it.fill(-9f) }
      seen.fill(0)
      for (q in with.indices) {
        eyes[q].see(sharp[with[q]]!!, rho, part, w, b, offB)
        sum.agree(a, offA, b, offB, mine, seen, q >= large, most)
      }
      for (i in mine.indices) {
        if (!mine[i]) continue
        val c = seen[i].toInt() and 63
        if (c == 0) { cost[cell[i] * D + t] = 158.toByte(); continue }
        val u = min(3, max(1, (c + 1) / 2))
        var m = most[0][i]
        if (u > 1) m += most[1][i]
        if (u > 2) m += most[2][i]
        val v = 0.62f + ((1 - m / u).coerceIn(0f, 1.2f) * 0.8f - 0.62f) * much[i]
        cost[cell[i] * D + t] = (v * 255).toInt().toByte()
      }
    }
    for (i in mine.indices) if (mine[i]) conf[cell[i]] = much[i]
  }

  /**
   * One camera and the ways of a part of the grid. What does not hang on the distance is worked out once: the ways in the camera's own directions, and for one that turns while
   * it is read, how they change with the turn.
   */
  private inner class Eye(c: SphereCam, ways: FloatArray) {
    private val spin = c.spin.toFloat()
    private val per = if (spin == 0f) 3 else 6
    private val r = FloatArray(9) { c.rows[it].toFloat() }
    private val at = FloatArray(6).also { put(c.at[0].toFloat(), c.at[1].toFloat(), c.at[2].toFloat(), it, 0, 6) }
    private val way = FloatArray(ways.size / 3 * per).also { for (i in 0 until ways.size / 3) put(ways[3 * i], ways[3 * i + 1], ways[3 * i + 2], it, i * per, per) }

    private fun put(x: Float, y: Float, z: Float, out: FloatArray, o: Int, per: Int) {
      for (k in 0..2) {
        out[o + k] = r[3 * k] * x + r[3 * k + 1] * y + r[3 * k + 2] * z
        if (per == 6) out[o + 3 + k] = r[3 * k] * y - r[3 * k + 1] * x
      }
    }

    /** What the photo shows at 1 / distance [rho], in 1 / [OUT]; [off] = 1 where it shows nothing. Only [part] of each row, the rest of [out] stays as it was. */
    fun see(img: ShortArray, rho: Float, part: IntArray, w: Int, out: ShortArray, off: ByteArray) {
      val iw = qw
      // focal length in px of the small photo, and what a px of the way across means for the turn
      val f = this@SpaceFar.f.toFloat() / 4
      val turn = -spin / iw
      val cx = iw / 2f
      val cy = qh / 2f - 0.5f
      val farX = iw - 1.75f
      val farY = qh - 1.75f
      val a0 = at[0] * rho
      val a1 = at[1] * rho
      val a2 = at[2] * rho
      val b0 = at[3] * rho
      val b1 = at[4] * rho
      val b2 = at[5] * rho
      val way = way
      val per = per
      for (row in 0 until part.size / 2) {
        // px from the middle: it says when it was read. The next place is close to the last one
        var px = 0f
        var ahead = per == 6
        for (i in row * w + part[2 * row] until row * w + part[2 * row + 1]) {
          val o = i * per
          var q0 = way[o] - a0
          var q1 = way[o + 1] - a1
          var q2 = way[o + 2] - a2
          if (per == 6) {
            val n0 = way[o + 3] - b0
            val n1 = way[o + 4] - b1
            val n2 = way[o + 5] - b2
            if (ahead) {
              val z = q2 + px * turn * n2
              if (z > 0.05f) px = f * (q0 + px * turn * n0) / z
              if (px > cx) px = cx else if (px < -cx) px = -cx
              ahead = false
            }
            val a = px * turn
            q0 += a * n0
            q1 += a * n1
            q2 += a * n2
          }
          if (q2 <= 0.05f) { out[i] = 0; off[i] = 1; continue }
          val g = f / q2
          val u0 = g * q0
          px = if (u0 > cx) cx else if (u0 < -cx) -cx else u0
          val x = u0 + cx - 0.5f
          val y = cy - g * q1
          if (!(x >= 0.75f && y >= 0.75f && x < farX && y < farY)) { out[i] = 0; off[i] = 1; continue }
          val x0 = x.toInt()
          val y0 = y.toInt()
          val u = x - x0
          val v = y - y0
          val p = y0 * iw + x0
          val m0 = img[p] + (img[p + 1] - img[p]) * u
          val m1 = img[p + iw] + (img[p + iw + 1] - img[p + iw]) * u
          out[i] = (((m0 + (m1 - m0) * v) * (OUT / ONE) + 8192.5f).toInt() - 8192).toShort()
          off[i] = 0
        }
      }
    }
  }

  /** Sums over 7 x 7 cells of a part of the grid, in whole numbers. At its rim the cells are mirrored, as OpenCV does. */
  private class Windows(val w: Int, val h: Int) {
    private val sa = IntArray(w * h)
    /** 49 times the sum of the squares, less the square of the sum */
    private val va = FloatArray(w * h)
    private val c1 = IntArray(w + 2 * N)
    private val c2 = IntArray(w + 2 * N)
    private val c3 = IntArray(w + 2 * N)
    private val c4 = IntArray(w + 2 * N)

    private fun mirror(i: Int, n: Int): Int {
      if (n == 1) return 0
      var k = i
      while (k < 0 || k >= n) k = if (k < 0) -k else 2 * n - 2 - k
      return k
    }

    private fun ends(c: IntArray, r: Int) {
      for (k in 1..r) { c[N - k] = c[N + mirror(-k, w)]; c[N + w - 1 + k] = c[N + mirror(w - 1 + k, w)] }
    }

    /** How much it changes within 9 x 9 cells: the mean square less the square of the mean. */
    fun spread(a: ShortArray, out: FloatArray) {
      val r = 4
      for (y in 0 until h) {
        c1.fill(0); c2.fill(0)
        for (d in -r..r) {
          val o = mirror(y + d, h) * w
          for (x in 0 until w) { val v = a[o + x].toInt(); c1[N + x] += v; c2[N + x] += v * v }
        }
        ends(c1, r); ends(c2, r)
        for (x in 0 until w) {
          var m = 0L
          var q = 0L
          for (d in -r..r) { m += c1[N + x + d]; q += c2[N + x + d] }
          out[y * w + x] = ((q * 81 - m * m) / (81.0 * 81 * OUT * OUT)).toFloat()
        }
      }
    }

    /** The photo all others are compared with. */
    fun of(a: ShortArray) {
      c1.fill(0); c2.fill(0)
      for (y in 0 until h) {
        if (y == 0) for (d in -R..R) row(a, mirror(d, h) * w, 1) else { row(a, mirror(y + R, h) * w, 1); row(a, mirror(y - R - 1, h) * w, -1) }
        ends(c1, R); ends(c2, R)
        var m = 0
        var q = 0
        for (d in N - R until N + R) { m += c1[d]; q += c2[d] }
        for (x in 0 until w) {
          m += c1[N + x + R]
          q += c2[N + x + R]
          sa[y * w + x] = m
          va[y * w + x] = max(0f, 49f * q - m.toFloat() * m) + EVEN
          m -= c1[N + x - R]
          q -= c2[N + x - R]
        }
      }
    }

    private fun row(a: ShortArray, o: Int, by: Int) {
      for (x in 0 until w) { val v = a[o + x].toInt(); c1[N + x] += by * v; c2[N + x] += by * v * v }
    }

    private fun row(a: ShortArray, b: ShortArray, off: ByteArray, o: Int, by: Int) {
      for (x in 0 until w) {
        val v = b[o + x].toInt()
        c1[N + x] += by * v
        c2[N + x] += by * v * v
        c3[N + x] += by * v * a[o + x]
        c4[N + x] += by * off[o + x]
      }
    }

    /**
     * How well [b] agrees with the one of [of], -1..1, put among the three best of each cell. [seen]: how many could be asked. [spare]: this one only counts where fewer than two
     * were asked before the first spare one (bit 6: two others are enough, bit 7: that was looked up).
     */
    fun agree(a: ShortArray, offA: ByteArray, b: ShortArray, offB: ByteArray, mine: BooleanArray, seen: ByteArray, spare: Boolean, most: Array<FloatArray>) {
      val (m1, m2, m3) = most
      c1.fill(0); c2.fill(0); c3.fill(0); c4.fill(0)
      for (y in 0 until h) {
        if (y == 0) for (d in -R..R) row(a, b, offB, mirror(d, h) * w, 1)
        else { row(a, b, offB, mirror(y + R, h) * w, 1); row(a, b, offB, mirror(y - R - 1, h) * w, -1) }
        ends(c1, R); ends(c2, R); ends(c3, R); ends(c4, R)
        var m = 0
        var q = 0
        var p = 0
        var o = 0
        for (d in N - R until N + R) { m += c1[d]; q += c2[d]; p += c3[d]; o += c4[d] }
        for (x in 0 until w) {
          val e = N + x + R
          m += c1[e]; q += c2[e]; p += c3[e]; o += c4[e]
          val i = y * w + x
          if (mine[i]) {
            var had = seen[i].toInt() and 255
            if (spare && had and 128 == 0) { had = had or 128 or (if (had >= 2) 64 else 0); seen[i] = had.toByte() }
            if (o == 0 && offA[i].toInt() == 0 && had and 64 == 0) {
              seen[i] = (had + 1).toByte()
              val v = (49f * p - m.toFloat() * sa[i]) / sqrt((max(0f, 49f * q - m.toFloat() * m) + EVEN) * va[i])
              if (v > m1[i]) { m3[i] = m2[i]; m2[i] = m1[i]; m1[i] = v } else if (v > m2[i]) { m3[i] = m2[i]; m2[i] = v } else if (v > m3[i]) m3[i] = v
            }
          }
          val l = N + x - R
          m -= c1[l]; q -= c2[l]; p -= c3[l]; o -= c4[l]
        }
      }
    }

    private companion object {
      const val R = 3
      /** room at both ends of a row of sums */
      const val N = 4
      /** what is even stays without an opinion: .25 in the photos' unit */
      const val EVEN = 0.25f * 49 * 49 * OUT * OUT
    }
  }

  // ---- 2: neighbours agree ----

  fun first(): SpaceRaw {
    raw?.let { return it }
    val v = votes()
    val light = Bag().use { b ->
      val m = b.add(standing(FloatArray(W * H) { 0.45f }, 1))
      val g = b.mat()
      Imgproc.GaussianBlur(m, g, Size(0.0, 0.0), 0.7)
      FloatArray(W * H).also { g.get(0, 0, it) }
    }
    val c = ShortArray(W * H * D)
    crew.each(H) { y -> for (i in y * W * D until (y + 1) * W * D) c[i] = ((v.cost[i].toInt() and 255) * UNIT).toShort() }
    val at = FloatArray(W * H)
    val sure = FloatArray(W * H)
    paths(c, light, 6f, 90f, at, sure)
    for (i in at.indices) at[i] = v.rho0 + at[i] * v.step
    return SpaceRaw(at, sure).also { raw = it }
  }

  /** The grey picture from the standing point when everything lies at these distances, [fine] px a cell. Each direction from its first photo. Floats, 0..255. */
  private fun standing(rho: FloatArray, fine: Int): Mat = Bag().use { b ->
    val first = votes().first
    val w = W * fine
    val h = H * fine
    val near = b.add(Mat(H, W, CvType.CV_32FC1))
    near.put(0, 0, rho)
    val big = b.add(if (fine == 1) near.clone() else larger(near, fine))
    val r = FloatArray(w * h).also { big.get(0, 0, it) }
    val ways = SpaceGrid.ways(fine / DEG, h)
    val soft = arrayOfNulls<Mat>(n)
    val out = FloatArray(w * h)
    try {
      val used = first.filter { it >= 0 }.distinct()
      crew.each(used.size) { check(); soft[used[it]] = Mat().also { m -> Imgproc.GaussianBlur(grey[used[it]]!!, m, Size(0.0, 0.0), 0.5) } }
      val pic = arrayOfNulls<ByteArray>(n)
      crew.each(used.size) { k -> pic[used[k]] = ByteArray(hw * hh).also { soft[used[k]]!!.get(0, 0, it) } }
      crew.each(h) { y ->
        val o = DoubleArray(3)
        for (x in 0 until w) {
          val i = y * w + x
          val k = first[y / fine * W + x / fine]
          if (k < 0) continue
          val c = s.cams[k]
          s.lens.pixel(c, ways[3 * i] / r[i] - c.at[0], ways[3 * i + 1] / r[i] - c.at[1], ways[3 * i + 2] / r[i] - c.at[2], o)
          val u = (o[0] / 2 - 0.5).toFloat()
          val v = (o[1] / 2 - 0.5).toFloat()
          if (!(o[2] > 0 && u >= 0 && v >= 0 && u < hw - 1 && v < hh - 1)) continue
          val p = pic[k]!!
          val a = u.toInt()
          val q = v.toInt() * hw + a
          val s = u - a
          val t = v - v.toInt()
          out[i] = ((p[q].toInt() and 255) * (1 - s) + (p[q + 1].toInt() and 255) * s) * (1 - t) + ((p[q + hw].toInt() and 255) * (1 - s) + (p[q + hw + 1].toInt() and 255) * s) * t
        }
      }
    } finally {
      soft.forEach { it?.release() }
    }
    Mat(h, w, CvType.CV_32FC1).also { it.put(0, 0, out) }
  }

  /**
   * Semi-global matching, 8 ways, round in the columns: each cell takes the distance the photos like, and a jump against its neighbours costs up to [p2], less where the
   * picture changes too. [c]: cost of each cell and step in 1 / [UNIT]. Whole numbers: the same result with any number of threads.
   */
  private fun paths(c: ShortArray, light: FloatArray, p1: Float, p2: Float, at: FloatArray, sure: FloatArray) {
    val sum = ShortArray(c.size)
    val lock = Array(H) { Any() }
    val one = (p1 * UNIT).roundToInt()
    fun jump(a: Float, b: Float) = (max(p1 * 1.5f, p2 / (1 + abs(a - b) * 0.6f)) * UNIT).roundToInt()
    val blocks = (H + BLOCK - 1) / BLOCK
    crew.each(6 + 2 * blocks) { job ->
      if (job < 6) {
        val dy = if (job < 3) 1 else -1
        val dx = job % 3 - 1
        var prev = IntArray(W * L) { BIG }
        var cur = IntArray(W * L) { BIG }
        var least = IntArray(W)
        var now = IntArray(W)
        for (n in 0 until H) {
          if (n % 16 == 0) check()
          val y = if (dy > 0) n else H - 1 - n
          for (x in 0 until W) {
            val k = (y * W + x) * D
            if (n == 0) {
              var m = BIG
              for (d in 0 until D) { val v = c[k + d].toInt(); cur[x * L + 1 + d] = v; if (v < m) m = v }
              now[x] = m
            } else {
              val xp = Math.floorMod(x - dx, W)
              now[x] = step(prev, xp * L + 1, cur, x * L + 1, c, k, least[xp], one, jump(light[y * W + x], light[(y - dy) * W + xp]))
            }
          }
          synchronized(lock[y]) { for (x in 0 until W) add(cur, x * L + 1, sum, (y * W + x) * D) }
          val a = prev; prev = cur; cur = a
          val b = least; least = now; now = b
        }
      } else {
        check()
        val dx = if ((job - 6) / blocks == 0) 1 else -1
        val from = (job - 6) % blocks * BLOCK
        for (y in from until min(H, from + BLOCK)) {
          var line = IntArray(L) { BIG }
          var next = IntArray(L) { BIG }
          for (d in 1..D) line[d] = 0
          var m = 0
          var was = 0f
          for (n in 0 until W + LEAD) {
            val x = Math.floorMod(n * dx, W)
            val g = light[y * W + x]
            m = step(line, 1, next, 1, c, (y * W + x) * D, m, one, jump(g, was))
            was = g
            val a = line; line = next; next = a
            if (n >= LEAD) synchronized(lock[y]) { add(line, 1, sum, (y * W + x) * D) }
          }
        }
      }
    }
    crew.each(H) { y ->
      for (x in 0 until W) {
        val o = (y * W + x) * D
        fun v(d: Int) = sum[o + d].toInt() and 0xffff
        var b = 0
        var m = v(0)
        for (d in 1 until D) { val q = v(d); if (q < m) { m = q; b = d } }
        var second = Int.MAX_VALUE
        for (d in 0 until D) if (d < b - 2 || d > b + 2) second = min(second, v(d))
        var part = 0f
        if (b in 1 until D - 1) {
          val a = v(b - 1) - m
          val e = v(b + 1) - m
          if (a + e > 0) part = 0.5f * (a - e) / (a + e)
        }
        at[y * W + x] = b + part
        sure[y * W + x] = (second - m) / UNIT.toFloat()
      }
    }
  }

  /** One cell further on a way. Gives the least of the new line. */
  private fun step(prev: IntArray, po: Int, cur: IntArray, co: Int, c: ShortArray, k: Int, least: Int, one: Int, far: Int): Int {
    val jump = least + far
    var m = BIG
    var a = BIG
    var b = prev[po]
    for (d in 0 until D) {
      val e = prev[po + d + 1]
      val v = min(min(b, jump), min(a, e) + one) - least + c[k + d]
      cur[co + d] = v
      m = min(m, v)
      a = b
      b = e
    }
    return m
  }

  private fun add(from: IntArray, o: Int, sum: ShortArray, k: Int) {
    for (d in 0 until D) sum[k + d] = (sum[k + d] + from[o + d]).toShort()
  }

  // ---- 3: with the room ----

  /**
   * [walls]: x, y of the four walls' outward directions (8 numbers), [away]: their distances, [ground]: z of the floor.
   * [diff]: SpaceRoom's "how far from bare", 4 px a degree, 1440 wide, 360 rows from +18 degrees downwards.
   * After it the votes are gone.
   */
  fun deep(look: SpaceLook, walls: DoubleArray, away: DoubleArray, ground: Double, diff: FloatArray): SpaceDeep = Bag().use { b ->
    val v = votes()
    val r = first()
    val signs = LinkedHashMap<String, Double>()
    var from0 = System.nanoTime()
    fun done(what: String) { val t = System.nanoTime(); signs["ms $what"] = ((t - from0) / 1_000_000).toDouble(); from0 = t; check() }
    val rho0 = v.rho0
    val step = v.step
    check()
    // 1 where a direction of the sphere lies in the grid of the distances: the sphere is bent a little differently
    val ball = b.add(look.sheet(2 * PER, 2 * H, SpaceGrid.TOP, crew))
    done("sheet")
    val from = moved(r.rho, ball, signs)
    done("flow")
    val cost = ByteArray(v.cost.size)
    val conf = FloatArray(W * H)
    val sure = FloatArray(W * H)
    val raw = FloatArray(W * H)
    crew.each(H) { y ->
      for (i in y * W until (y + 1) * W) {
        val o = from[i]
        System.arraycopy(v.cost, o * D, cost, i * D, D)
        conf[i] = v.conf[o]
        sure[i] = r.sure[o]
        raw[i] = r.rho[o]
      }
    }
    close()

    // 2 one size: how much farther the room's walls are than the photos say, smooth
    val ways = SpaceGrid.ways(1 / DEG, H)
    val shell = FloatArray(W * H)
    val which = ByteArray(W * H)
    for (i in 0 until W * H) {
      val z = ways[3 * i + 2]
      var m = (z / ground).toFloat()
      var k = 4
      // the first of the greatest, walls before the floor
      for (q in 3 downTo 0) {
        val t = ((ways[3 * i] * walls[2 * q] + ways[3 * i + 1] * walls[2 * q + 1]) / away[q]).toFloat()
        if (t >= m) { m = t; k = q }
      }
      shell[i] = m
      which[i] = k.toByte()
    }
    val bare = b.add(Mat(H, W, CvType.CV_32FC1)).let { m ->
      val all = b.add(Mat(diff.size / (2 * W), 2 * W, CvType.CV_32FC1))
      all.put(0, 0, diff)
      val some = b.add(all.rowRange(0, 2 * H))
      Imgproc.resize(some, m, m.size(), 0.0, 0.0, Imgproc.INTER_AREA)
      FloatArray(W * H).also { m.get(0, 0, it) }
    }
    val cor = size(raw, shell, bare, sure, conf)
    done("size")
    cor.sortedArray().let { q -> for (p in intArrayOf(10, 50, 90)) signs["size$p"] = exp(q[(q.size - 1) * p / 100].toDouble()) }

    // 3 bounds: the wall behind, and the foot of what stands there, column by column
    val foot = FloatArray(W) { x ->
      var y = H - 1
      fun off(y: Int) = bare[y * W + x] > 1
      while (y >= 0 && !(off(y) && which[y * W + x].toInt() == 4 && (y < 3 || off(y - 1) && off(y - 2)))) y--
      if (y < 0) Float.NaN else (-ground / tan(-SpaceGrid.elevation(y) * RAD)).toFloat()
    }
    val reach = (3 / DEG).toInt()
    val close = FloatArray(W) { x -> (-reach..reach).minOf { d -> foot[Math.floorMod(x + d, W)].let { if (it.isNaN()) 99f else it } } }
    val c = ShortArray(cost.size)
    crew.each(H) { y ->
      check()
      val ce = cos(SpaceGrid.elevation(y) * RAD).toFloat()
      for (x in 0 until W) {
        val i = y * W + x
        val wall = shell[i] * exp(cor[i])
        val nearest = max(wall / max(shell[i], 1e-6f) * ce / (close[x] * 0.8f), wall * 1.03f)
        val pull = (if (bare[i] < 0.7f) 38f else 0f) + (if (bare[i] > 1) 0f else 8f) + 14 * (1 - (conf[i] * 1.2f).coerceIn(0f, 1f))
        for (d in 0 until D) {
          val t = rho0 + d * step
          val e = (t - wall) / step
          var q = (cost[i * D + d].toInt() and 255) + pull * min(abs(e) / 3, 1f)
          if (e < -1.2f) q += 400
          if (t > nearest) q += 160
          c[i * D + d] = (q * UNIT + 0.5f).toInt().toShort()
        }
      }
    }
    val light = b.mat().let { g ->
      val small = b.mat()
      Imgproc.resize(ball, small, Size(W.toDouble(), H.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
      bright(small, g)
      Core.add(g, Scalar(12.0), g)
      Core.log(g, g)
      FloatArray(W * H).also { q -> g.get(0, 0, q); for (i in q.indices) q[i] *= 40f }
    }
    val rho = FloatArray(W * H)
    val sure2 = FloatArray(W * H)
    done("bounds")
    paths(c, light, 7f, 90f, rho, sure2)
    done("paths")
    for (i in rho.indices) rho[i] = rho0 + rho[i] * step
    val m = b.add(Mat(H, W, CvType.CV_32FC1))
    m.put(0, 0, rho)
    b.add(round(m, 3) { p, q -> Imgproc.medianBlur(p, q, 5) }).get(0, 0, rho)
    val off = FloatArray(W * H)
    for (i in rho.indices) {
      rho[i] = max(rho[i] / exp(cor[i]), shell[i])
      val k = which[i].toInt()
      val a = if (k == 4) -ways[3 * i + 2].toDouble() else ways[3 * i] * walls[2 * k] + ways[3 * i + 1] * walls[2 * k + 1]
      off[i] = ((1 / shell[i] - 1 / rho[i]) * abs(a)).toFloat()
    }
    signs["off"] = off.count { it > 0.1f } / off.size.toDouble()
    SpaceDeep(rho, off, shell, which, conf, sure2, cor, cost, rho0, step, foot, signs)
  }

  /** For each cell of the sphere's directions the cell of the distances' grid that shows the same: the picture at the distances [rho] is laid over the sphere by optical flow. */
  private fun moved(rho: FloatArray, ball: Mat, signs: MutableMap<String, Double>): IntArray = Bag().use { b ->
    val w = 2 * W
    val h = 2 * H
    val pad = 80
    fun lines(g: Mat): Mat { // [g]: light. What is dark counts as much as what is bright
      Imgproc.GaussianBlur(g, g, Size(0.0, 0.0), 1.0)
      Core.add(g, Scalar(12.0), g)
      Core.log(g, g)
      val slow = b.mat()
      Imgproc.GaussianBlur(g, slow, Size(0.0, 0.0), 12.0)
      Core.subtract(g, slow, g)
      val out = b.mat()
      g.convertTo(out, CvType.CV_8U, 90.0, 127.5)
      Core.copyMakeBorder(out, out, 0, 0, pad, pad, Core.BORDER_WRAP)
      return out
    }
    val seen = lines(b.add(standing(rho, 2)))
    val want = lines(b.mat().also { bright(ball, it) })
    check()
    val wide = b.mat()
    val dis = DISOpticalFlow.create(DISOpticalFlow.PRESET_MEDIUM)
    dis.finestScale = 1
    dis.calc(want, seen, wide)
    dis.collectGarbage()
    val flow = b.add(wide.colRange(pad, pad + w))
    // where the two really look the same after it, it is believed
    val at = b.add(Mat(h, w, CvType.CV_32FC2))
    val f = FloatArray(2 * w * h).also { b.add(flow.clone()).get(0, 0, it) }
    val row = FloatArray(2 * w)
    for (y in 0 until h) {
      for (x in 0 until w) { row[2 * x] = x + pad + f[2 * (y * w + x)]; row[2 * x + 1] = y + f[2 * (y * w + x) + 1] }
      at.put(y, 0, row)
    }
    val none = b.mat()
    val over = b.mat()
    Imgproc.remap(seen, over, at, none, Imgproc.INTER_LINEAR)
    val alike = same(over, b.add(want.colRange(pad, pad + w)))
    val good = FloatArray(w * h) { ((alike[it] - 0.5f) / 0.3f).coerceIn(0f, 1f) }
    val gx = FloatArray(w * h) { f[2 * it] }
    val gy = FloatArray(w * h) { f[2 * it + 1] }
    val trust = FloatArray(w * h) { good[it] + 1e-3f }
    val sx = even(gx, trust, w, h, 5.0)
    val sy = even(gy, trust, w, h, 5.0)
    val far = (0 until w * h).filter { good[it] > 0.5f }.map { hypot(sx[it], sy[it]) / 4 }.sorted()
    // almost nothing of the photos looks like the sphere: they don't belong together, and SpaceRun refuses what is no number
    signs["alike"] = far.size.toDouble() / (w * h)
    signs["moved50"] = if (far.size < LEAST_ALIKE * w * h) Double.NaN else far[far.size / 2].toDouble()
    signs["moved95"] = far.getOrElse(far.size * 95 / 100) { 0f }.toDouble()
    // each cell: the mean of its four
    IntArray(W * H) { i ->
      val o = i / W * 2 * w + i % W * 2
      fun mean(a: FloatArray) = (a[o] + a[o + 1] + a[o + w] + a[o + w + 1]) / 8
      val x = Math.floorMod((i % W + mean(sx)).roundToInt(), W)
      val y = (i / W + mean(sy)).roundToInt().coerceIn(0, H - 1)
      y * W + x
    }
  }

  /** How alike two grey pictures are round each pixel, -1..1. */
  private fun same(p: Mat, q: Mat): FloatArray = Bag().use { b ->
    val x = b.mat()
    val y = b.mat()
    p.convertTo(x, CvType.CV_32F)
    q.convertTo(y, CvType.CV_32F)
    val n = p.rows() * p.cols()
    fun mean(a: Mat, c: Mat?): FloatArray {
      val t = b.mat()
      if (c == null) Imgproc.blur(a, t, Size(15.0, 15.0)) else { Core.multiply(a, c, t); Imgproc.blur(t, t, Size(15.0, 15.0)) }
      return FloatArray(n).also { t.get(0, 0, it); b.drop(t) }
    }
    val mx = mean(x, null)
    val my = mean(y, null)
    val xx = mean(x, x)
    val yy = mean(y, y)
    val xy = mean(x, y)
    FloatArray(n) { (xy[it] - mx[it] * my[it]) / sqrt((xx[it] - mx[it] * mx[it] + 20) * (yy[it] - my[it] * my[it] + 20)) }
  }

  /** ln(size of the photos' distances against the room), from the bare floor and walls; what does not fit fades out. */
  private fun size(raw: FloatArray, shell: FloatArray, bare: FloatArray, sure: FloatArray, conf: FloatArray): FloatArray {
    val e = FloatArray(W * H) { ln(raw[it] / shell[it]) }
    val wt = FloatArray(W * H) { if (bare[it] < 1 && abs(e[it]) < 0.4f && sure[it] > 60) conf[it].coerceIn(0f, 1f) else 0f }
    var cor = FloatArray(W * H)
    for ((sigma, l) in listOf(40.0 to 0.4f, 24.0 to 0.25f, 14.0 to 0.15f)) {
      val q = FloatArray(W * H) { val d = (e[it] - cor[it]) / l; wt[it] / (1 + d * d) }
      val much = FloatArray(W * H)
      cor = even(e, q, W, H, sigma, much)
      for (i in cor.indices) cor[i] *= (much[i] / 0.01f).coerceIn(0f, 1f)
    }
    return cor
  }

  /** A blur of [a] where each place counts as much as [weight] says, round the seam. [much]: the blurred weight. */
  private fun even(a: FloatArray, weight: FloatArray, w: Int, h: Int, sigma: Double, much: FloatArray? = null): FloatArray = Bag().use { b ->
    fun soft(v: FloatArray): FloatArray {
      val m = b.add(Mat(h, w, CvType.CV_32FC1))
      m.put(0, 0, v)
      val o = b.add(round(m, (4 * sigma).toInt()) { p, q -> Imgproc.GaussianBlur(p, q, Size(0.0, 0.0), sigma) })
      return FloatArray(w * h).also { o.get(0, 0, it) }
    }
    val d = soft(weight)
    val n = soft(FloatArray(w * h) { a[it] * weight[it] })
    much?.let { d.copyInto(it) }
    FloatArray(w * h) { n[it] / max(d[it], 1e-5f) }
  }

  private companion object {
    const val W = SpaceGrid.W
    const val H = SpaceGrid.H
    const val D = SpaceGrid.STEPS
    const val DEG = SpaceGrid.DEG
    const val RAD = SpaceGrid.RAD
    /** cells a degree */
    const val PER = 2
    /** rim of a part of the grid: half of the largest window */
    const val RIM = 4
    /** the photos' unit in whole numbers: as they are held, and as they are compared */
    const val ONE = 128f
    const val OUT = 16f
    /** a step of the costs in whole numbers. 8 ways of at most 715 + 90 each stay under 65536 */
    const val UNIT = 8
    /** of the picture that has to look like the photos at least, to say anything about how far the two lie apart. A guess: see "alike" in the log */
    const val LEAST_ALIKE = 0.1
    const val BIG = 1 shl 28
    /** a line of all distances, with one more at each end */
    const val L = D + 2
    /** a row begins this many cells early, so that it is the same where it closes */
    const val LEAD = 60
    const val BLOCK = 22

    /** Light of an RGB picture as the 3D steps count it, floats. */
    fun bright(rgb: Mat, out: Mat) {
      val how = Mat(1, 3, CvType.CV_32F)
      try {
        how.put(0, 0, floatArrayOf(0.3f, 0.6f, 0.1f))
        rgb.convertTo(out, CvType.CV_32F)
        Core.transform(out, out, how)
      } finally {
        how.release()
      }
    }

    /** An image operation that goes round the seam; up and down the last row goes on. */
    inline fun round(a: Mat, n: Int, job: (Mat, Mat) -> Unit): Mat = Bag().use { b ->
      val wide = b.mat()
      Core.copyMakeBorder(a, wide, 0, 0, n, n, Core.BORDER_WRAP)
      val out = b.mat()
      job(wide, out)
      val part = b.add(out.colRange(n, n + a.cols()))
      part.clone()
    }

    /** [by] times as wide and high, read between the cells, round the seam. */
    fun larger(a: Mat, by: Int): Mat = Bag().use { b ->
      val wide = b.mat()
      Core.copyMakeBorder(a, wide, 0, 0, 2, 2, Core.BORDER_WRAP)
      val big = b.mat()
      Imgproc.resize(wide, big, Size(wide.cols() * by.toDouble(), wide.rows() * by.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR)
      b.add(big.colRange(2 * by, 2 * by + a.cols() * by)).clone()
    }
  }
}
