package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfFloat
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import org.opencv.video.DISOpticalFlow
import org.opencv.video.Video
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** Numbers in rows: [c] of them for each place. */
internal class Pic(val w: Int, val h: Int, val c: Int = 1, val a: FloatArray = FloatArray(w * h * c))

/** Yes or no for each place. */
internal class Cells(val w: Int, val h: Int, val on: BooleanArray = BooleanArray(w * h)) {
  fun count() = on.count { it }
}

/** Runs a job for each of many things on a few threads, and waits for all of them. */
internal class Crew(private val pool: ExecutorService?) {
  fun each(n: Int, job: (Int) -> Unit) {
    if (pool == null) { for (k in 0 until n) job(k); return }
    val stop = AtomicBoolean(false)
    val all = (0 until n).map { k ->
      pool.submit(Callable {
        if (!stop.get()) try { job(k) } catch (e: Throwable) { stop.set(true); throw e }
      })
    }
    var bad: Throwable? = null
    // Nobody may still work on what is given back after this. So none is cancelled: one that runs would count as done at once
    for (f in all) while (true) try {
      f.get()
      break
    } catch (e: ExecutionException) {
      bad = bad ?: e.cause ?: e
      break
    } catch (e: InterruptedException) { // and this one is waited for once more
      stop.set(true)
      bad = bad ?: e
    }
    bad?.let { throw it }
  }
}

/** What OpenCV does for the floor. Everything goes in and comes out as plain arrays, so no picture of it is forgotten in memory. */
internal object FloorCv {
  fun mat(p: Pic): Mat = Mat(p.h, p.w, CvType.CV_32FC(p.c)).also { it.put(0, 0, p.a) }
  fun mat(m: Cells): Mat = Mat(m.h, m.w, CvType.CV_8UC1).also { o -> o.put(0, 0, ByteArray(m.on.size) { if (m.on[it]) 1 else 0 }) }
  fun mat(b: ByteArray, w: Int, h: Int): Mat = Mat(h, w, CvType.CV_8UC1).also { it.put(0, 0, b) }

  /** 8 bit pictures come out as 0..255. */
  fun pic(m: Mat): Pic {
    val p = Pic(m.cols(), m.rows(), m.channels())
    if (m.depth() == CvType.CV_32F) m.get(0, 0, p.a) else {
      val f = Mat()
      m.convertTo(f, CvType.CV_32F)
      f.get(0, 0, p.a)
      f.release()
    }
    return p
  }

  fun cells(m: Mat): Cells {
    val b = ByteArray(m.cols() * m.rows())
    m.get(0, 0, b)
    return Cells(m.cols(), m.rows(), BooleanArray(b.size) { b[it].toInt() != 0 })
  }

  private inline fun via(a: Mat, job: (Mat, Mat) -> Unit): Mat {
    val b = Mat()
    try { job(a, b) } finally { a.release() }
    return b
  }
  private fun out(m: Mat): Pic = try { pic(m) } finally { m.release() }
  private fun outCells(m: Mat): Cells = try { cells(m) } finally { m.release() }

  fun soft(p: Pic, s: Double, border: Int = Core.BORDER_DEFAULT): Pic =
    out(via(mat(p)) { a, b -> Imgproc.GaussianBlur(a, b, Size(0.0, 0.0), s, s, border) })

  /** A wide blur, done on a smaller picture. */
  fun wide(p: Pic, s: Double): Pic {
    val k = max(1, (s / 3).toInt())
    if (k == 1) return soft(p, s)
    val less = via(mat(p)) { a, b -> Imgproc.resize(a, b, Size(max(1, p.w / k).toDouble(), max(1, p.h / k).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA) }
    val calm = via(less) { a, b -> Imgproc.GaussianBlur(a, b, Size(0.0, 0.0), s / k) }
    return out(via(calm) { a, b -> Imgproc.resize(a, b, Size(p.w.toDouble(), p.h.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR) })
  }

  fun mean(p: Pic, across: Int, down: Int): Pic = out(via(mat(p)) { a, b -> Imgproc.blur(a, b, Size(across.toDouble(), down.toDouble())) })
  fun size(p: Pic, w: Int, h: Int, how: Int): Pic = out(via(mat(p)) { a, b -> Imgproc.resize(a, b, Size(w.toDouble(), h.toDouble()), 0.0, 0.0, how) })
  fun size(m: Cells, w: Int, h: Int, how: Int = Imgproc.INTER_NEAREST): Cells =
    outCells(via(mat(m)) { a, b -> Imgproc.resize(a, b, Size(w.toDouble(), h.toDouble()), 0.0, 0.0, how) })
  /** The share of each place that is on. */
  fun share(m: Cells, w: Int, h: Int, how: Int): Pic = size(Pic(m.w, m.h, 1, FloatArray(m.on.size) { if (m.on[it]) 1f else 0f }), w, h, how)
  fun smaller(m: Mat, w: Int, h: Int): Mat = Mat().also { Imgproc.resize(m, it, Size(w.toDouble(), h.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA) }

  // ---- shapes of masks
  private fun disc(d: Int): Mat = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, Size(2.0 * d + 1, 2.0 * d + 1))
  private fun square(n: Int): Mat = Mat.ones(n, n, CvType.CV_8U)
  private fun morph(m: Cells, how: Int, kernel: Mat): Cells =
    try { outCells(via(mat(m)) { a, b -> Imgproc.morphologyEx(a, b, how, kernel) }) } finally { kernel.release() }
  fun erode(m: Cells, d: Int) = morph(m, Imgproc.MORPH_ERODE, disc(d))
  fun dilate(m: Cells, d: Int) = morph(m, Imgproc.MORPH_DILATE, disc(d))
  fun open(m: Cells, d: Int) = morph(m, Imgproc.MORPH_OPEN, disc(d))
  fun close(m: Cells, d: Int) = morph(m, Imgproc.MORPH_CLOSE, disc(d))
  fun erodeSquare(m: Cells, n: Int) = morph(m, Imgproc.MORPH_ERODE, square(n))
  fun openSquare(m: Cells, n: Int) = morph(m, Imgproc.MORPH_OPEN, square(n))
  /** The largest less the smallest within [n] x [n]. */
  fun range(p: Pic, n: Int): Pic {
    val k = square(n)
    try { return out(via(mat(p)) { a, b -> Imgproc.morphologyEx(a, b, Imgproc.MORPH_GRADIENT, k) }) } finally { k.release() }
  }

  /** The same with a frame of [d] round it, and without the frame again. [edge]: the edge goes on in it, else it is empty. */
  fun framed(m: Cells, d: Int, edge: Boolean, job: (Cells) -> Cells): Cells {
    val w = m.w + 2 * d
    val h = m.h + 2 * d
    val big = Cells(w, h, BooleanArray(w * h) { k ->
      val x = k % w - d
      val y = k / w - d
      if (edge) m.on[y.coerceIn(0, m.h - 1) * m.w + x.coerceIn(0, m.w - 1)] else x in 0 until m.w && y in 0 until m.h && m.on[y * m.w + x]
    })
    val done = job(big)
    return Cells(m.w, m.h, BooleanArray(m.on.size) { done.on[(it / m.w + d) * w + it % m.w + d] })
  }

  /** What hangs together: a number for each place (0 = off), and for each number x, y, width, height and size. */
  class Parts(val n: Int, val what: IntArray, val about: IntArray) {
    fun size(k: Int) = about[k * 5 + 4]
  }
  fun parts(m: Cells, ways: Int): Parts {
    val a = mat(m); val what = Mat(); val about = Mat(); val mid = Mat()
    try {
      val n = Imgproc.connectedComponentsWithStats(a, what, about, mid, ways)
      return Parts(n, IntArray(m.on.size).also { what.get(0, 0, it) }, IntArray(n * 5).also { about.get(0, 0, it) })
    } finally {
      a.release(); what.release(); about.release(); mid.release()
    }
  }
  /** Without connected pieces smaller than [least]. */
  fun large(m: Cells, least: Int): Cells {
    val p = parts(m, 4)
    return Cells(m.w, m.h, BooleanArray(m.on.size) { p.what[it] > 0 && p.size(p.what[it]) >= least })
  }
  /** How far each place that is on lies from the next one that is off, in places. */
  fun inner(m: Cells): FloatArray = out(via(mat(m)) { a, b -> Imgproc.distanceTransform(a, b, Imgproc.DIST_L2, 5) }).a
  fun middle5(p: Pic): Pic = out(via(mat(p)) { a, b -> Imgproc.medianBlur(a, b, 5) })
  fun middle5(b: ByteArray, w: Int, h: Int): ByteArray {
    val m = via(mat(b, w, h)) { a, o -> Imgproc.medianBlur(a, o, 5) }
    return ByteArray(w * h).also { m.get(0, 0, it); m.release() }
  }

  /** [from] read at ([x], [y]). [edge]: beyond it the edge goes on, else there is [other]. */
  fun read(from: Mat, x: FloatArray, y: FloatArray, w: Int, h: Int, how: Int = Imgproc.INTER_LINEAR, edge: Boolean = true, other: Double = 0.0): Pic {
    val mx = Mat(h, w, CvType.CV_32F); val my = Mat(h, w, CvType.CV_32F); val o = Mat()
    try {
      mx.put(0, 0, x); my.put(0, 0, y)
      Imgproc.remap(from, o, mx, my, how, if (edge) Core.BORDER_REPLICATE else Core.BORDER_CONSTANT, Scalar.all(other))
      return pic(o)
    } finally {
      mx.release(); my.release(); o.release()
    }
  }
  fun read(from: Pic, x: FloatArray, y: FloatArray, w: Int, h: Int, how: Int = Imgproc.INTER_LINEAR, edge: Boolean = true, other: Double = 0.0): Pic {
    val m = mat(from)
    try { return read(m, x, y, w, h, how, edge, other) } finally { m.release() }
  }

  /** Corners of [a]: x, y one after the other. */
  fun corners(a: Mat, mask: Cells, many: Int, gap: Int): FloatArray {
    val m = mat(mask); val q = MatOfPoint()
    try {
      Imgproc.goodFeaturesToTrack(a, q, many, 0.02, gap.toDouble(), m, 7, false, 0.04)
      val n = q.rows()
      if (n == 0) return FloatArray(0)
      val v = IntArray(n * 2)
      q.get(0, 0, v)
      return FloatArray(n * 2) { v[it].toFloat() }
    } finally {
      m.release(); q.release()
    }
  }

  /** Places [q] of [a] found again in [b]. The second: found. */
  private fun track(a: Mat, b: Mat, q: FloatArray, win: Int, deep: Int): Pair<FloatArray, BooleanArray> {
    val n = q.size / 2
    val p = MatOfPoint2f(); val t = MatOfPoint2f(); val s = MatOfByte(); val e = MatOfFloat()
    try {
      p.create(n, 1, CvType.CV_32FC2)
      p.put(0, 0, q)
      Video.calcOpticalFlowPyrLK(a, b, p, t, s, e, Size(win.toDouble(), win.toDouble()), deep)
      val to = FloatArray(n * 2).also { t.get(0, 0, it) }
      val ok = ByteArray(n).also { s.get(0, 0, it) }
      return to to BooleanArray(n) { ok[it] > 0 }
    } finally {
      p.release(); t.release(); s.release(); e.release()
    }
  }

  /** There and back again within 0.7 px, and not further than [reach]. The second: which. */
  fun follow(a: Mat, b: Mat, q: FloatArray, win: Int, deep: Int, reach: Double): Pair<FloatArray, BooleanArray> {
    if (q.isEmpty()) return q to BooleanArray(0)
    val (t, one) = track(a, b, q, win, deep)
    val (r, two) = track(b, a, t, win, deep)
    val w = a.cols()
    val h = a.rows()
    return t to BooleanArray(one.size) { k ->
      val x = t[2 * k]
      val y = t[2 * k + 1]
      one[k] && two[k] && hypot(q[2 * k] - r[2 * k], q[2 * k + 1] - r[2 * k + 1]) < 0.7f && hypot(q[2 * k] - x, q[2 * k + 1] - y) < reach &&
        Math.rint(x.toDouble()).toInt() in 0 until w && Math.rint(y.toDouble()).toInt() in 0 until h
    }
  }
}

/**
 * What the floor is made from. Metres from the eye of the room picture: x to the right of the turn's start, y ahead, z up.
 * The views stand in the order in which they lie round the circle.
 */
internal class FloorIn(
  /** px of a view, upright */
  val w: Int, val h: Int,
  /** RGB, 8 bit; whoever asks lets go of it. Asked for twice. */
  val view: (Int) -> Mat,
  /** the sensor's rows of each view: right, up, forward in the room */
  val told: List<DoubleArray>,
  /** radians the camera turns while one picture is read, from its left edge to its right one */
  val spin: DoubleArray,
  val focal: Double,
  /** the room picture: RGB, [bandW] x [bandH]; where a view saw it */
  val band: ByteArray, val bandW: Int, val bandH: Int, val seen: BooleanArray,
  /** metres to what is seen, on the whole band */
  val far: Pic,
  /** degrees: its first row, and how far down it goes */
  val top: Double, val high: Double,
  /** z of the floor */
  val ground: Double,
  /** level metres to the walls, all the way round. Null = nobody knows */
  val outline: FloatArray?,
)

/** The floor from above, [FloorPano.PX] wide, and how much of it to show, [FloorPano.ON] wide. [why]: null = it may be shown. */
internal class FloorOut(
  val rgb: ByteArray, val on: ByteArray, val why: String?, val signs: Map<String, Double>, val ms: Map<String, Long>,
  /** where the views stood at the end: turn, tilt, roll against the sensor (radians), x, y, z */
  val poses: List<DoubleArray>,
)

/**
 * The floor of a room from one more turn with the phone tilted down (docs/ROOMVIEW.md, 5.12). The views are laid on the floor's plane
 * where the sensor says; the room picture, corners that several views show, the joints of tiles and the fact that tiles are square
 * put them right by a few cm. Then: what is floor, how the light falls, who shows what, and the picture. Only what a camera saw is painted;
 * between that and the walls there is one plain tone. [run] ends with the question whether somebody would see a step in it, and gives
 * the reason when it must not be shown.
 *
 * tools/floorpano.py is the same in Python, with the same names in the same order; tools/test_floor.py holds the two together. No Android in
 * here: a laptop runs it with OpenCV for Java.
 */
internal class FloorPano(private val lap: FloorIn, private val crew: Crew, private val say: (String) -> Unit, private val check: () -> Unit) {
  private val m = lap.told.size
  private val w = lap.w
  private val h = lap.h
  private val ground = lap.ground
  private val b = DoubleArray(m) { atan2(lap.told[it][6], lap.told[it][7]) }
  /** turn, tilt, roll, x, y, z of each view */
  private var p: Array<DoubleArray> = Array(m) { doubleArrayOf(0.0, 0.0, 0.0, ARM * sin(b[it]), ARM * cos(b[it]), 0.0) }
    set(v) { field = v; cam = cams(v) }
  private var cam = cams(p)
  private var free = DoubleArray(SHARED)
  /** how the poses follow what all share: view, number of the pose, what is shared */
  private val follows = Array(m) { k ->
    val c = cos(b[k])
    val s = sin(b[k])
    val at = k.toDouble() / max(1, m - 1) - 0.5
    arrayOf(
      doubleArrayOf(0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, at), doubleArrayOf(0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0),
      doubleArrayOf(0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0), doubleArrayOf(s, c, 0.0, ARM * c, 0.0, 0.0, 1.0, 0.0, 0.0),
      doubleArrayOf(c, -s, 0.0, -ARM * s, 0.0, 0.0, 0.0, 1.0, 0.0), doubleArrayOf(0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
    )
  }
  /** views that hang on nothing: they show no floor */
  private val loose = BooleanArray(m)
  /** the floor shows the torch itself */
  private var shiny = true
  private var rough = 0.0
  /** what the dark adds to every colour, and what that takes away */
  private val black = DoubleArray(3)
  private val white = doubleArrayOf(1.0, 1.0, 1.0)

  // ---- the views, small. Half: grey, 0..1; the other two: RGB, 8 bit
  private val halves = arrayOfNulls<Mat>(m)
  private var fine = arrayOfNulls<Mat>(m)
  private val quarter = arrayOfNulls<Mat>(m)
  private val eighth = arrayOfNulls<Mat>(m)
  private var noise = 0.0

  private val ms = LinkedHashMap<String, Long>()

  private fun open() {
    val rough = arrayOfNulls<FloatArray>(m)
    crew.each(m) { k ->
      check()
      val v = lap.view(k)
      try {
        val half = FloorCv.smaller(v, w / 2, h / 2)
        val rgb = FloorCv.pic(half)
        half.release()
        val g = Pic(rgb.w, rgb.h, 1, FloatArray(rgb.w * rgb.h) { grey(rgb.a, it) / 255f })
        halves[k] = FloorCv.mat(g)
        quarter[k] = FloorCv.smaller(v, w / 4, h / 4)
        eighth[k] = FloorCv.smaller(v, w / 8, h / 8)
        if (k % 3 == 0) {
          val s = FloorCv.soft(g, 2.0)
          rough[k] = FloorCv.size(Pic(g.w, g.h, 1, FloatArray(g.a.size) { (g.a[it] - s.a[it]).let { d -> d * d } }), g.w / 16, g.h / 16, Imgproc.INTER_AREA).a
        }
      } finally {
        v.release()
      }
    }
    val all = DoubleArray(rough.sumOf { it?.size ?: 0 })
    var n = 0
    for (r in rough) r?.forEach { all[n++] = it.toDouble() }
    noise = sqrt(quantile(all, 0.25))
    if (noise > NOISY) crew.each(m) { k -> fine[k] = Mat().also { Imgproc.GaussianBlur(halves[k]!!, it, Size(0.0, 0.0), 1.1) } } else fine = halves
  }

  private fun close() {
    if (fine !== halves) fine.forEach { it?.release() }
    for (all in listOf(halves, quarter, eighth)) all.forEach { it?.release() }
  }

  /** All of it. Throws what [check] throws. */
  fun run(): FloorOut {
    try {
      return picture()
    } finally {
      close()
    }
  }

  // ---------------------------------------------------------------- geometry

  /** One view where it stands. */
  private class Cam(val r: DoubleArray, val yaw: Double, val x: Double, val y: Double, val z: Double, val spin: Double, val w: Int, val h: Int, val f: Double) {
    /** How far to the side a pixel looks for one metre up. */
    fun ray(px: Double, py: Double, o: DoubleArray) {
      val u = (px + 0.5 - w / 2.0) / f
      val v = -(py + 0.5 - h / 2.0) / f
      val d0 = u * r[0] + v * r[3] + r[6]
      val d1 = u * r[1] + v * r[4] + r[7]
      val a = yaw + spin * ((px + 0.5) / w - 0.5)
      val c = cos(a)
      val s = sin(a)
      val z = min(u * r[2] + v * r[5] + r[8], -1e-3)
      o[0] = (d0 * c + d1 * s) / z
      o[1] = (d1 * c - d0 * s) / z
    }

    /** Where a pixel meets the height [at]. */
    fun onto(px: Double, py: Double, at: Double, o: DoubleArray) {
      ray(px, py, o)
      o[0] = x + o[0] * (at - z)
      o[1] = y + o[1] * (at - z)
    }

    /** A place of the room in the view: px, py, distance (-1 = behind). */
    fun back(ax: Double, ay: Double, az: Double, o: DoubleArray) {
      val dx = ax - x
      val dy = ay - y
      val dz = az - z
      var px = w / 2.0 - 0.5
      var v1 = 0.0
      var v2 = 0.0
      var front = 0.05
      repeat(3) {
        val a = -(yaw + spin * (((px + 0.5) / w).coerceIn(0.0, 1.0) - 0.5))
        val c = cos(a)
        val s = sin(a)
        val ex = dx * c + dy * s
        val ey = dy * c - dx * s
        val v0 = ex * r[0] + ey * r[1] + dz * r[2]
        v1 = ex * r[3] + ey * r[4] + dz * r[5]
        v2 = ex * r[6] + ey * r[7] + dz * r[8]
        front = if (v2 > 0.05) v2 else 0.05
        px = w / 2.0 + f * v0 / front - 0.5
      }
      o[0] = px
      o[1] = h / 2.0 - f * v1 / front - 0.5
      o[2] = if (v2 > 0.05) sqrt(dx * dx + dy * dy + dz * dz) else -1.0
    }

    /** Degrees from straight down: there a shiny floor shows the torch. */
    fun low(px: Double, py: Double): Double {
      val u = (px + 0.5 - w / 2.0) / f
      val v = -(py + 0.5 - h / 2.0) / f
      return acos((-(u * r[2] + v * r[5] + r[8]) / sqrt(u * u + v * v + 1)).coerceIn(-1.0, 1.0)) / RAD
    }
  }

  private fun cams(p: Array<DoubleArray>) = Array(m) { k ->
    val t = lap.told[k]
    val q = p[k]
    val ct = cos(q[1]); val st = sin(q[1]); val cr = cos(q[2]); val sr = sin(q[2])
    val r = DoubleArray(9)
    for (c in 0..2) {
      val u = t[3 + c] * ct - t[6 + c] * st
      r[6 + c] = t[6 + c] * ct + t[3 + c] * st
      r[c] = t[c] * cr + u * sr
      r[3 + c] = u * cr - t[c] * sr
    }
    Cam(r, q[0], q[3], q[4], q[5], lap.spin[k], w, h, lap.focal)
  }

  private fun glow(k: Int, px: Float, py: Float, wide: Double): Float = (cam[k].low(px.toDouble(), py.toDouble()) / wide).let { exp(-0.5 * it * it) }.toFloat()

  /** Rows and columns of a square of places. */
  private class Box(val y0: Int, val y1: Int, val x0: Int, val x1: Int) {
    val w get() = x1 - x0
    val h get() = y1 - y0
    fun has(y: Int, x: Int) = y in y0 until y1 && x in x0 until x1
    fun at(y: Int, x: Int) = (y - y0) * w + x - x0
  }

  /** The part of a square of [n] places that a view can reach. */
  private fun box(k: Int, n: Int): Box {
    val c = cam[k]
    val o = DoubleArray(2)
    val drop = ground - c.z
    var lx = 1e9; var hx = -1e9; var ly = 1e9; var hy = -1e9
    fun look(px: Double, py: Double) {
      c.ray(px, py, o)
      val s = min(1.0, sqrt(FAR * FAR - drop * drop) / max(-drop * hypot(o[0], o[1]), 1e-6))
      val x = c.x + o[0] * s * drop
      val y = c.y + o[1] * s * drop
      lx = min(lx, x); hx = max(hx, x); ly = min(ly, y); hy = max(hy, y)
    }
    for (i in 0..8) {
      val x = EDGE + (w - 2.0 * EDGE) * i / 8
      val y = EDGE + (h - 2.0 * EDGE) * i / 8
      look(x, EDGE.toDouble()); look(EDGE.toDouble(), y); look((w - EDGE).toDouble(), y); look(x, (h - EDGE).toDouble())
    }
    // the far edge is a bow, not a line
    fun from(v: Double) = floor(((v - 0.12) / SIDE + 0.5) * n).toInt().coerceIn(0, n) / 4 * 4
    fun to(v: Double) = ceil(((v + 0.12) / SIDE + 0.5) * n).toInt().coerceIn(0, n)
    return Box(from(ly), to(hy), from(lx), to(hx))
  }

  private fun interface Place { fun at(i: Int, j: Int, o: DoubleArray) }

  /** On the floor's plane: a part of the square of places [ax] that is as fine as that. */
  private fun plane(q: Box, ax: DoubleArray) = Place { i, j, o -> o[0] = ax[q.x0 + i]; o[1] = ax[q.y0 + j]; o[2] = ground }

  private class Laid(val img: Pic, val ok: BooleanArray, val px: FloatArray, val py: FloatArray)

  /** The view [k] at many places: its colours in [img], where it has any, and the pixel. Every 4th place is worked out, between them straight on. */
  private fun lay(k: Int, gw: Int, gh: Int, img: Mat, every: Int = 4, place: Place): Laid {
    val c = cam[k]
    val px = FloatArray(gw * gh)
    val py = FloatArray(gw * gh)
    val ok = BooleanArray(gw * gh)
    val at = DoubleArray(3)
    val o = DoubleArray(3)
    val none = loose[k]
    fun put(q: Int, x: Float, y: Float, far: Float) {
      px[q] = x
      py[q] = y
      ok[q] = !none && far > 0 && far < FAR && x > EDGE && x < w - EDGE && y > EDGE && y < h - EDGE
    }
    if (every > 1 && min(gw, gh) > 4 * every) {
      val nw = (gw + 2 * every - 1) / every
      val nh = (gh + 2 * every - 1) / every
      val node = FloatArray(nw * nh * 3)
      for (j in 0 until nh) for (i in 0 until nw) {
        place.at(min(i * every, gw - 1), min(j * every, gh - 1), at)
        c.back(at[0], at[1], at[2], o)
        for (e in 0..2) node[(j * nw + i) * 3 + e] = o[e].toFloat()
      }
      for (j in 0 until gh) {
        val v = (j % every).toFloat() / every
        val r = j / every * nw
        for (i in 0 until gw) {
          val u = (i % every).toFloat() / every
          val a = (r + i / every) * 3
          val b = a + nw * 3
          fun mix(e: Int) = (node[a + e] * (1 - u) + node[a + 3 + e] * u) * (1 - v) + (node[b + e] * (1 - u) + node[b + 3 + e] * u) * v
          put(j * gw + i, mix(0), mix(1), mix(2))
        }
      }
    } else for (j in 0 until gh) for (i in 0 until gw) {
      place.at(i, j, at)
      c.back(at[0], at[1], at[2], o)
      put(j * gw + i, o[0].toFloat(), o[1].toFloat(), o[2].toFloat())
    }
    val s = img.cols().toFloat() / w
    val x = FloatArray(px.size) { (px[it] + 0.5f) * s - 0.5f }
    val y = FloatArray(py.size) { (py[it] + 0.5f) * s - 0.5f }
    return Laid(FloorCv.read(img, x, y, gw, gh), ok, px, py)
  }

  // ---------------------------------------------------------------- the room picture

  /** The lower part of the room picture in grey, and where in the room each of its places is. */
  private inner class Band {
    val h: Int
    /** x, y, z */
    val p: FloatArray
    val ok: Cells
    val floor: BooleanArray
    /** next to an edge in distance nobody knows on which side a corner lies */
    val edge: BooleanArray
    val calm: Pic
    val grey: ByteArray
    /** in which of 720 directions something stands at the lower end of the picture */
    private val thing: FloatArray

    init {
      val all = (lap.high / 360 * BAND_W).toInt()
      val from = (max(0.0, (lap.top + 8) / lap.high) * all).toInt() // nothing above -8 degrees is in a view that looks down
      h = all - from
      fun cut(q: Pic) = Pic(BAND_W, h, 1, q.a.copyOfRange(from * BAND_W, all * BAND_W))
      val whole = Pic(lap.bandW, lap.bandH, 1, FloatArray(lap.bandW * lap.bandH) { grey(lap.band, it) / 255f })
      val g = cut(FloorCv.size(whole, BAND_W, all, Imgproc.INTER_AREA))
      val s = FloorCv.size(Cells(lap.bandW, lap.bandH, lap.seen), BAND_W, all)
      val r = cut(FloorCv.size(lap.far, BAND_W, all, Imgproc.INTER_NEAREST))
      p = FloatArray(BAND_W * h * 3)
      for (j in 0 until h) {
        val e = (lap.top - (j + from + 0.5) / all * lap.high) * RAD
        for (i in 0 until BAND_W) {
          val a = (i + 0.5) / BAND_W * 2 * Math.PI
          val k = j * BAND_W + i
          p[k * 3] = (sin(a) * cos(e) * r.a[k]).toFloat()
          p[k * 3 + 1] = (cos(a) * cos(e) * r.a[k]).toFloat()
          p[k * 3 + 2] = (sin(e) * r.a[k]).toFloat()
        }
      }
      // below its last row nothing is seen; above and at the sides the picture goes on
      val under = Cells(BAND_W, h + 1, BooleanArray(BAND_W * (h + 1)) { it < BAND_W * h && s.on[from * BAND_W + it] })
      val inner = FloorCv.erodeSquare(under, 9)
      ok = Cells(BAND_W, h, BooleanArray(BAND_W * h) { inner.on[it] && r.a[it] > 0 })
      floor = BooleanArray(BAND_W * h) { p[it * 3 + 2] < ground + 0.03 }
      edge = FloorCv.range(Pic(BAND_W, h, 1, FloatArray(BAND_W * h) { ln(max(r.a[it], 0.05f)) }), 9).a.let { l -> BooleanArray(l.size) { l[it] > 0.25f } }
      val up = DoubleArray(BAND_W) { i ->
        val last = (h - 1 downTo 0).firstOrNull { ok.on[it * BAND_W + i] }
        if (last == null) 0.0 else p[(max(last - 2, 0) * BAND_W + i) * 3 + 2] - ground
      }
      val stands = BooleanArray(720) { k ->
        val i = k * BAND_W / 720
        doubleArrayOf(up[i], up[i + 1], up[i + 2]).also { it.sort() }[1] > 0.15
      }
      thing = FloatArray(720) { k -> (-4..4).count { stands[Math.floorMod(k + it, 720)] } / 9f }
      calm = calm(g, ok.on, 14.0)
      grey = bytes(calm)
    }

    /** What speaks for floor at a place of the plane before the views are asked: where a thing stands in the picture the less the nearer to it. */
    fun forFloor(x: Double, y: Double): Double {
      val t = thing[(turn(x, y) * 720).toInt() % 720]
      return 1.2 - t * 3.0 * ((hypot(x, y) - 0.9) / 1.1).coerceIn(0.0, 1.0)
    }

    fun column(k: Int, i: Int): Int = Math.floorMod(Math.floorMod(((b[k] + this@FloorPano.p[k][0]) / (2 * Math.PI) * BAND_W).toInt(), BAND_W) + i, BAND_W)

    /** Corners of the room picture found again in a view that is laid on its surface. */
    fun match(k: Int, first: Boolean): BandCorners {
      val wide = 420
      val gw = 2 * wide
      val c = IntArray(gw) { column(k, it - wide) }
      val l = lay(k, gw, h, halves[k]!!) { i, j, o -> val q = (j * BAND_W + c[i]) * 3; for (e in 0..2) o[e] = p[q + e].toDouble() }
      val both = FloorCv.erodeSquare(Cells(gw, h, BooleanArray(gw * h) { val q = it / gw * BAND_W + c[it % gw]; l.ok[it] && ok.on[q] && !edge[q] }), 7)
      val out = BandCorners()
      if (both.count() < 600) return out
      val a = FloorCv.mat(ByteArray(gw * h) { grey[it / gw * BAND_W + c[it % gw]] }, gw, h)
      val z = FloorCv.mat(bytes(calm(l.img, l.ok, 14.0)), gw, h)
      try {
        val q = FloorCv.corners(a, both, 120, 9)
        val (t, good) = FloorCv.follow(a, z, q, if (first) 31 else 21, if (first) 3 else 1, if (first) 45.0 else 12.0)
        for (n in good.indices) {
          if (!good[n]) continue
          val x = t[2 * n]
          val y = t[2 * n + 1]
          if (!l.ok[Math.rint(y.toDouble()).toInt() * gw + Math.rint(x.toDouble()).toInt()]) continue
          val at = q[2 * n + 1].toInt() * BAND_W + c[q[2 * n].toInt()]
          for (e in 0..2) out.room.add(p[at * 3 + e].toDouble())
          out.at.add(between(l.px, gw, h, x, y).toDouble())
          out.at.add(between(l.py, gw, h, x, y).toDouble())
          out.floor.add(floor[at])
        }
      } finally {
        a.release(); z.release()
      }
      return out
    }
  }

  private class BandCorners {
    val room = ArrayList<Double>()
    val at = ArrayList<Double>()
    val floor = ArrayList<Boolean>()
  }

  /** How much the views look like the room picture where they would lie, for a turn and a step of the whole lap. */
  private inner class Start(private val band: Band) {
    var pts: DoubleArray
    var value: FloatArray
    var view: IntArray
    private val look: Array<FloatArray>
    private val start = p.map { it.copyOf() }
    private val lw = w / 8
    private val lh = h / 8
    var tried = 0

    init {
      val soft = FloorCv.soft(band.calm, 3.0)
      val at = ArrayList<Int>()
      val who = ArrayList<Int>()
      for (k in 0 until m) {
        val c = (k % 2 * 6 until 416 step 12).map { band.column(k, it - 208) }
        for (j in 4 until band.h step 11) for (i in c) if (band.ok.on[j * BAND_W + i]) { at.add(j * BAND_W + i); who.add(k) }
      }
      pts = DoubleArray(at.size * 3) { band.p[at[it / 3] * 3 + it % 3].toDouble() }
      value = FloatArray(at.size) { soft.a[at[it]] }
      view = who.toIntArray()
      val all = BooleanArray(lw * lh) { true }
      look = Array(m) { FloatArray(0) }
      crew.each(m) { k ->
        val g = FloorCv.smaller(halves[k]!!, lw, lh)
        look[k] = FloorCv.soft(calm(FloorCv.pic(g), all, 8.0), 1.0).a
        g.release()
      }
    }

    fun half() {
      val n = (view.size + 1) / 2
      pts = DoubleArray(n * 3) { pts[it / 3 * 6 + it % 3] }
      value = FloatArray(n) { value[it * 2] }
      view = IntArray(n) { view[it * 2] }
    }

    /** [q]: turn, x, y, drift of the sensor on the way, a longer arm. */
    fun moved(q: DoubleArray) = Array(m) { k ->
      val s = start[k].copyOf()
      val x = s[3] + q[4] * sin(b[k])
      val y = s[4] + q[4] * cos(b[k])
      s[0] += q[0] + q[3] * (k.toDouble() / max(1, m - 1) - 0.5)
      s[3] = x * cos(q[0]) + y * sin(q[0]) + q[1]
      s[4] = y * cos(q[0]) - x * sin(q[0]) + q[2]
      s
    }

    /** Of each view: how alike, and how much of the room picture it sees. Null = they have nothing in common. */
    fun each(at: Array<DoubleArray>): Pair<DoubleArray, DoubleArray>? {
      tried++
      val c = cams(at)
      val bc = DoubleArray(m)
      val cc = DoubleArray(m)
      val bb = DoubleArray(m)
      val n = IntArray(m)
      val o = DoubleArray(3)
      for (i in view.indices) {
        val k = view[i]
        c[k].back(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], o)
        if (!(o[2] > 0 && o[0] > 20 && o[0] < w - 20 && o[1] > 20 && o[1] < h - 20)) continue
        val v = between(look[k], lw, lh, ((o[0] + 0.5) / 8 - 0.5).toFloat(), ((o[1] + 0.5) / 8 - 0.5).toFloat())
        bc[k] += (value[i] * v).toDouble()
        cc[k] += (v * v).toDouble()
        bb[k] += (value[i] * value[i]).toDouble()
        n[k]++
      }
      if (n.all { it == 0 }) return null
      return DoubleArray(m) { bc[it] / sqrt(max(cc[it] * bb[it], 1e-9)) } to DoubleArray(m) { min(n[it] / 150.0, 1.0) }
    }

    /** Every view has the same say, however strong its pattern; and nobody jumps. */
    fun alike(q: DoubleArray): Double {
      val (r, n) = each(moved(q)) ?: return -1.0
      return r.indices.sumOf { r[it] * n[it] } / max(n.sum(), 1.0) -
        0.03 * ((q[1] * q[1] + q[2] * q[2]) / 0.0625 + sq(q[0] / (2.5 * RAD)) * 0.5 + sq(q[3] / (3 * RAD)) * 0.5 + sq(q[4] / 0.15) * 0.3)
    }
  }

  /** One turn, one step and one drift for the whole lap: whoever holds the phone may have stepped aside. Coarse first, then downhill. */
  private fun begin(band: Band, like: Double? = null): Boolean {
    val s = Start(band)
    val still = s.alike(DoubleArray(5))
    val tries = ArrayList<DoubleArray>()
    for (a in intArrayOf(-4, -2, 0, 2, 4)) for (x in -2..2) for (y in -2..2) tries.add(doubleArrayOf(a * RAD, x * 0.2, y * 0.2, 0.0, 0.0))
    val worth = DoubleArray(tries.size)
    crew.each(tries.size) { check(); worth[it] = s.alike(tries[it]) }
    val two = tries.indices.sortedBy { worth[it] }.takeLast(2)
    val ends = Array(2) { DoubleArray(0) to -9.0 }
    crew.each(2) { e ->
      var best = tries[two[e]]
      var most = worth[two[e]]
      val d = doubleArrayOf(1.0 * RAD, 0.1, 0.1, 1.5 * RAD, 0.1)
      repeat(4) {
        for (again in 0 until 2) {
          val was = best
          for (ax in 0 until 5) for (g in intArrayOf(-1, 1)) {
            check()
            val q = best.copyOf()
            q[ax] += g * d[ax]
            val v = s.alike(q)
            if (v > most) { most = v; best = q }
          }
          if (best === was) break
        }
        for (i in d.indices) d[i] = d[i] / 2
      }
      ends[e] = best to most
    }
    val (best, most) = if (ends[0].second > ends[1].second) ends[0] else ends[1]
    // else the views don't look like the room picture at all, another light or nearly no overlap: the sensor stays the start
    val sure = most >= if (like == null) LIKE else max(like, still + 0.05)
    if (sure) p = s.moved(best)
    say("start: alike ${r2(still)}, best ${r2(most)}, turned ${r2(best[0] / RAD)}, moved ${r2(best[1])} ${r2(best[2])}, drift ${r2(best[3] / RAD)}, arm ${r2(ARM + best[4])}${if (sure) "" else ", not believed"}")
    return sure
  }

  /**
   * On tiles a few neighbouring views can hang together well and yet lie one tile further on: every joint meets, only the room picture
   * knows better. Would they look clearly more like it if they were moved, all by the same step? Then they are.
   */
  private fun oneTileOn(band: Band): Boolean {
    val s = Start(band)
    val (r0, n) = s.each(p) ?: (DoubleArray(m) to DoubleArray(m))
    val low = BooleanArray(m) { r0[it] < 0.5 && n[it] > 0.5 }
    if ((0 until m).none { low[it] && low[(it + m - 1) % m] }) return false
    s.half()
    val c = 0.03
    val wide = 23
    val to = (0 until wide * wide).filter { sq(it % wide - 11.0) + sq(it / wide - 11.0) <= 130 }
    val r = Array(wide * wide) { DoubleArray(m) { -1.0 } }
    crew.each(to.size) {
      check()
      val q = to[it]
      val moved = Array(m) { k -> p[k].copyOf().also { v -> v[3] += (q % wide - 11) * c; v[4] += (q / wide - 11) * c } }
      s.each(moved)?.let { (v, _) -> r[q] = v }
    }
    // neighbours need not agree to the last 3 cm
    val near = Array(wide * wide) { q ->
      DoubleArray(m) { k ->
        var most = -1.0
        for (y in max(0, q / wide - 1)..min(wide - 1, q / wide + 1)) for (x in max(0, q % wide - 1)..min(wide - 1, q % wide + 1)) most = max(most, r[y * wide + x][k])
        most
      }
    }
    // against staying where it is, which is number 0; moving costs
    val gain = Array(1 + wide * wide) { i ->
      if (i == 0) DoubleArray(m) else {
        val q = i - 1
        val away = hypot(q % wide - 11.0, q / wide - 11.0) * c
        DoubleArray(m) { k -> if (away < 0.08) -1.0 else (near[q][k] - max(r0[k], 0.0)) * n[k] - 0.10 }
      }
    }
    // the best one for every view, twice round the circle; a change costs 0.3
    var best = DoubleArray(gain.size)
    val from = Array(2 * m) { t ->
      val top = first(best)
      val f = IntArray(gain.size) { if (best[top] - 0.3 > best[it]) top else it }
      best = DoubleArray(gain.size) { max(best[top] - 0.3, best[it]) + gain[it][t % m] }
      f
    }
    val all = IntArray(2 * m)
    var at = first(best)
    for (t in 2 * m - 1 downTo 0) { all[t] = at; at = from[t][at] }
    val state = IntArray(m) { if (it < m / 2) all[it + m] else all[it] } // from the middle of the two rounds
    var moved = false
    val next = p.map { it.copyOf() }.toTypedArray()
    for (i in state.toSet() - 0) {
      val v = (0 until m).filter { state[it] == i }
      val q = i - 1
      if (v.size < 2 || v.map { near[q][it] }.average() < 0.5 || v.map { near[q][it] - r0[it] }.average() < 0.25) continue
      for (k in v) { next[k][3] += (q % wide - 11) * c; next[k][4] += (q / wide - 11) * c }
      moved = true
      say("views $v moved by ${r2((q % wide - 11) * c)} ${r2((q / wide - 11) * c)} m")
    }
    if (moved) p = next
    return moved
  }

  // ---------------------------------------------------------------- the solve

  /** Pieces of long straight lines, the joints: the view, the pixel, metres of doubt across the line, which line. [at]: angle of the normal and how far from the middle. */
  private class Lines(val k: IntArray, val px: DoubleArray, val doubt: DoubleArray, val c: IntArray, var at: DoubleArray) {
    val n get() = k.size
    val many get() = at.size / 2
  }

  /** What the solve hangs on. */
  private class Points(
    /** the same corner in a view and the two after it (3 x px, py), and which of the two were found */
    val i: IntArray, val at3: DoubleArray, val has: BooleanArray,
    /** what speaks for floor there before the views are asked */
    val on: DoubleArray,
    /** corners of the room picture: view, place in the room, pixel, on the floor or not */
    val k: IntArray, val room: DoubleArray, val at: DoubleArray, val floor: BooleanArray,
    val lines: Lines,
  ) {
    fun some(a: BooleanArray, b: BooleanArray, c: BooleanArray): Points {
      fun which(q: BooleanArray) = q.indices.filter { q[it] }.toIntArray()
      fun DoubleArray.at(q: IntArray, n: Int) = DoubleArray(q.size * n) { this[q[it / n] * n + it % n] }
      val x = which(a); val y = which(b); val z = which(c)
      return Points(
        IntArray(x.size) { i[x[it]] }, at3.at(x, 6), BooleanArray(x.size * 2) { has[x[it / 2] * 2 + it % 2] }, on.at(x, 1),
        IntArray(y.size) { k[y[it]] }, room.at(y, 3), at.at(y, 2), BooleanArray(y.size) { floor[y[it]] },
        Lines(IntArray(z.size) { lines.k[z[it]] }, lines.px.at(z, 2), lines.doubt.at(z, 1), IntArray(z.size) { lines.c[z[it]] }, lines.at),
      )
    }
  }

  /** Tiles: their direction, the first line of each way, their side in metres; for each line its way (-1 = not one of them), its number, and its quarter turns. */
  private class Net(val x: DoubleArray, val way: IntArray, val num: IntArray, val quarter: IntArray)

  /** Do the lines make a grid of squares? Only if at least three more agree than the grid itself needs. */
  private fun tiles(at: DoubleArray, weight: DoubleArray): Net? {
    val n = at.size / 2
    if (n < 5) return null
    val quarter = Math.PI / 2
    var most = -1.0
    var turn = 0.0
    for (i in 0 until n) { // the direction most of them have, up to quarter turns
      val q = at[2 * i].mod(quarter)
      var s = 0.0
      var d = 0.0
      for (j in 0 until n) {
        val e = (at[2 * j].mod(quarter) - q + quarter / 2).mod(quarter) - quarter / 2
        if (abs(e) < 4 * RAD) { s += weight[j]; d += e * weight[j] }
      }
      if (s > most) { most = s; turn = (q + d / max(s, 1e-9)).mod(quarter) }
    }
    val k = IntArray(n) { Math.rint((at[2 * it] - turn) / quarter).toInt() }
    val way = IntArray(n) { if (abs(at[2 * it] - turn - k[it] * quarter) < 4 * RAD) Math.floorMod(k[it], 2) else -1 }
    val rho = DoubleArray(n) { if (Math.floorMod(k[it], 4) >= 2) -at[2 * it + 1] else at[2 * it + 1] } // the normal the other way round
    var good: Net? = null
    var least = 0.0
    for (step in 0 until 106) {
      val g = 1.30 - step * 0.01
      val num = IntArray(n)
      val off = DoubleArray(n) { 9.0 }
      val first = DoubleArray(2)
      for (e in 0..1) {
        if (way.none { it == e }) continue
        var x = 0.0
        var y = 0.0
        for (j in 0 until n) if (way[j] == e) { x += cos(2 * Math.PI * rho[j] / g) * weight[j]; y += sin(2 * Math.PI * rho[j] / g) * weight[j] }
        first[e] = atan2(y, x) / (2 * Math.PI) * g
        for (j in 0 until n) if (way[j] == e) {
          num[j] = Math.rint((rho[j] - first[e]) / g).toInt()
          off[j] = abs(rho[j] - first[e] - num[j] * g)
        }
      }
      val inside = BooleanArray(n) { off[it] < min(0.09 * g, 0.05) }
      val ways = IntArray(2) { e -> (0 until n).filter { inside[it] && way[it] == e }.map { num[it] }.toSet().size }
      val held = (0 until n).sumOf { if (inside[it]) weight[it] else 0.0 }
      if (ways.sum() - ways.count { it > 0 } - 1 < 3 || held / max(weight.sum(), 1e-9) < 0.8 || ways.max() < 3) continue
      val miss = (0 until n).sumOf { if (inside[it]) off[it] * weight[it] else 0.0 } / held / g
      // the largest squares that fit; smaller ones only if they fit much better
      if (good == null || miss < 0.4 * least) { least = miss; good = Net(doubleArrayOf(turn, first[0], first[1], g), IntArray(n) { if (inside[it]) way[it] else -1 }, num, k) }
    }
    return good
  }

  /** What keeps the poses near the sensor: over the poses less the first ones, and what all share. */
  private fun held(): Array<DoubleArray> {
    val g = 6 * m
    val n = g + SHARED
    val q = Array(n) { DoubleArray(n) }
    fun row(weight: Double, r: DoubleArray) {
      val on = (0 until n).filter { r[it] != 0.0 }
      for (i in on) for (j in on) q[i][j] += weight * r[i] * r[j]
    }
    for (k in 0 until m) for (e in 0 until 6) {
      row(1 / sq(NEAR_SENSOR[e]), DoubleArray(n).also { r -> r[6 * k + e] = 1.0; for (c in 0 until SHARED) r[g + c] = -follows[k][e][c] })
      if (k + 1 < m) row(1 / sq(NEAR_NEXT[e]), DoubleArray(n).also { r ->
        r[6 * k + e] = -1.0
        r[6 * k + 6 + e] = 1.0
        for (c in 0 until SHARED) r[g + c] = follows[k][e][c] - follows[k + 1][e][c]
      })
    }
    for (c in 0 until SHARED) q[g + c][g + c] += 1 / sq(COMMON[c])
    return q
  }

  /** The poses, and for every corner how surely it is floor; how far each piece lies beside its line, metres. */
  private class Solved(
    val p: Array<DoubleArray>, val free: DoubleArray, val sure: DoubleArray, val onFloor: DoubleArray, val miss: DoubleArray, val lines: DoubleArray, val beside: DoubleArray, val net: Net?, val steps: Int,
  )

  /** Gauss-Newton over all views, what they share, and the lines of the floor. */
  private fun solve(first: Array<DoubleArray>, from: Array<DoubleArray>, pts: Points, wide: Double, wideBand: Double, rounds: Int = 12): Solved {
    val small = 1e-5
    val g = 6 * m
    val li = g + SHARED
    val ln = pts.lines
    val many = ln.many
    val count = DoubleArray(many).also { c -> for (q in ln.c) c[q]++ }
    val net = if (many > 0) tiles(ln.at, DoubleArray(many) { sqrt(count[it]) }) else null
    val size = li + 2 * many + if (net != null) 4 else 0
    // joints of tiles: all at right angles and equally far apart
    val rules = ArrayList<Pair<DoubleArray, Double>>()
    if (net != null) {
      val o = 2 * many
      for (i in 0 until many) if (net.way[i] >= 0) {
        rules.add(DoubleArray(size - li).also { it[2 * i] = 1 / GRID_TURN; it[o] = -1 / GRID_TURN } to net.quarter[i] * Math.PI / 2 / GRID_TURN)
        rules.add(DoubleArray(size - li).also {
          it[2 * i + 1] = (if (Math.floorMod(net.quarter[i], 4) >= 2) -1 else 1) / GRID_OFF
          it[o + 1 + net.way[i]] = -1 / GRID_OFF
          it[o + 3] = -net.num[i] / GRID_OFF
        } to 0.0)
      }
    }
    val hold = held()
    val free = this.free.copyOf()
    val at = ln.at.copyOf()
    val grid = net?.x?.copyOf()
    val p = Array(m) { from[it].copyOf() }
    val n = pts.i.size
    val nb = pts.k.size

    class Parts(val place: DoubleArray, val slope: DoubleArray, val px: DoubleArray, val line: DoubleArray)
    fun parts(q: Array<DoubleArray>): Parts {
      val c = cams(q)
      val o = DoubleArray(3)
      val a = Parts(DoubleArray(n * 6), DoubleArray(n * 6), DoubleArray(nb * 2), DoubleArray(ln.n * 2))
      for (i in 0 until n) for (e in 0..2) {
        val v = c[(pts.i[i] + e) % m]
        v.ray(pts.at3[i * 6 + e * 2], pts.at3[i * 6 + e * 2 + 1], o)
        val s = i * 6 + e * 2
        a.slope[s] = o[0]; a.slope[s + 1] = o[1]
        a.place[s] = v.x + o[0] * (ground - v.z)
        a.place[s + 1] = v.y + o[1] * (ground - v.z)
      }
      for (i in 0 until nb) {
        c[pts.k[i]].back(pts.room[i * 3], pts.room[i * 3 + 1], pts.room[i * 3 + 2], o)
        a.px[i * 2] = o[0] - pts.at[i * 2]
        a.px[i * 2 + 1] = o[1] - pts.at[i * 2 + 1]
      }
      for (i in 0 until ln.n) {
        c[ln.k[i]].onto(ln.px[i * 2], ln.px[i * 2 + 1], ground, o)
        a.line[i * 2] = o[0]; a.line[i * 2 + 1] = o[1]
      }
      return a
    }

    val share = DoubleArray(n)
    val rf = DoubleArray(n)
    val rs = DoubleArray(nb)
    val v = DoubleArray(ln.n)
    var round = 0
    while (round < rounds) {
      round++
      check()
      val now = parts(p)
      val moved = Array(6) { q -> parts(Array(m) { k -> p[k].copyOf().also { t -> t[q] += small } }) }
      val nn = Array(size) { DoubleArray(size) }
      val bb = DoubleArray(size)
      val z = DoubleArray(li) { q -> if (q < g) p[q / 6][q % 6] - first[q / 6][q % 6] else free[q - g] }
      for (i in 0 until li) {
        var s = 0.0
        for (j in 0 until li) { nn[i][j] = hold[i][j]; s += hold[i][j] * z[j] }
        bb[i] = -s
      }
      // corners of the floor
      val e = DoubleArray(4)
      val dir = DoubleArray(4)
      val off = DoubleArray(4)
      val de = DoubleArray(18 * 4)
      val dn = DoubleArray(18 * 4)
      val to = IntArray(18)
      for (i in 0 until n) {
        var long = 0.0
        for (c in 0..3) {
          val o = i * 6 + 2 + c
          val a = i * 6 + c % 2
          val has = if (pts.has[i * 2 + c / 2]) 1.0 else 0.0
          e[c] = (now.place[a] - now.place[o]) / wide * has
          dir[c] = (now.slope[a] - now.slope[o]) * has
          long += dir[c] * dir[c]
        }
        long = max(sqrt(long), 1e-9)
        var along = 0.0
        for (c in 0..3) { dir[c] /= long; along += e[c] * dir[c] }
        rf[i] = 0.0
        var rp = 0.0
        for (c in 0..3) { off[c] = e[c] - dir[c] * along; rf[i] += e[c] * e[c]; rp += off[c] * off[c] } // off: what no height can explain
        rp += sq(min(0.0, -along + 0.05 * long / wide)) // nothing is below the floor
        // two ways to see a corner, on the floor or at any height, each with its own weight, softly mixed
        share[i] = 1 / (1 + exp((2.5 * (Math.log1p(rf[i]) - Math.log1p(rp) - pts.on[i])).coerceIn(-30.0, 30.0)))
        val wf = 0.64 * share[i] / (1 + rf[i])
        val wp = 0.64 * (1 - share[i]) / (1 + rp)
        for (q in 0 until 6) for (c in 0..3) {
          val o = i * 6 + 2 + c
          val a = i * 6 + c % 2
          val has = pts.has[i * 2 + c / 2]
          de[q * 4 + c] = if (has) (moved[q].place[a] - now.place[a]) / small / wide else 0.0
          val d = if (has) -(moved[q].place[o] - now.place[o]) / small / wide else 0.0
          de[(6 + q) * 4 + c] = if (c < 2) d else 0.0
          de[(12 + q) * 4 + c] = if (c < 2) 0.0 else d
        }
        for (q in 0 until 18) {
          var s = 0.0
          for (c in 0..3) s += de[q * 4 + c] * dir[c]
          for (c in 0..3) dn[q * 4 + c] = de[q * 4 + c] - s * dir[c]
          to[q] = 6 * ((pts.i[i] + q / 6) % m) + q % 6
        }
        for (q in 0 until 18) {
          val row = nn[to[q]]
          for (r in 0 until 18) {
            var s = 0.0
            for (c in 0..3) s += wf * de[q * 4 + c] * de[r * 4 + c] + wp * dn[q * 4 + c] * dn[r * 4 + c]
            row[to[r]] += s
          }
          var s = 0.0
          for (c in 0..3) s += wf * de[q * 4 + c] * e[c] + wp * dn[q * 4 + c] * off[c]
          bb[to[q]] -= s
        }
      }
      // corners of the room picture: the miss, less whatever its distance may be wrong
      val c = cams(p)
      val o = DoubleArray(3)
      for (i in 0 until nb) {
        val k = pts.k[i]
        c[k].back(pts.room[i * 3] * 1.01, pts.room[i * 3 + 1] * 1.01, pts.room[i * 3 + 2] * 1.01, o)
        val spread = if (pts.floor[i]) 0.02 else 0.12
        val lx = (o[0] - pts.at[i * 2] - now.px[i * 2]) / 0.01 * spread / wideBand
        val ly = (o[1] - pts.at[i * 2 + 1] - now.px[i * 2 + 1]) / 0.01 * spread / wideBand
        val f = 1 / (1 + lx * lx + ly * ly)
        val a = 1 - lx * lx * f
        val d = 1 - ly * ly * f
        val x = -lx * ly * f
        val sx = now.px[i * 2] / wideBand
        val sy = now.px[i * 2 + 1] / wideBand
        rs[i] = sx * (a * sx + x * sy) + sy * (x * sx + d * sy)
        val wc = 1 / (1 + rs[i])
        for (q in 0 until 6) {
          val qx = (moved[q].px[i * 2] - now.px[i * 2]) / small / wideBand
          val qy = (moved[q].px[i * 2 + 1] - now.px[i * 2 + 1]) / small / wideBand
          val ax = qx * a + qy * x
          val ay = qx * x + qy * d
          val row = nn[6 * k + q]
          for (r in 0 until 6) {
            row[6 * k + r] += wc * (ax * (moved[r].px[i * 2] - now.px[i * 2]) + ay * (moved[r].px[i * 2 + 1] - now.px[i * 2 + 1])) / small / wideBand
          }
          bb[6 * k + q] -= wc * (ax * sx + ay * sy)
        }
      }
      // the lines
      val j = DoubleArray(8)
      val t8 = IntArray(8)
      for (i in 0 until ln.n) {
        val l = ln.c[i]
        val nx = cos(at[2 * l])
        val ny = sin(at[2 * l])
        val x = now.line[i * 2]
        val y = now.line[i * 2 + 1]
        v[i] = (x * nx + y * ny - at[2 * l + 1]) / ln.doubt[i]
        val wl = 1 / (1 + sq(v[i] / 2))
        for (q in 0 until 6) {
          j[q] = ((moved[q].line[i * 2] - x) * nx + (moved[q].line[i * 2 + 1] - y) * ny) / small / ln.doubt[i]
          t8[q] = 6 * ln.k[i] + q
        }
        j[6] = (y * nx - x * ny) / ln.doubt[i]; t8[6] = li + 2 * l
        j[7] = -1 / ln.doubt[i]; t8[7] = li + 2 * l + 1
        for (q in 0 until 8) {
          for (r in 0 until 8) nn[t8[q]][t8[r]] += wl * j[q] * j[r]
          bb[t8[q]] -= wl * j[q] * v[i]
        }
      }
      for (q in li until size) nn[q][q] += 1e-3
      if (grid != null) {
        val x = at + grid
        for ((r, y) in rules) {
          val s = r.indices.sumOf { r[it] * x[it] } - y
          for (a in r.indices) if (r[a] != 0.0) {
            for (d in r.indices) nn[li + a][li + d] += r[a] * r[d]
            bb[li + a] -= r[a] * s
          }
        }
      }
      solveInto(nn, bb)
      var most = 0.0
      for (k in 0 until m) for (q in 0 until 6) { p[k][q] += bb[6 * k + q]; most = max(most, abs(bb[6 * k + q]) / NEAR_SENSOR[q]) }
      for (q in 0 until SHARED) free[q] += bb[g + q]
      for (q in at.indices) at[q] += bb[li + q]
      if (grid != null) for (q in 0..3) grid[q] += bb[size - 4 + q]
      if (most < 2e-3) break
    }
    return Solved(p, free, share, rf, rs, at, DoubleArray(v.size) { q -> v[q] * ln.doubt[q] }, if (net != null) Net(grid!!, net.way, net.num, net.quarter) else null, round)
  }

  // ---------------------------------------------------------------- corners several views show

  private class Corners(val i: IntArray, val at3: DoubleArray, val has: BooleanArray)

  /** The same corners in three views that follow each other, looked for on the floor's plane. */
  private fun corners(turn: Int): Corners {
    val n = Math.rint(SIDE / MAP).toInt()
    val ax = axis(n)
    val win = if (turn < 2) 25 else 21
    val deep = if (turn < 2) 2 else 1
    val reach = doubleArrayOf(0.15, 0.12, 0.05)[min(turn, 2)]
    val many = if (turn < 2) 120 else 160
    val boxes = Array(m) { box(it, n) }
    val grey = arrayOfNulls<ByteArray>(m)
    val ok = Array(m) { BooleanArray(0) }
    crew.each(m) { k ->
      check()
      val q = boxes[k]
      if (q.w < 1 || q.h < 1) return@each
      val l = lay(k, q.w, q.h, halves[k]!!, place = plane(q, ax))
      ok[k] = BooleanArray(l.ok.size) { l.ok[it] && sq(ax[q.x0 + it % q.w]) + sq(ax[q.y0 + it / q.w]) > LEAST * LEAST }
      grey[k] = bytes(calm(l.img, ok[k], 12.0))
    }
    val out = arrayOfNulls<Corners>(m)
    crew.each(m) { i ->
      check()
      val q = boxes[i]
      val mine = grey[i] ?: return@each
      val gw = q.w
      val gh = q.h
      val both = Array(2) { BooleanArray(gw * gh) }
      val there = Array(2) { ByteArray(gw * gh) { 128.toByte() } }
      for (c in 0..1) {
        val j = (i + 1 + c) % m
        val o = boxes[j]
        val g = grey[j] ?: continue
        val y0 = max(q.y0, o.y0); val y1 = min(q.y1, o.y1); val x0 = max(q.x0, o.x0); val x1 = min(q.x1, o.x1)
        if (y1 - y0 <= 20 || x1 - x0 <= 20) continue
        for (y in y0 until y1) for (x in x0 until x1) { there[c][q.at(y, x)] = g[o.at(y, x)]; both[c][q.at(y, x)] = ok[j][o.at(y, x)] }
      }
      val fits = Array(2) { c -> FloorCv.erodeSquare(Cells(gw, gh, BooleanArray(gw * gh) { ok[i][it] && both[c][it] }), 9).on }
      val any = Cells(gw, gh, BooleanArray(gw * gh) { fits[0][it] || fits[1][it] })
      if (any.count() < 800) return@each
      val a = FloorCv.mat(mine, gw, gh)
      try {
        val at = FloorCv.corners(a, any, many, 9)
        val nq = at.size / 2
        if (nq == 0) return@each
        val at3 = DoubleArray(nq * 6)
        val has = BooleanArray(nq * 2)
        val o = DoubleArray(3)
        fun put(k: Int, to: Int, x: Float, y: Float) {
          cam[k].back(((x + 0.5 + q.x0) / n - 0.5) * SIDE, ((y + 0.5 + q.y0) / n - 0.5) * SIDE, ground, o)
          at3[to] = o[0]
          at3[to + 1] = o[1]
        }
        for (e in 0 until nq) put(i, e * 6, at[2 * e], at[2 * e + 1])
        for (c in 0..1) {
          val some = (0 until nq).filter { fits[c][at[2 * it + 1].toInt() * gw + at[2 * it].toInt()] }
          if (some.isEmpty()) continue
          val z = FloorCv.mat(there[c], gw, gh)
          try {
            val (t, good) = FloorCv.follow(a, z, FloatArray(some.size * 2) { at[some[it / 2] * 2 + it % 2] }, win, deep, reach / MAP * (1 + 0.5 * c))
            for (e in some.indices) {
              if (!good[e] || !both[c][Math.rint(t[2 * e + 1].toDouble()).toInt() * gw + Math.rint(t[2 * e].toDouble()).toInt()]) continue
              put((i + 1 + c) % m, some[e] * 6 + 2 + 2 * c, t[2 * e], t[2 * e + 1])
              has[some[e] * 2 + c] = true
            }
          } finally {
            z.release()
          }
        }
        val keep = (0 until nq).filter { has[2 * it] || has[2 * it + 1] }
        out[i] = Corners(IntArray(keep.size) { i }, DoubleArray(keep.size * 6) { at3[keep[it / 6] * 6 + it % 6] }, BooleanArray(keep.size * 2) { has[keep[it / 2] * 2 + it % 2] })
      } finally {
        a.release()
      }
    }
    val all = out.filterNotNull()
    return Corners(all.flatMap { it.i.asList() }.toIntArray(), all.flatMap { it.at3.asList() }.toDoubleArray(), all.flatMap { it.has.asList() }.toBooleanArray())
  }

  // ---------------------------------------------------------------- what each view shows as one calm surface

  /** Of one view on the grid [N]: where it sees anything, and the surface that begins at the feet. */
  private class Surface(val box: Box, val ok: BooleanArray, val calm: BooleanArray)

  private class Grown(val box: Box, val ok: BooleanArray, val t: Pic, val ring: BooleanArray, val spot: FloatArray, val form: FloatArray) {
    val light = FloatArray(ok.size) { exp(t.a[it * 3]) }
    var tol = FloatArray(0)
    var like = BooleanArray(0)
    var have = BooleanArray(0)
  }

  /** Blurred over the places that count: the sum of the weights, and the mean where there are any. */
  private fun around(t: Pic, on: BooleanArray): Pair<FloatArray, Pic> {
    val o = Pic(t.w, t.h, 1, FloatArray(on.size) { if (on[it]) 1f else 0f })
    val n = FloorCv.soft(o, 2.0).a
    val q = FloorCv.soft(Pic(t.w, t.h, t.c, FloatArray(t.a.size) { t.a[it] * o.a[it / t.c] }), 2.0)
    for (i in q.a.indices) q.a[i] /= max(n[i / t.c], 1e-4f)
    return n to q
  }

  /**
   * For every view the surface that begins at the feet and goes on without a jump in brightness or colour: a floor with few marks, up
   * to the first thing that stands on it. Sets [rough] when it is asked to: how uneven the brightness at the feet is.
   */
  private fun grow(least: Double, learn: Boolean): Array<Surface> {
    val ax = axis(GROW)
    val axn = axis(N)
    val small = arrayOfNulls<Mat>(m)
    try {
      val laid = arrayOfNulls<Grown>(m)
      crew.each(m) { k ->
        check()
        val f = Mat()
        quarter[k]!!.convertTo(f, CvType.CV_32F, 1 / 255.0)
        small[k] = Mat().also { Imgproc.GaussianBlur(f, it, Size(0.0, 0.0), 1.2) }
        f.release()
        val q = box(k, GROW)
        val l = lay(k, q.w, q.h, small[k]!!, place = plane(q, ax))
        val r = FloatArray(q.w * q.h) { hypot(ax[q.x0 + it % q.w], ax[q.y0 + it / q.w]).toFloat() }
        val ok = BooleanArray(r.size) { l.ok[it] && r[it] > least }
        val t = tint(FloorCv.soft(l.img, 0.7))
        val spot = FloatArray(r.size) { glow(k, l.px[it], l.py[it], 4.0) }
        val form = FloatArray(r.size * 6)
        for (i in r.indices) {
          val u = (l.px[i] - w / 2f) / (h / 2f)
          val v = (l.py[i] - h / 2f) / (h / 2f)
          form[i * 6] = u; form[i * 6 + 1] = u * u; form[i * 6 + 2] = v; form[i * 6 + 3] = v * v; form[i * 6 + 4] = v * v * v; form[i * 6 + 5] = u * u * v
        }
        laid[k] = Grown(q, ok, t, BooleanArray(r.size) { ok[it] && r[it] > 0.42f && r[it] < 0.85f && spot[it] < 0.2f }, spot, form)
      }
      val all = laid.map { it!! }
      // the floor's own colour: the middle of what all views show near the feet
      val usual = DoubleArray(3)
      val uneven = DoubleArray(3)
      for (c in 0..2) {
        val v = all.flatMap { g -> g.ring.indices.filter { g.ring[it] }.map { g.t.a[it * 3 + c].toDouble() } }.toDoubleArray()
        if (v.isEmpty()) throw NoFloor()
        usual[c] = median(v)
        uneven[c] = 1.48 * median(DoubleArray(v.size) { abs(v[it] - usual[c]) })
      }
      if (learn) rough = uneven[0]
      for (g in all) {
        val n = g.ok.size
        val calm0 = 0.6 * min(uneven[0], 0.15)
        g.tol = FloatArray(n * 3) { i ->
          val l = g.light[i / 3]
          val s = g.spot[i / 3]
          when (val c = i % 3) {
            0 -> ((0.07 + 0.005 / l).coerceIn(0.0, 0.18) + calm0 + 1.5 * s).toFloat()
            else -> ((0.05 + 0.006 / l).coerceIn(0.0, 0.25) + 0.7 * min(uneven[c], 0.08) + 0.4 * s).toFloat()
          }
        }
        g.like = BooleanArray(n) { i -> g.ok[i] && (1..2).all { c -> abs(g.t.a[i * 3 + c] - usual[c]) < (0.10 + 0.012 / g.light[i]).coerceIn(0.0, 0.5) + 1.5 * min(uneven[c], 0.08) + 0.6 * g.spot[i] } }
        g.have = BooleanArray(n) { i -> g.ring[i] && g.like[i] && (0..2).all { c -> abs(g.t.a[i * 3 + c] - usual[c]) < 3 * max(uneven[c], 0.06) } }
      }
      // How the light falls off over the picture is the same in every view: the torch is part of the phone. Learned from what is floor so far
      for (stage in 0 until 6) {
        check()
        val which = all.map { g -> g.have.indices.filter { g.have[it] && g.spot[it] < 0.05f }.filterIndexed { i, _ -> i % 3 == 0 } }
        val count = which.sumOf { it.size }
        val size = 7 + m
        val hold = DoubleArray(size) { if (it < 6) 1e-3 * count + 1 else if (it == 6) 1e-3 else 0.004 * count + 10 }
        val weight = Array(m) { DoubleArray(which[it].size) { 1.0 } }
        var x = DoubleArray(size)
        val row = DoubleArray(8)
        repeat(4) {
          val a = Array(size) { i -> DoubleArray(size).also { it[i] = hold[i] } }
          val y = DoubleArray(size)
          for (k in 0 until m) for ((j, i) in which[k].withIndex()) {
            for (c in 0..5) row[c] = all[k].form[i * 6 + c].toDouble()
            row[6] = 1.0; row[7] = 1.0
            for (c in 0..7) {
              val to = if (c == 7) 7 + k else c
              for (d in 0..7) a[to][if (d == 7) 7 + k else d] += weight[k][j] * row[c] * row[d]
              y[to] += weight[k][j] * row[c] * all[k].t.a[i * 3]
            }
          }
          solveInto(a, y)
          x = y
          for (k in 0 until m) for ((j, i) in which[k].withIndex()) {
            var s = all[k].t.a[i * 3] - x[6] - x[7 + k]
            for (c in 0..5) s -= all[k].form[i * 6 + c] * x[c]
            weight[k][j] = 1 / (1 + sq(s / 0.12))
          }
        }
        val grown = IntArray(m)
        crew.each(m) { k ->
          val g = all[k]
          val fits = BooleanArray(g.ok.size) { i ->
            var d = g.t.a[i * 3] - x[6] - x[7 + k]
            for (c in 0..5) d -= g.form[i * 6 + c] * x[c]
            g.like[i] && d < 0.20 + min(uneven[0], 0.15) + 3 * g.spot[i] && d > -0.30 - 1.2 * min(uneven[0], 0.15) - 0.004 / g.light[i]
          }
          for (step in 0 until 14) {
            val (n, near) = around(g.t, g.have)
            var more = 0
            for (i in fits.indices) {
              if (!fits[i] || g.have[i] || n[i] <= 0.03f || !(0..2).all { c -> abs(g.t.a[i * 3 + c] - near.a[i * 3 + c]) < g.tol[i * 3 + c] }) continue
              g.have[i] = true
              more++
            }
            if (more < 3) break
            grown[k] += more
          }
          if (stage > 2) for (i in fits.indices) if (!fits[i]) g.have[i] = false
        }
        if (grown.sum() < 60 && stage > 2) break
      }
      val out = arrayOfNulls<Surface>(m)
      crew.each(m) { k ->
        // back to the finer grid: each place against the surface round it
        val g = all[k]
        val (n, near) = around(g.t, g.have)
        val q = box(k, N)
        val l = lay(k, q.w, q.h, small[k]!!, place = plane(q, axn))
        val ok = BooleanArray(l.ok.size) { l.ok[it] && hypot(axn[q.x0 + it % q.w], axn[q.y0 + it / q.w]) > least }
        val x = FloatArray(ok.size) { ((axn[q.x0 + it % q.w] / SIDE + 0.5) * GROW - 0.5 - g.box.x0).toFloat() }
        val y = FloatArray(ok.size) { ((axn[q.y0 + it / q.w] / SIDE + 0.5) * GROW - 0.5 - g.box.y0).toFloat() }
        val sure = FloorCv.read(Pic(g.box.w, g.box.h, 1, n), x, y, q.w, q.h).a
        val by = FloorCv.read(near, x, y, q.w, q.h).a
        val tol = FloorCv.read(Pic(g.box.w, g.box.h, 3, g.tol), x, y, q.w, q.h).a
        val t = tint(l.img).a
        val calm = Cells(q.w, q.h, BooleanArray(ok.size) { i -> ok[i] && sure[i] > 0.2f && (0..2).all { c -> abs(t[i * 3 + c] - by[i * 3 + c]) < 1.25 * tol[i * 3 + c] } })
        val whole = FloorCv.framed(calm, 8, true) { FloorCv.open(FloorCv.close(it, 3), 3) } // joints and specks are floor
        out[k] = Surface(q, ok, BooleanArray(ok.size) { ok[it] && whole.on[it] })
      }
      return out.map { it!! }.toTypedArray()
    } finally {
      small.forEach { it?.release() }
    }
  }

  // ---------------------------------------------------------------- long lines: joints of tiles, boards

  private class Ridge(val box: Box, val d: Pic, val on: Cells)

  /** Thin dark or bright marks of every view on the floor's plane, only where it shows the surface at the feet. */
  private fun ridges(surface: Array<Surface>): Array<Ridge> {
    val n = Math.rint(SIDE / MAP).toInt()
    val ax = axis(n)
    val out = arrayOfNulls<Ridge>(m)
    crew.each(m) { k ->
      check()
      val q = box(k, n)
      val s = surface[k]
      val l = lay(k, q.w, q.h, fine[k]!!, place = plane(q, ax))
      val inner = FloorCv.framed(Cells(s.box.w, s.box.h, s.calm), 1, false) { FloorCv.erode(it, 3) }
      val x = FloatArray(l.ok.size) { ((ax[q.x0 + it % q.w] / SIDE + 0.5) * N - 0.5 - s.box.x0).toFloat() }
      val y = FloatArray(l.ok.size) { ((ax[q.y0 + it / q.w] / SIDE + 0.5) * N - 0.5 - s.box.y0).toFloat() }
      val calm = FloorCv.read(Pic(s.box.w, s.box.h, 1, FloatArray(inner.on.size) { if (inner.on[it]) 1f else 0f }), x, y, q.w, q.h, Imgproc.INTER_NEAREST, edge = false).a
      val on = BooleanArray(l.ok.size) {
        val r = hypot(ax[q.x0 + it % q.w], ax[q.y0 + it / q.w])
        l.ok[it] && calm[it] > 0 && r > LEAST + 0.04 && r < 2.6 && glow(k, l.px[it], l.py[it], 4.0) < 0.3f
      }
      val o = Pic(q.w, q.h, 1, FloatArray(on.size) { if (on[it]) 1f else 0f })
      val g = Pic(q.w, q.h, 1, FloatArray(on.size) { l.img.a[it] * o.a[it] })
      fun soft(s: Double): FloatArray { val a = FloorCv.soft(g, s).a; val b = FloorCv.soft(o, s).a; return FloatArray(a.size) { a[it] / max(b[it], 1e-3f) } }
      val near = soft(0.9)
      val far = soft(3.0)
      val d = FloatArray(on.size) { (near[it] - far[it]) * o.a[it] }
      val many = FloorCv.wide(o, 14.0).a
      val v = FloorCv.wide(Pic(q.w, q.h, 1, FloatArray(on.size) { min(d[it] * d[it], 0.0004f) }), 14.0).a
      out[k] = Ridge(q, Pic(q.w, q.h, 1, FloatArray(on.size) { (d[it] / max(sqrt(v[it] / max(many[it], 1e-3f)), 0.0015f)).coerceIn(-2.5f, 2.5f) * o.a[it] }), Cells(q.w, q.h, on))
    }
    return out.map { it!! }.toTypedArray()
  }

  /** The strongest straight lines of one view: angle of the normal, metres from the middle, how far above the noise. */
  private fun rays(r: Ridge, n: Int): List<DoubleArray> {
    val on = r.on.on.indices.filter { r.on.on[it] }.toIntArray()
    if (on.size < 1500) return emptyList()
    val half = (n * 0.72).toInt()
    val x = FloatArray(on.size) { (on[it] % r.box.w + r.box.x0 + 0.5 - n / 2.0).toFloat() }
    val y = FloatArray(on.size) { (on[it] / r.box.w + r.box.y0 + 0.5 - n / 2.0).toFloat() }
    val v = FloatArray(on.size) { r.d.a[on[it]] }
    val z = Pic(2 * half, TURNS)
    val sum = DoubleArray(2 * half)
    val count = IntArray(2 * half)
    for (i in 0 until TURNS) {
      val c = cos(i * Math.PI / TURNS).toFloat()
      val s = sin(i * Math.PI / TURNS).toFloat()
      sum.fill(0.0)
      count.fill(0)
      for (q in on.indices) { val j = (x[q] * c + y[q] * s + half).toInt(); sum[j] += v[q].toDouble(); count[j]++ }
      for (j in sum.indices) z.a[i * 2 * half + j] = if (count[j] > 45) (sum[j] / sqrt(count[j].toDouble())).toFloat() else 0f
    }
    val mean = FloorCv.mean(z, 41, 1).a
    for (i in mean.indices) z.a[i] -= mean[i]
    val some = z.a.filter { it != 0f }
    if (some.isEmpty()) return emptyList()
    val noise = 1.48 * median(DoubleArray(some.size) { abs(some[it]).toDouble() })
    for (i in z.a.indices) z.a[i] = (abs(z.a[i]) / max(noise, 1e-6)).toFloat()
    val left = z.a.copyOf()
    val out = ArrayList<DoubleArray>()
    repeat(14) {
      var top = 0
      for (i in left.indices) if (left[i] > left[top]) top = i
      if (left[top] < 6) return out
      val i = top / (2 * half)
      val j = top % (2 * half)
      out.add(doubleArrayOf(i * Math.PI / TURNS, (j - half + 0.5) * MAP, z.a[top].toDouble()))
      for (e in -14..14) {
        val jj = if (i + e in 0 until TURNS) j else 2 * half - 1 - j
        val wide = 6 + abs(e) * 2
        for (a in max(0, jj - wide)..min(2 * half - 1, jj + wide)) left[Math.floorMod(i + e, TURNS) * 2 * half + a] = 0f
      }
    }
    return out
  }

  /** Pixels of a view on a line, and their doubt in metres. */
  private class Bits(val k: Int, val px: DoubleArray, val doubt: DoubleArray)

  /** Where exactly a line runs in one view, for every 24 cm of it by itself. */
  private fun pieces(r: Ridge, n: Int, a: Double, rho: Double, wide: Double, k: Int): Bits {
    val c = cos(a)
    val s = sin(a)
    val fine = MAP / 2
    val nu = ceil(6.0 / MAP).toInt()
    val from = -wide - 0.05
    val nt = ceil((wide + 0.05 + fine - from) / fine).toInt()
    val u = DoubleArray(nu) { -3.0 + it * MAP }
    val t = DoubleArray(nt) { from + it * fine }
    val x = FloatArray(nu * nt)
    val y = FloatArray(nu * nt)
    for (j in 0 until nt) for (i in 0 until nu) {
      x[j * nu + i] = ((c * (rho + t[j]) - s * u[i]) / MAP + n / 2 - 0.5 - r.box.x0).toFloat()
      y[j * nu + i] = ((s * (rho + t[j]) + c * u[i]) / MAP + n / 2 - 0.5 - r.box.y0).toFloat()
    }
    val v = FloorCv.read(r.d, x, y, nu, nt, edge = false).a
    val o = FloorCv.read(Pic(r.on.w, r.on.h, 1, FloatArray(r.on.on.size) { if (r.on.on[it]) 1f else 0f }), x, y, nu, nt, edge = false).a
    val step = (PIECE / MAP).toInt()
    val px = ArrayList<Double>()
    val doubt = ArrayList<Double>()
    val at = DoubleArray(3)
    for (q in 0..nu - step step step) {
      val count = IntArray(nt) { j -> (q until q + step).count { o[j * nu + it] > 0.9f } }
      if (count.min() < 0.55 * step) continue
      val across = DoubleArray(nt) { j -> (q until q + step).sumOf { if (o[j * nu + it] > 0.9f) v[j * nu + it].toDouble() else 0.0 } / sqrt(count[j].toDouble()) }
      val middle = median(across)
      for (j in across.indices) across[j] = abs(across[j] - middle)
      val noise = max(1.48 * median(across), 0.8)
      var i = -1
      for (j in 0 until nt) if (abs(t[j]) <= wide && (i < 0 || across[j] > across[i])) i = j
      if (i < 1 || i > nt - 2 || across[i] < 3.6 * noise) continue
      if ((0 until nt).any { (it < i - 6 || it > i + 6) && abs(t[it]) <= wide && across[it] > 0.75 * across[i] }) continue
      val l = across[i - 1]
      val top = across[i]
      val g = across[i + 1]
      val off = if (l + g < 2 * top) t[i] + 0.5 * (l - g) / min(l - 2 * top + g, -1e-6) * MAP / 2 else t[i]
      var su = 0.0
      for (e in q until q + step) if (o[i * nu + e] > 0.9f) su += u[e]
      su /= count[i]
      cam[k].back(c * (rho + off) - s * su, s * (rho + off) + c * su, ground, at)
      px.add(at[0]); px.add(at[1])
      doubt.add(max(0.0015, 0.010 * noise / across[i]))
    }
    return Bits(k, px.toDoubleArray(), doubt.toDoubleArray())
  }

  private class Line(val a: Double, val rho: Double) {
    /** How far a place lies beside it. */
    fun off(x: Double, y: Double) = x * cos(a) + y * sin(a) - rho
    fun turn(o: Line) = (a - o.a + Math.PI / 2).mod(Math.PI) - Math.PI / 2
  }

  private fun middle(all: List<Bits>): DoubleArray {
    val o = DoubleArray(2)
    val s = DoubleArray(2)
    for (g in all) for (i in g.doubt.indices) { cam[g.k].onto(g.px[2 * i], g.px[2 * i + 1], ground, o); s[0] += o[0]; s[1] += o[1] }
    val n = all.sumOf { it.doubt.size }
    return doubleArrayOf(s[0] / n, s[1] / n)
  }

  /** The lines all views share. First every view is searched, afterwards only looked at where a line should be. */
  private fun lines(r: Array<Ridge>, had: List<Line>, turn: Int, search: Boolean): Lines {
    val n = Math.rint(SIDE / MAP).toInt()
    val near = if (search) 0.10 else doubleArrayOf(0.10, 0.05, 0.03)[min(turn, 2)]
    var known = had
    if (search) {
      class One(val z: Double, val k: Int, val line: Line, val mid: DoubleArray, val n: Int)
      val per = Array(m) { emptyList<One>() }
      crew.each(m) { k ->
        check()
        per[k] = rays(r[k], n).mapNotNull { (a, rho, z) ->
          val g = pieces(r[k], n, a, rho, 0.02, k) // how far along it is seen
          if (g.doubt.size >= 2) One(z, k, Line(a, rho), middle(listOf(g)), g.doubt.size) else null
        }
      }
      val found = ArrayList<Line>()
      val votes = ArrayList<MutableSet<Int>>()
      for (o in per.toList().flatten().sortedBy { -it.z * sqrt(it.n.toDouble()) }) {
        var best = -1
        var least = near
        for ((q, l) in found.withIndex()) {
          val off = abs(l.off(o.mid[0], o.mid[1]))
          if (abs(o.line.turn(l)) < 4 * RAD && off < least) { least = off; best = q }
        }
        if (best >= 0) { votes[best].add(o.k); continue }
        // too near to another one that runs the same way: nobody could tell them apart
        if (found.any { abs(o.line.turn(it)) < 6 * RAD && abs(it.off(o.mid[0], o.mid[1])) < 2.2 * near }) continue
        found.add(o.line)
        votes.add(mutableSetOf(o.k))
      }
      known = found.filterIndexed { i, _ -> votes[i].size >= 2 }
    }
    val alone = ArrayList<Line>()
    for (l in known) if (alone.none { abs(l.turn(it)) < 3 * RAD && abs(l.rho - it.rho * (if (abs(l.a - it.a) < Math.PI / 2) 1 else -1)) < 0.04 }) alone.add(l)
    class Found(val line: Line, val got: List<Bits>) { val views = got.map { it.k }.toSet(); val size = got.sumOf { it.doubt.size } }
    val seen = Array(alone.size * m) { Bits(0, DoubleArray(0), DoubleArray(0)) }
    crew.each(m) { k -> check(); for ((i, l) in alone.withIndex()) seen[i * m + k] = pieces(r[k], n, l.a, l.rho, near, k) }
    val all = ArrayList<Found?>()
    for ((i, l) in alone.withIndex()) {
      val got = (0 until m).map { seen[i * m + it] }.filter { it.doubt.size >= 2 }
      if (got.size >= 2) all.add(Found(l, got))
    }
    // Two lines side by side that no view shows both of are one line, and the views that show it lie apart. Not so on a floor whose
    // lines run that close anyway
    class Two(val d: Double, val i: Int, val j: Int, val both: Boolean)
    val pairs = ArrayList<Two>()
    for (i in all.indices) for (j in i + 1 until all.size) {
      val a = all[i]!!
      val z = all[j]!!
      if (abs(a.line.turn(z.line)) < 6 * RAD) pairs.add(Two(middle(z.got).let { abs(a.line.off(it[0], it[1])) }, i, j, a.views.any { it in z.views }))
    }
    if (pairs.none { it.both && it.d < 2 * ONE }) for (t in pairs.sortedWith(compareBy({ it.d }, { it.i }, { it.j }))) {
      var a = all[t.i] ?: continue
      var z = all[t.j] ?: continue
      if (t.d > ONE || a.views.any { it in z.views }) continue
      if (z.size > a.size) { val s = a; a = z; z = s }
      all[t.i] = Found(a.line, a.got + z.got)
      all[t.j] = null
    }
    val left = all.filterNotNull()
    val bits = left.flatMapIndexed { c, f -> f.got.map { c to it } }
    return Lines(
      bits.flatMap { (_, g) -> List(g.doubt.size) { g.k } }.toIntArray(), bits.flatMap { (_, g) -> g.px.asList() }.toDoubleArray(),
      bits.flatMap { (_, g) -> g.doubt.asList() }.toDoubleArray(), bits.flatMap { (c, g) -> List(g.doubt.size) { c } }.toIntArray(),
      left.flatMap { listOf(it.line.a, it.line.rho) }.toDoubleArray(),
    )
  }

  // ---------------------------------------------------------------- the rounds

  private class Joined(val first: Array<DoubleArray>, val pts: Points, val about: Solved, val wide: Double, val wideBand: Double)

  private fun join(band: Band, sure: Boolean): Joined {
    var first = p.map { it.copyOf() }.toTypedArray()
    var known = emptyList<Line>()
    var moved = false
    val nets = ArrayList<Boolean>()
    val turns = if (sure) arrayListOf(0, 1, 2) else arrayListOf(0, 1, 1, 2)
    var surface = emptyArray<Surface>()
    var last: Joined? = null
    var nr = 0
    while (nr < turns.size) {
      val turn = turns[nr]
      val anew = nr == 0 || moved
      val got = arrayOfNulls<BandCorners>(m)
      crew.each(m) { check(); got[it] = band.match(it, anew) }
      val at = got.map { it!! }
      val c = corners(turn)
      if (anew) surface = grow(LEAST, true) // later the views move by a few cm only; for finding lines that is near enough
      val lines = lines(ridges(surface), known, turn, known.isEmpty() || moved)
      moved = false
      val o = DoubleArray(2)
      val on = DoubleArray(c.i.size) { cam[c.i[it]].onto(c.at3[it * 6], c.at3[it * 6 + 1], ground, o); band.forFloor(o[0], o[1]) }
      val pts = Points(
        c.i, c.at3, c.has, on, at.flatMapIndexed { k, g -> List(g.floor.size) { k } }.toIntArray(), at.flatMap { it.room }.toDoubleArray(), at.flatMap { it.at }.toDoubleArray(),
        at.flatMap { it.floor }.toBooleanArray(), lines,
      )
      val wide = if (turn < 2) 0.012 else 0.006
      val wideBand = if (turn < 2) 8.0 else 5.0
      val s = solve(first, p, pts, wide, wideBand)
      p = s.p
      free = s.free
      known = List(lines.many) { Line(s.lines[2 * it], s.lines[2 * it + 1]) }
      lines.at = s.lines
      last = Joined(first, pts, s, wide, wideBand)
      say("round $turn: room ${pts.k.size} corners, ${share(s.miss.count { it < 4 }, s.miss.size)} % fit; floor ${c.i.size}; lines ${lines.many} with ${lines.n} pieces; ${s.steps} steps${s.net?.let { "; tiles of ${r1(100 * it.x[3])} cm, ${it.way.count { w -> w >= 0 }} lines" } ?: ""}; arm ${r2(ARM + free[0])}, up ${r2(free[2])}")
      nets.add(s.net != null)
      val end = nr == turns.size - 1
      // the tiles were understood only now: once more with them
      if (end && turns.size == (if (sure) 3 else 4) && nets.last() && !nets[nets.size - 2]) turns.add(2)
      if (!sure && (nr == 1 || end && turns.size < 5)) {
        // now that the views fit each other, the lap as a whole is looked for in the room picture once more
        val was = p.map { it.copyOf() }
        moved = begin(band, AGAIN)
        first = Array(m) { k -> DoubleArray(6) { first[k][it] + p[k][it] - was[k][it] } }
        if (moved && end) turns.addAll(listOf(1, 2))
      }
      if (nr == 1 || end && turns.size < 7) {
        if (oneTileOn(band)) {
          if (end) turns.addAll(listOf(1, 2))
          moved = true
        }
      }
      nr++
    }
    return last!!
  }

  /** Views that hang together by corners they share. A group of its own must hang on the room picture by itself, else nobody knows where it lies. */
  private fun hangOnNothing(j: Joined): BooleanArray {
    val name = IntArray(m) { it }
    val pts = j.pts
    val good = BooleanArray(pts.i.size) { j.about.sure[it] > 0.5 && j.about.onFloor[it] < 9 }
    for (c in 0..1) {
      val n = IntArray(m)
      for (i in good.indices) if (good[i] && pts.has[2 * i + c]) n[pts.i[i]]++
      for (i in 0 until m) if (n[i] >= LINK) {
        val a = name[i]
        val z = name[(i + 1 + c) % m]
        for (k in name.indices) if (name[k] == z) name[k] = a
      }
    }
    val held = IntArray(m)
    for (i in pts.k.indices) if (j.about.miss[i] < 4) held[name[pts.k[i]]]++
    return BooleanArray(m) { held[name[it]] < HOLD }
  }

  /** Two answers that each know only half of the points, for two ways to cut them in halves. */
  private fun halvesOf(j: Joined): List<Pair<Array<DoubleArray>, Array<DoubleArray>>> {
    val dice = java.util.Random(1)
    val cuts = List(2) { listOf(j.pts.i.size, j.pts.k.size, j.pts.lines.n).map { n -> BooleanArray(n) { dice.nextBoolean() } } }
    val out = arrayOfNulls<Array<DoubleArray>>(4)
    crew.each(4) { q ->
      val (a, b, c) = cuts[q / 2].map { on -> if (q % 2 == 0) on else BooleanArray(on.size) { !on[it] } }
      out[q] = solve(j.first, p, j.pts.some(a, b, c), j.wide, j.wideBand, 5).p
    }
    return listOf(out[0]!! to out[1]!!, out[2]!! to out[3]!!)
  }

  // ---------------------------------------------------------------- what is floor

  /** What a view shows on the grid [N], and where it shows something that is not the floor there. */
  private class Shown(val box: Box, val ok: BooleanArray, val stands: BooleanArray)

  private class Heights(val shown: Array<Shown>, val flat: FloatArray, val up: FloatArray)

  /** What stands up: the shift between two views that stood in different places. In [Heights]: pairs in which a pattern was really found again, lying flat and standing. */
  private fun heights(): Heights {
    val ax = axis(N)
    val cell = SIDE / N
    val boxes = Array(m) { box(it, N) }
    val grey = Array(m) { ByteArray(0) }
    val ok = Array(m) { BooleanArray(0) }
    crew.each(m) { k ->
      check()
      val q = boxes[k]
      val l = lay(k, q.w, q.h, fine[k]!!, place = plane(q, ax))
      ok[k] = BooleanArray(l.ok.size) { l.ok[it] && sq(ax[q.x0 + it % q.w]) + sq(ax[q.y0 + it / q.w]) > NEAR * NEAR }
      grey[k] = bytes(calm(l.img, ok[k], 8.0, max(0.006, noise)))
    }
    val flat = FloatArray(N * N)
    val stand = FloatArray(N * N)
    val yes = Array(m) { FloatArray(ok[it].size) }
    val all = Array(m) { FloatArray(ok[it].size) }
    crew.each(2 * m) { pair ->
      check()
      val i = pair / 2
      val j = (i + 1 + pair % 2) % m
      val p0 = boxes[i]
      val p1 = boxes[j]
      val c = Box(max(p0.y0, p1.y0), min(p0.y1, p1.y1), max(p0.x0, p1.x0), min(p0.x1, p1.x1))
      if (c.h < 32 || c.w < 32) return@each
      val n = c.w * c.h
      val a = IntArray(n) { p0.at(c.y0 + it / c.w, c.x0 + it % c.w) }
      val b = IntArray(n) { p1.at(c.y0 + it / c.w, c.x0 + it % c.w) }
      val both = BooleanArray(n) { ok[i][a[it]] && ok[j][b[it]] }
      val one = FloorCv.mat(ByteArray(n) { if (both[it]) grey[i][a[it]] else 128.toByte() }, c.w, c.h)
      val two = FloorCv.mat(ByteArray(n) { if (both[it]) grey[j][b[it]] else 128.toByte() }, c.w, c.h)
      val flow = Mat()
      val dis = DISOpticalFlow.create(DISOpticalFlow.PRESET_MEDIUM)
      val f = try {
        dis.setFinestScale(0)
        dis.calc(one, two, flow)
        FloorCv.pic(flow).a
      } finally {
        java.lang.ref.Reference.reachabilityFence(dis) // not freed as garbage while it still works
        one.release(); two.release(); flow.release()
      }
      val di = ground - cam[i].z
      val dj = ground - cam[j].z
      val high = Pic(c.w, c.h)
      for (q in 0 until n) {
        val x = ax[c.x0 + q % c.w]
        val y = ax[c.y0 + q / c.w]
        val g0 = (x - cam[i].x) / di - (x - cam[j].x) / dj
        val g1 = (y - cam[i].y) / di - (y - cam[j].y) / dj
        high.a[q] = ((f[2 * q] * g0 + f[2 * q + 1] * g1) * cell / max(g0 * g0 + g1 * g1, 0.0009)).toFloat()
      }
      val inner = FloorCv.erodeSquare(Cells(c.w, c.h, both), 5).on
      val calm = FloorCv.middle5(high).a
      // is it the same pattern, or only noise that the shift was fitted to?
      val u = FloatArray(n) { it % c.w + f[2 * it] }
      val v = FloatArray(n) { it / c.w + f[2 * it + 1] }
      val p = Pic(c.w, c.h, 1, FloatArray(n) { if (inner[it]) (grey[i][a[it]].toInt() and 255) - 128f else 0f })
      val r = FloorCv.read(Pic(c.w, c.h, 1, FloatArray(n) { if (ok[j][b[it]]) (grey[j][b[it]].toInt() and 255).toFloat() else 128f }), u, v, c.w, c.h, edge = false, other = 128.0)
      for (q in 0 until n) r.a[q] -= 128f
      fun mean(x: Pic, y: Pic?) = FloorCv.mean(if (y == null) x else Pic(c.w, c.h, 1, FloatArray(n) { x.a[it] * y.a[it] }), 11, 11).a
      val mp = mean(p, null); val mr = mean(r, null); val pp = mean(p, p); val rr = mean(r, r); val pr = mean(p, r)
      synchronized(flat) {
        for (q in 0 until n) {
          if (!inner[q]) continue
          val s = pp[q] - mp[q] * mp[q]
          val t = rr[q] - mr[q] * mr[q]
          if (!(pr[q] - mp[q] * mr[q] > 0.75f * sqrt(max(s * t, 1f)) && min(s, t) > 64f)) continue
          val up = if (abs(calm[q]) > 0.10f) 1f else 0f
          yes[i][a[q]] += up; all[i][a[q]] += 1f
          yes[j][b[q]] += up; all[j][b[q]] += 1f
          val to = (c.y0 + q / c.w) * N + c.x0 + q % c.w
          if (abs(high.a[q]) < TALL) flat[to] += 1f
          if (abs(high.a[q]) >= 0.07f) stand[to] += 1f
        }
      }
    }
    return Heights(Array(m) { k -> Shown(boxes[k], ok[k], BooleanArray(ok[k].size) { yes[k][it] > 0.6f * max(all[k][it], 1f) }) }, flat, stand)
  }

  /**
   * Floor: a pattern that was found again lying flat, or the calm surface that goes on from the feet; never what was found again standing.
   * It hangs together with the floor round the feet by more than a narrow bridge.
   */
  private fun knownFloor(high: Heights, surface: Array<Surface>, plain: Boolean): Cells {
    val ax = axis(N)
    val r = DoubleArray(N * N) { hypot(ax[it % N], ax[it / N]) }
    val yes = IntArray(N * N)
    val asked = IntArray(N * N)
    for (s in surface) for (i in s.ok.indices) {
      val to = (s.box.y0 + i / s.box.w) * N + s.box.x0 + i % s.box.w
      if (s.calm[i]) yes[to]++
      if (s.ok[i]) asked[to]++
    }
    val grown = BooleanArray(N * N) { yes[it] >= 1 && yes[it] >= 0.5 * asked[it] }
    var stands = BooleanArray(N * N) { high.up[it] > high.flat[it] }
    if (plain) { // the height of a thing smears a hand's width over the floor beside it, and a mirror image lies below the floor. Calm in nearly every view: floor
      val calm = BooleanArray(N * N) { yes[it] >= 3 && yes[it] >= SURE * asked[it] }
      val away = Cells(N, N, BooleanArray(N * N) { !(calm[it] && !stands[it]) })
      val far = if (away.count() == N * N) FloatArray(N * N) { N.toFloat() } else FloorCv.inner(away)
      val what = FloorCv.parts(Cells(N, N, BooleanArray(N * N) { calm[it] && stands[it] }), 4)
      val near = IntArray(what.n)
      for (i in far.indices) if (min(far[i].toDouble(), N.toDouble()) * cell() < FRINGE) near[what.what[i]]++
      stands = BooleanArray(N * N) { val k = what.what[it]; stands[it] && !(k > 0 && near[k].toDouble() / max(what.size(k), 1) > 0.7) } // a fringe is narrow; what is calm and broad and stands is a sofa
    }
    val up = FloorCv.large(FloorCv.close(Cells(N, N, stands), 2), 90) // small ones are glints and specks: they wander with the torch
    val flat = FloorCv.large(Cells(N, N, BooleanArray(N * N) { high.flat[it] > 0 && high.flat[it] >= high.up[it] && !up.on[it] }), 60)
    if (!plain) { // a floor with a pattern can be found again nearly everywhere: where it is not, and nothing near it, it isn't floor
      val near = FloorCv.dilate(flat, 10).on
      for (i in grown.indices) grown[i] = grown[i] && near[i]
    }
    val open = FloorCv.close(Cells(N, N, BooleanArray(N * N) { flat.on[it] || grown[it] }), 5).on
    val wide = FloorCv.dilate(up, 1).on
    val floor = Cells(N, N, BooleanArray(N * N) { open[it] && !wide[it] && asked[it] > 0 })
    val holes = FloorCv.parts(Cells(N, N, BooleanArray(N * N) { !floor.on[it] && r[it] > 0.7 }), 4)
    for (i in floor.on.indices) { // specks
      val k = holes.what[i]
      if (k == 0 || holes.size(k) >= 60) continue
      val x = holes.about[k * 5]
      val y = holes.about[k * 5 + 1]
      if (x > 0 && y > 0 && x + holes.about[k * 5 + 2] < N && y + holes.about[k * 5 + 3] < N) floor.on[i] = true
    }
    val core = FloorCv.parts(FloorCv.erode(floor, 6), 4)
    val nearest = DoubleArray(core.n) { 1e9 }
    for (i in r.indices) nearest[core.what[i]] = min(nearest[core.what[i]], r[i])
    val most = (1 until core.n).maxOfOrNull { core.size(it) } ?: 0
    val keep = BooleanArray(core.n) { it > 0 && core.size(it) > max(600.0, 0.1 * most) && nearest[it] < 0.95 }
    val round = FloorCv.dilate(Cells(N, N, BooleanArray(N * N) { keep[core.what[it]] }), 8).on
    return FloorCv.open(Cells(N, N, BooleanArray(N * N) { floor.on[it] && round[it] }), 3)
  }

  // ---------------------------------------------------------------- light, cuts, colour

  /** How bright each view is (ln, three colours), and how the torch falls off: [off] for r2, r4, y, y2 and its image in the floor, 4, 9 and 18 degrees wide. */
  private inner class Light(val each: Array<DoubleArray>, val off: DoubleArray) {
    private val glows = (4..6).any { abs(off[it]) > 0.01 }

    fun at(k: Int, px: Float, py: Float, o: FloatArray) {
      val x = (px - w / 2f) / (h / 2f)
      val y = (py - h / 2f) / (h / 2f)
      val r = x * x + y * y
      var s = r * off[0] + r * r * off[1] + y * off[2] + y * y * off[3]
      if (glows) for (e in 0..2) s += off[4 + e] * glow(k, px, py, GLOWS[e])
      for (c in 0..2) o[c] = (each[k][c] + s).toFloat().coerceIn(-1.6f, 1.2f)
    }
  }

  /** ln of the light a colour of a view (0..1) stands for. */
  private fun light(v: Float, c: Int): Float = ln(max((v - black[c].toFloat()) * white[c].toFloat(), 0.012f))

  /** Does the floor show the torch itself, straight below the phone? Then that spot is no floor; on a dull floor it is. */
  private fun showsTorch(light: Light, floor: Cells): Boolean {
    if (light.off[4] < -0.06) return true // the spot of 4 degrees that the views agree on
    val n = 128
    val ax = axis(n)
    val on = FloorCv.size(floor, n, n).on
    val top = ArrayList<Double>()
    for (k in 0 until m) {
      val l = lay(k, n, n, eighth[k]!!, 1, plane(Box(0, n, 0, n), ax))
      val v = (0 until n * n).filter { l.ok[it] && on[it] && glow(k, l.px[it], l.py[it], 4.0) > SPOT }
      if (v.size > 5) top.add(quantile(DoubleArray(v.size) { (grey(l.img.a, v[it]) / 255f).toDouble() }, 0.9))
    }
    return top.size > 2 && median(top.toDoubleArray()) > 0.85
  }

  /** How bright each view is, and how the torch falls off towards its corners: only from floor that two views see. */
  private fun even(floor: Cells, seen: Array<Shown>, plain: Boolean): Light {
    val n = 160
    val none = Light(Array(m) { DoubleArray(3) }, DoubleArray(7))
    val ax = axis(n)
    val on = FloorCv.erodeSquare(FloorCv.size(floor, n, n), 3).on
    val at = on.indices.filter { on[it] }.toIntArray()
    if (at.size < 50) return none
    val col = Array(m) { FloatArray(0) }
    val ok = Array(m) { BooleanArray(0) }
    val form = Array(m) { DoubleArray(0) }
    crew.each(m) { k ->
      check()
      val calm = Mat()
      val soft = Mat()
      val l = try {
        Imgproc.GaussianBlur(eighth[k]!!, soft, Size(0.0, 0.0), 1.5)
        soft.convertTo(calm, CvType.CV_32F, 1 / 255.0)
        lay(k, at.size, 1, calm, 1) { i, _, o -> o[0] = ax[at[i] % n]; o[1] = ax[at[i] / n]; o[2] = ground }
      } finally {
        calm.release(); soft.release()
      }
      val s = seen[k]
      ok[k] = BooleanArray(at.size) { i ->
        val r = l.img.a[3 * i]; val g = l.img.a[3 * i + 1]; val b = l.img.a[3 * i + 2]
        val y = (at[i] / n * N + N / 2) / n
        val x = (at[i] % n * N + N / 2) / n
        l.ok[i] && max(r, max(g, b)) < 0.95f && min(r, min(g, b)) > 0.005f && s.box.has(y, x) && !s.stands[s.box.at(y, x)]
      }
      col[k] = l.img.a
      form[k] = DoubleArray(at.size * 7)
      for (i in at.indices) {
        val u = (l.px[i] - w / 2f) / (h / 2f)
        val v = (l.py[i] - h / 2f) / (h / 2f)
        val r = u * u + v * v
        val t = floatArrayOf(r, r * r, v, v * v, glow(k, l.px[i], l.py[i], GLOWS[0]), glow(k, l.px[i], l.py[i], GLOWS[1]), glow(k, l.px[i], l.py[i], GLOWS[2]))
        for (e in 0..6) form[k][i * 7 + e] = t[e].toDouble()
      }
    }
    if (plain) {
      // one colour from bright to dark: whatever red and blue keep where green is gone was never light
      val g = (0 until m).flatMap { k -> at.indices.filter { ok[k][it] && col[k][3 * it + 1] < 0.6f }.map { k to it } }
      if (g.size >= 100) {
        val x = DoubleArray(g.size) { col[g[it].first][3 * g[it].second + 1].toDouble() }
        val bright = quantile(x, 0.8)
        for (c in intArrayOf(0, 2)) {
          val y = DoubleArray(g.size) { col[g[it].first][3 * g[it].second + c].toDouble() }
          val weight = DoubleArray(g.size) { 1.0 }
          var a = 0.0
          var zero = 0.0
          repeat(8) {
            val sum = weight.sum()
            val mx = x.indices.sumOf { weight[it] * x[it] } / sum
            val my = x.indices.sumOf { weight[it] * y[it] } / sum
            a = x.indices.sumOf { weight[it] * (x[it] - mx) * (y[it] - my) } / sum / max(x.indices.sumOf { weight[it] * sq(x[it] - mx) } / sum, 1e-9)
            zero = my - a * mx
            for (i in x.indices) weight[i] = 1 / (1 + sq((y[i] - a * x[i] - zero) / 0.012))
          }
          black[c] = zero.coerceIn(-0.04, 0.08)
          val top = a * bright + zero // where it is bright the colour stays as the camera gave it
          white[c] = top / max(top - black[c], 0.05)
        }
      }
      say("what the dark adds: red ${r3(black[0])}, blue ${r3(black[2])}")
    }
    for (k in 0 until m) for (i in col[k].indices) col[k][i] = light(col[k][i], i % 3)
    // the views less each other: view, view, place
    val rows = ArrayList<IntArray>()
    for (i in 0 until m) for (j in intArrayOf((i + 1) % m, (i + 2) % m)) {
      val f = at.indices.filter { ok[i][it] && ok[j][it] }
      if (f.size >= 12) for (e in f) rows.add(intArrayOf(i, j, e))
    }
    if (rows.isEmpty()) return none
    val size = m + 7
    val weight = DoubleArray(rows.size) { 1.0 }
    val row = DoubleArray(9)
    val to = IntArray(9) { if (it > 1) m + it - 2 else 0 }
    fun fill(q: Int) {
      val (i, j, e) = rows[q]
      row[0] = 1.0; row[1] = -1.0; to[0] = i; to[1] = j
      for (c in 0..6) row[2 + c] = form[i][e * 7 + c] - form[j][e * 7 + c]
    }
    fun diff(q: Int, c: Int): Double = rows[q].let { (i, j, e) -> (col[j][3 * e + c] - col[i][3 * e + c]).toDouble() }
    var s = Array(3) { DoubleArray(size) }
    repeat(4) {
      val a = Array(size) { i -> DoubleArray(size).also { it[i] = if (i < m) 4.0 else if (i < m + 4) 40.0 else 4.0 } }
      val y = Array(3) { DoubleArray(size) }
      for (q in rows.indices) {
        fill(q)
        for (u in 0..8) {
          val f = weight[q] * row[u]
          for (v in 0..8) a[to[u]][to[v]] += f * row[v]
          for (c in 0..2) y[c][to[u]] += f * diff(q, c)
        }
      }
      solveInto(a, *y)
      s = y
      for (q in rows.indices) {
        fill(q)
        var off = 0.0
        for (c in 0..2) { var d = diff(q, c); for (u in 0..8) d -= row[u] * s[c][to[u]]; off = max(off, abs(d)) }
        weight[q] = 1 / (1 + sq(off / 0.06))
      }
    }
    // the torch has one colour, and so has the picture's middle and its corner: only a little is left to each view
    val a = Array(m) { i -> DoubleArray(m).also { it[i] = 0.02 * rows.size + 40 } }
    val y = Array(3) { DoubleArray(m) }
    for (q in rows.indices) {
      val (i, j) = rows[q]
      a[i][i] += weight[q]; a[j][j] += weight[q]; a[i][j] -= weight[q]; a[j][i] -= weight[q]
      val mean = (diff(q, 0) + diff(q, 1) + diff(q, 2)) / 3
      for (c in 0..2) { val d = weight[q] * (diff(q, c) - mean); y[c][i] += d; y[c][j] -= d }
    }
    solveInto(a, *y)
    fun mean(i: Int) = (s[0][i] + s[1][i] + s[2][i]) / 3
    return Light(Array(m) { k -> DoubleArray(3) { c -> mean(k) + y[c][k] } }, DoubleArray(7) { mean(m + it) })
  }

  /** The cheapest way down through a table, at most one column a row (PanoMath.path). */
  private fun seam(cost: DoubleArray, w: Int, h: Int): IntArray {
    var c = cost.copyOf(w)
    val from = ByteArray(w * h)
    for (y in 1 until h) {
      val next = DoubleArray(w)
      for (x in 0 until w) {
        var best = c[x]
        var k = 0
        if (x > 0 && c[x - 1] + 0.01 < best) { best = c[x - 1] + 0.01; k = -1 }
        if (x + 1 < w && c[x + 1] + 0.01 < best) { best = c[x + 1] + 0.01; k = 1 }
        from[y * w + x] = k.toByte()
        next[x] = best + cost[y * w + x]
      }
      c = next
    }
    val out = IntArray(h)
    for (x in 0 until w) if (c[x] < c[out[h - 1]]) out[h - 1] = x
    for (y in h - 1 downTo 1) out[y - 1] = out[y] + from[y * w + out[y]]
    return out
  }

  private fun onGrid(x: Double, y: Double) = ((y / SIDE + 0.5) * N).toInt().coerceIn(0, N - 1) * N + ((x / SIDE + 0.5) * N).toInt().coerceIn(0, N - 1)

  /**
   * Which view shows which place: round the eye in angle ([NA]) and distance ([NR]). Between two neighbours the cut goes where they differ
   * least, and never through a place where one of them has something standing in the way.
   */
  private fun own(light: Light, floor: Cells, seen: Array<Shown>): IntArray {
    val far = DoubleArray(NR) { NEAR + (it + 0.5) / NR * (REACH - NEAR) }
    val sine = DoubleArray(NA) { sin((it + 0.5) / NA * 2 * Math.PI) }
    val cosine = DoubleArray(NA) { cos((it + 0.5) / NA * 2 * Math.PI) }
    val turn = DoubleArray(m) { k -> atan2(p[k][3] + 0.8 * sin(b[k] + p[k][0]), p[k][4] + 0.8 * cos(b[k] + p[k][0])).mod(2 * Math.PI) }
    val half = NA * 42 / 360
    val gw = 2 * half
    val from = IntArray(m) { (turn[it] / (2 * Math.PI) * NA).toInt() - half }
    val margin = Array(m) { FloatArray(0) }
    val col = Array(m) { FloatArray(0) }
    crew.each(m) { k ->
      check()
      val soft = Mat()
      val f = Mat()
      val l = try {
        Imgproc.GaussianBlur(quarter[k]!!, soft, Size(0.0, 0.0), 0.8)
        soft.convertTo(f, CvType.CV_32F, 1 / 255.0)
        lay(k, gw, NR, f) { i, j, o -> val a = Math.floorMod(from[k] + i, NA); o[0] = far[j] * sine[a]; o[1] = far[j] * cosine[a]; o[2] = ground }
      } finally {
        soft.release(); f.release()
      }
      val s = seen[k]
      val gain = FloatArray(3)
      val below = tan(GLARE) * (cam[k].z - ground)
      margin[k] = FloatArray(gw * NR)
      col[k] = l.img.a
      for (q in margin[k].indices) {
        val a = Math.floorMod(from[k] + q % gw, NA)
        val x = far[q / gw] * sine[a]
        val y = far[q / gw] * cosine[a]
        light.at(k, l.px[q], l.py[q], gain)
        for (c in 0..2) col[k][3 * q + c] = light(col[k][3 * q + c], c) + gain[c]
        val g = onGrid(x, y)
        val poor = s.box.has(g / N, g % N) && s.stands[s.box.at(g / N, g % N)] || shiny && hypot(x - cam[k].x, y - cam[k].y) < below
        margin[k][q] = if (!l.ok[q]) -1f else if (poor) 0.5f else min(min(l.px[q], w - l.px[q]), min(l.py[q], h - l.py[q]))
      }
    }
    fun strip(k: Int, a: Int) = Math.floorMod(a - from[k], NA)
    fun room(k: Int, r: Int, a: Int): Float { val i = strip(k, a); return if (i < gw) margin[k][r * gw + i] else -1f }
    fun colour(k: Int, r: Int, a: Int, c: Int): Float { val i = strip(k, a); return if (i < gw) col[k][3 * (r * gw + i) + c] else 0f }
    val order = (0 until m).sortedBy { turn[it] }.filter { !loose[it] }.ifEmpty { listOf(0) }
    val label = IntArray(NR * NA) { -1 }
    val on = BooleanArray(NR * NA) { floor.on[onGrid(far[it / NA] * sine[it % NA], far[it / NA] * cosine[it % NA])] }
    for (q in order.indices) {
      check()
      val i = order[q]
      val j = order[(q + 1) % order.size]
      val n = max(2, ((turn[j] - turn[i]).mod(2 * Math.PI) / (2 * Math.PI) * NA).toInt() + 1)
      val c = IntArray(n) { ((turn[i] / (2 * Math.PI) * NA).toInt() + it) % NA }
      val d = FloorCv.soft(Pic(n, NR, 1, FloatArray(n * NR) { e ->
        val a = c[e % n]
        var most = 0f
        for (z in 0..2) most = max(most, abs(colour(i, e / n, a, z) - colour(j, e / n, a, z)))
        min(most, 1f)
      }), 1.2).a
      val cost = DoubleArray(n * NR)
      for (r in 0 until NR) {
        fun poor(k: Int, e: Int) = if (on[r * NA + c[e]] && room(k, r, c[e]) < 1) 0.6 else 0.0
        // left of the cut shows i, right of it j: a poor place costs on the side where it would be shown
        var left = 0.0
        var right = (0 until n).sumOf { poor(j, it) }
        for (e in 0 until n) {
          left += poor(i, e)
          right -= poor(j, e)
          cost[r * n + e] = (d[r * n + e] + 0.02 + 0.15 * (left + right)) * if (on[r * NA + c[e]]) 1.0 else 0.05
        }
      }
      val edge = seam(cost, n, NR)
      for (r in 0 until NR) for (e in 0 until n) label[r * NA + c[e]] = if (e <= edge[r]) i else j
    }
    for (q in label.indices) {
      if (label[q] >= 0 && room(label[q], q / NA, q % NA) >= 1) continue
      var best = 0
      for (k in 1 until m) if (room(k, q / NA, q % NA) > room(best, q / NA, q % NA)) best = k
      label[q] = if (room(best, q / NA, q % NA) > 0) best else -1
    }
    // a few pixels of one view inside another are only noise
    val wide = NA + 16
    val lone = FloorCv.middle5(ByteArray(NR * wide) { (label[it / wide * NA + Math.floorMod(it % wide - 8, NA)] + 1).toByte() }, wide, NR)
    return IntArray(NR * NA) { q ->
      val k = (lone[q / NA * wide + q % NA + 8].toInt() and 255) - 1
      if (k >= 0 && room(k, q / NA, q % NA) >= 1) k else label[q]
    }
  }

  /** A joint: angle of its normal, metres from the middle, and for each [STEP] along it how much light it takes (the share, summed across it, in m; 0 = not measured). */
  private class Joint(val a: Double, val rho: Double, val what: FloatArray)

  /**
   * Every joint, as strong as all views together show it, along its whole length: a joint is hardly stronger than the noise of one view.
   * Also those of the tiles that no single view was sure of.
   */
  private fun joints(about: Solved, poor: Array<BooleanArray>, boxes: List<Box>, floor: Cells): List<Joint> {
    val all = ArrayList(List(about.lines.size / 2) { Line(about.lines[2 * it], about.lines[2 * it + 1]) })
    if (all.isEmpty()) return emptyList()
    about.net?.let { net ->
      for (way in 0..1) for (j in -12..12) {
        val l = Line(net.x[0] + way * Math.PI / 2, net.x[1 + way] + j * net.x[3])
        val same = all.any {
          val c = cos(l.a - it.a)
          abs(l.turn(it)) < 3 * RAD && min(abs(l.rho - it.rho), abs(l.rho + it.rho)) < 0.06 && abs(abs(c) * l.rho - (if (c < 0) -1 else 1) * it.rho) < 0.06
        }
        if (abs(l.rho) < REACH && !same) all.add(l)
      }
    }
    val nt = 25
    val nu = ceil(2 * FAR / STEP).toInt()
    val inner = FloorCv.erode(floor, 4).on // the dark foot of a wall is no joint
    val out = arrayOfNulls<Joint>(all.size)
    crew.each(all.size) { q ->
      check()
      val c = cos(all[q].a)
      val s = sin(all[q].a)
      val x = DoubleArray(nt * nu)
      val y = DoubleArray(nt * nu)
      val cell = IntArray(nt * nu)
      for (e in x.indices) {
        val r = all[q].rho + (e / nu - 12) * STEP * 0.5
        val u = -FAR + e % nu * STEP
        x[e] = c * r - s * u
        y[e] = s * r + c * u
        val i = ((y[e] / SIDE + 0.5) * N).toInt()
        val j = ((x[e] / SIDE + 0.5) * N).toInt()
        cell[e] = if (i in 0 until N && j in 0 until N && inner[i * N + j]) i * N + j else -1
      }
      if (cell.all { it < 0 }) return@each
      val over = FloatArray(nt * nu)
      val under = FloatArray(nt * nu)
      for (k in 0 until m) {
        val box = boxes[k]
        val l = lay(k, nu, nt, halves[k]!!, 1) { i, j, o -> val e = j * nu + i; o[0] = x[e]; o[1] = y[e]; o[2] = ground }
        val ok = FloatArray(nu) { i ->
          if ((0 until nt).all { j ->
              val e = j * nu + i
              l.ok[e] && cell[e] >= 0 && box.has(cell[e] / N, cell[e] % N) && !poor[k][box.at(cell[e] / N, cell[e] % N)] && glow(k, l.px[e], l.py[e], 4.0) < SPOT
            }) 1f else 0f
        }
        if (ok.sum() * nt < 200) continue
        val g = Pic(nu, nt, 1, FloatArray(nt * nu) { l.img.a[it] * ok[it % nu] })
        val near = FloorCv.mean(Pic(nu, nt, 1, FloatArray(nt * nu) { ok[it % nu] }), 9, 1).a
        val low = FloorCv.mean(g, 9, 1).a
        for (i in 0 until nu) {
          if (ok[i] == 0f) continue
          var side = 0f // what lies 3 cm beside it
          for (j in 0 until 5) side += (low[j * nu + i] + low[(nt - 1 - j) * nu + i]) / max(near[j * nu + i], 1e-3f) / 10
          for (j in 0 until nt) {
            val e = j * nu + i
            val f = min(side, 0.3f) // the dark is noisier
            over[e] += (l.img.a[e] / max(side, 0.02f) - 1).coerceIn(-0.3f, 0.3f) * f
            under[e] += f
          }
        }
      }
      if (under.none { it > 0 }) return@each
      val weight = Pic(nu, nt, 1, FloatArray(under.size) { min(under[it], 0.3f) })
      val v = Pic(nu, nt, 1, FloatArray(under.size) { if (under[it] > 0) over[it] / max(under[it], 1e-6f) * weight.a[it] else 0f })
      val floorOf = 0.05f * weight.a.max()
      /** along the line, less what lies beside it; and how much that varies 2 to 3 cm away: the noise */
      fun long(e: Double): Pair<FloatArray, Double> {
        val n = 2 * (e / STEP).toInt() + 1
        val a = FloorCv.mean(v, n, 1).a
        val b = FloorCv.mean(weight, n, 1).a
        val z = FloatArray(a.size) { a[it] / max(b[it], floorOf) }
        var sum = 0.0
        val line = FloatArray(nu) { i ->
          var beside = 0f
          for (j in 0 until 7) beside += (z[j * nu + i] + z[(nt - 1 - j) * nu + i]) / 14
          for (j in 0 until 7) sum += sq((z[j * nu + i] - beside).toDouble()) + sq((z[(nt - 1 - j) * nu + i] - beside).toDouble())
          var middle = 0f // +- 8 mm: the views lie a few mm apart
          for (j in 9 until 16) middle += (z[j * nu + i] - beside) / 7
          middle
        }
        return line to sqrt(sum / (14 * nu) + 1e-12)
      }
      val (short, n1) = long(LONG[0])
      val (wide, n2) = long(LONG[1])
      val what = FloatArray(nu) { i ->
        if (weight.a[nt / 2 * nu + i] <= 0) 0f else {
          val sure = smooth((abs(wide[i]) / n2 - 0.9) / 1.0)
          // where the short piece alone is not sure, the long one speaks for it
          val own = if (sign(short[i]) == sign(wide[i])) smooth((abs(short[i]) / n1 - 1.5) / 1.5) else 0.0
          ((wide[i] + own * (short[i] - wide[i])) * sure * 7 * STEP * 0.5).toFloat()
        }
      }
      if (what.any { it != 0f }) out[q] = Joint(all[q].a, all[q].rho, what)
    }
    val some = out.filterNotNull()
    if (some.isEmpty()) return some
    // joints of one floor are alike; what is much stronger is the foot of a wall, what is bright is no joint among dark ones
    val usual = median(some.flatMap { j -> j.what.filter { it != 0f }.map { it.toDouble() } }.toDoubleArray())
    return some.map { j -> Joint(j.a, j.rho, FloatArray(nu) { val q = j.what[it] / usual; if (q > 0 && q < 2.5) j.what[it] else 0f }) }.filter { j -> j.what.count { it != 0f } * STEP > 0.15 }
  }

  /** The joints as a picture (share of the light), 1 cm wide and soft; the second: where they are. */
  private fun draw(lines: List<Joint>, n: Int): Pair<FloatArray, FloatArray> {
    val px = SIDE / n
    val out = FloatArray(n * n)
    val took = FloatArray(n * n)
    val ax = axis(n)
    val s = 0.85 * px
    val strong = STRONG / (s * sqrt(2 * Math.PI))
    for (l in lines) {
      val c = cos(l.a)
      val sn = sin(l.a)
      for (y in 0 until n) for (x in 0 until n) {
        val q = ax[x] * c + ax[y] * sn - l.rho
        if (abs(q) >= 4 * px) continue
        val u = (ax[y] * c - ax[x] * sn + FAR) / STEP
        val i = floor(u).toInt()
        val f = u - i
        val v = (l.what.getOrElse(i) { 0f } * (1 - f) + l.what.getOrElse(i + 1) { 0f } * f)
        val k = y * n + x
        val d = (strong * v * exp(-0.5 * sq(q / s))).toFloat()
        if (abs(d) > abs(out[k])) out[k] = d // where two cross, the stronger one
        if (v != 0.0) took[k] = max(took[k], ((4 * px - abs(q)) / (1.5 * px)).coerceIn(0.0, 1.0).toFloat())
      }
    }
    return out to took
  }

  /** Detail ([l], a share of the light) without noise: what is not stronger than the noise round it goes, what is (joints, specks, scratches) stays. */
  private fun quiet(l: FloatArray, on: BooleanArray, n: Int, lines: List<Joint>, plain: Boolean): FloatArray {
    val o = Pic(n, n, 1, FloatArray(n * n) { if (on[it]) 1f else 0f })
    fun pic(f: (Int) -> Float) = Pic(n, n, 1, FloatArray(n * n) { f(it) })
    // how strong the noise is here: the middle of what is there, strong marks count little
    val wide = 0.12 / SIDE * n
    val big = FloorCv.wide(o, wide).a
    for (i in big.indices) big[i] = max(big[i], 1e-3f)
    var v = FloorCv.wide(pic { l[it] * l[it] * o.a[it] }, wide).a
    for (i in v.indices) v[i] /= big[i]
    repeat(3) {
      val was = v
      v = FloorCv.wide(pic { min(l[it] * l[it], 4 * was[it]) * o.a[it] }, wide).a
      for (i in v.indices) v[i] = v[i] / big[i] * 1.15f
    }
    var base = pic { l[it] * o.a[it] }
    for ((r, k) in listOf(3 to 1.6f, 7 to 0.5f)) {
      check()
      val was = base
      val a = FloorCv.mean(o, r, r).a
      val m1 = FloorCv.mean(was, r, r).a
      val m2 = FloorCv.mean(pic { was.a[it] * was.a[it] }, r, r).a
      base = pic {
        val z = max(a[it], 1e-3f)
        val mean = m1[it] / z
        val q = max(m2[it] / z - mean * mean, 1e-9f)
        (mean + max(1 - k * v[it] / q, 0f) * (was.a[it] - mean)) * o.a[it]
      }
    }
    val soft = FloorCv.soft(base, 1.0).a
    val (line, took) = draw(lines, n)
    val out = base.a
    for (i in out.indices) {
      var b = out[i] * smooth((abs(soft[i]) / sqrt(max(v[i], 1e-9f)) - 0.25) / 0.5).toFloat() // clouds of noise go too
      if (plain && b > 0) b *= 0.3f // on a floor of one colour a bright streak is the mirror image of a light: it wanders from view to view
      // a breath of what was there stays, or the floor looks like plastic and shows bands
      out[i] = (b * (1 - took[i]) + line[i] + GRAIN * (l[i] - b) * (1 - took[i])) * o.a[i]
    }
    return out
  }

  private class Painted(var pic: Pic, var on: Cells, val who: ByteArray)

  /** The picture itself, from the full views and only where floor is known: detail changes over 1 cm at a cut, light over a hand's width. */
  private fun paint(light: Light, label: IntArray, floor: Cells, poor: Array<BooleanArray>, boxes: List<Box>, lines: List<Joint>, noisy: Boolean, plain: Boolean): Painted {
    val n = PX
    val ax = axis(n)
    val top = FloatArray(n * n * 3)
    val bottom = FloatArray(n * n * 3)
    val tw = FloatArray(n * n)
    val bw = FloatArray(n * n)
    val bad = BooleanArray(n * n) // the view that would have to show the place shows something else there
    val want = FloorCv.size(FloorCv.dilate(floor, 7), n, n).on
    val who = ByteArray(n * n) { i ->
      val r = hypot(ax[i % n], ax[i / n])
      val j = floor((r - NEAR) / (REACH - NEAR) * NR).toInt()
      if (want[i] && j in 0 until NR) label[j * NA + (turn(ax[i % n], ax[i / n]) * NA).toInt() % NA].toByte() else -1
    }
    val pxm = n / SIDE
    val pad = (0.16 * pxm).toInt()
    for (k in 0 until m) {
      check()
      var y0 = n; var y1 = -1; var x0 = n; var x1 = -1
      for (i in who.indices) if (who[i].toInt() == k) { y0 = min(y0, i / n); y1 = max(y1, i / n); x0 = min(x0, i % n); x1 = max(x1, i % n) }
      if (y1 < 0) continue
      val q = Box(max(0, y0 - pad) / 4 * 4, min(n, y1 + pad), max(0, x0 - pad) / 4 * 4, min(n, x1 + pad))
      val v = lap.view(k)
      val l = try { lay(k, q.w, q.h, v, place = plane(q, ax)) } finally { v.release() }
      val size = q.w * q.h
      val mine = Pic(q.w, q.h, 1, FloatArray(size) { if (who[(q.y0 + it / q.w) * n + q.x0 + it % q.w].toInt() == k) 1f else 0f })
      val b = boxes[k]
      val bx = FloatArray(size) { ((ax[q.x0 + it % q.w] / SIDE + 0.5) * N - 0.5 - b.x0).toFloat() }
      val by = FloatArray(size) { ((ax[q.y0 + it / q.w] / SIDE + 0.5) * N - 0.5 - b.y0).toFloat() }
      val st = FloorCv.mat(Cells(b.w, b.h, poor[k])).let { t -> try { FloorCv.read(t, bx, by, q.w, q.h, Imgproc.INTER_NEAREST, edge = false, other = 1.0).a } finally { t.release() } }
      val o = Pic(q.w, q.h)
      val gain = FloatArray(3)
      for (i in 0 until size) {
        val off = st[i] > 0 || shiny && glow(k, l.px[i], l.py[i], 4.0) > SPOT
        if (off && mine.a[i] > 0) bad[(q.y0 + i / q.w) * n + q.x0 + i % q.w] = true
        o.a[i] = if (!l.ok[i]) 0f else if (off) 0.001f else 1f
        light.at(k, l.px[i], l.py[i], gain)
        for (c in 0..2) l.img.a[3 * i + c] = (l.img.a[3 * i + c] / 255f - black[c].toFloat()) * white[c].toFloat() * exp(gain[c])
      }
      val low = FloorCv.wide(Pic(q.w, q.h, 3, FloatArray(size * 3) { l.img.a[it] * o.a[it / 3] }), 0.05 * pxm).a
      val near = FloorCv.wide(o, 0.05 * pxm).a
      val w1 = FloorCv.soft(mine, max(0.005 * pxm, 0.8)).a
      val w2 = FloorCv.wide(mine, 0.06 * pxm).a
      for (i in 0 until size) {
        val to = (q.y0 + i / q.w) * n + q.x0 + i % q.w
        val a = w1[i] * o.a[i]
        val z = w2[i] * o.a[i]
        tw[to] += a
        bw[to] += z
        for (c in 0..2) {
          val lo = low[3 * i + c] / max(near[i], 1e-3f)
          top[3 * to + c] += (l.img.a[3 * i + c] - lo) * a
          bottom[3 * to + c] += lo * z
        }
      }
    }
    val seen = BooleanArray(n * n) { who[it] >= 0 && bw[it] > 1e-3f && tw[it] > 1e-3f }
    for (i in top.indices) { top[i] /= max(tw[i / 3], 1e-3f); bottom[i] /= max(bw[i / 3], 1e-3f) }
    val calm = if (!noisy) null else quiet(FloatArray(n * n) { i ->
      val e = 3 * i
      0.3f * top[e] / max(bottom[e], 0.02f) + 0.6f * top[e + 1] / max(bottom[e + 1], 0.02f) + 0.1f * top[e + 2] / max(bottom[e + 2], 0.02f)
    }, seen, n, lines, plain)
    for (i in top.indices) top[i] = if (seen[i / 3]) (bottom[i] + if (calm == null) top[i] else calm[i / 3] * bottom[i]).coerceIn(0f, 1f) else 0f
    val not = FloorCv.dilate(FloorCv.openSquare(Cells(n, n, bad), 2), (0.012 * pxm).toInt()).on
    return Painted(Pic(n, n, 3, top), Cells(n, n, BooleanArray(n * n) { seen[it] && !not[it] }), who)
  }

  /** The room picture looked at straight down from the eye, and where it shows floor. */
  private class Down(val img: Pic, val on: Cells)

  private var bandSeen: Cells? = null

  private fun bandDown(n: Int): Down {
    val bw = lap.bandW
    val bh = lap.bandH
    val ax = axis(n)
    val seen = bandSeen ?: FloorCv.erodeSquare(Cells(bw, bh + 1, BooleanArray(bw * (bh + 1)) { it < bw * bh && lap.seen[it] }), 9).also { bandSeen = it }
    val u = DoubleArray(n * n) { turn(ax[it % n], ax[it / n]) }
    val el = DoubleArray(n * n) { atan2(ground, hypot(ax[it % n], ax[it / n])) }
    val v = DoubleArray(n * n) { (lap.top - el[it] / RAD) / lap.high }
    // round the back the picture goes on with its first columns
    val row = ByteArray(bw * 3)
    val wide = Mat(bh, bw + 4, CvType.CV_8UC3)
    val img = try {
      for (y in 0 until bh) {
        System.arraycopy(lap.band, y * bw * 3, row, 0, row.size)
        wide.put(y, 0, row)
        wide.put(y, bw, row.copyOf(12))
      }
      FloorCv.read(wide, FloatArray(n * n) { (u[it] * bw - 0.5).toFloat() }, FloatArray(n * n) { (v[it] * bh - 0.5).toFloat() }, n, n)
    } finally {
      wide.release()
    }
    for (i in img.a.indices) img.a[i] /= 255f
    val on = BooleanArray(n * n) { i ->
      val x = (u[i] * lap.far.w).toInt() % lap.far.w
      val y = (v[i] * lap.far.h).toInt().coerceIn(0, lap.far.h - 1)
      v[i] > 0 && v[i] < 1 && seen.on[(v[i] * bh).toInt().coerceIn(0, bh - 1) * bw + (u[i] * bw).toInt() % bw] && abs(lap.far.a[y * lap.far.w + x] * sin(el[i]) - ground) < 0.06
    }
    return Down(img, Cells(n, n, on))
  }

  /** The last difference in light to the room picture (ln), seen where both show floor; further in it is the middle of what was found. [level]: known already. */
  private fun shade(pic: Pic, floor: Cells, band: Down, level: Double?): Pic {
    val n = band.on.w
    val f = FloorCv.share(floor, n, n, Imgproc.INTER_AREA).a
    val small = FloorCv.size(pic, n, n, Imgproc.INTER_AREA)
    val both = Pic(n, n, 1, FloatArray(n * n) { if (f[it] > 0.95f && band.on.on[it]) 1f else 0f })
    val s = 0.08 / SIDE * n
    val near = FloorCv.soft(both, s).a
    fun soft(q: Pic) = FloorCv.soft(Pic(n, n, 3, FloatArray(n * n * 3) { q.a[it] * both.a[it / 3] }), s).a.also { for (i in it.indices) it[i] /= max(near[i / 3], 1e-3f) }
    val a = soft(small)
    val b = soft(band.img)
    val ratio = FloatArray(a.size) { ln(max(b[it], 1e-3f) / max(a[it], 1e-3f)) }
    val good = BooleanArray(n * n) { both.a[it] > 0 && near[it] > 0.3f }
    val mean = FloatArray(3) { level?.toFloat() ?: 0f }
    if (good.count { it } < 80) return Pic(n, n, 3, FloatArray(n * n * 3) { mean[it % 3] })
    if (level == null) {
      for (c in 0..2) mean[c] = median(good.indices.filter { good[it] }.map { ratio[3 * it + c].toDouble() }.toDoubleArray()).toFloat()
      for (i in good.indices) good[i] = good[i] && (0..2).all { abs(ratio[3 * i + it] - mean[it]) < 0.5f }
    } else for (i in good.indices) {
      // towards the band's own floor only the brightness follows, its colour in the dark is not to be trusted
      val d = ((0..2).sumOf { (ratio[3 * i + it] - mean[it]).toDouble() } / 3).toFloat().coerceIn(-0.9f, 0.5f)
      for (c in 0..2) ratio[3 * i + c] = d + mean[c]
    }
    val far = (if (level == null) 0.35 else WIDE) / SIDE * n
    val some = FloorCv.soft(Pic(n, n, 1, FloatArray(n * n) { if (good[it]) 1f else 0f }), far).a
    val d = FloorCv.soft(Pic(n, n, 3, FloatArray(n * n * 3) { if (good[it / 3]) ratio[it] - mean[it % 3] else 0f }), far).a
    val ax = axis(n)
    return Pic(n, n, 3, FloatArray(n * n * 3) {
      val i = it / 3
      val t = smooth((hypot(ax[i % n], ax[i / n]) - 0.6) / 1.4)
      (mean[it % 3] + d[it] / max(some[i], 1e-4f) * ((some[i] / (if (level == null) 0.15 else 0.3)).coerceIn(0.0, 1.0) * t)).toFloat()
    })
  }

  /** How much brighter the room picture is than the views where both see the same places, whatever they are: ln. The colour stays: the white balance is locked for turn and lap. */
  private fun exposure(band: Band): Double {
    val s = Start(band)
    val soft = Array(m) { k ->
      val f = Mat()
      val o = Mat()
      try {
        eighth[k]!!.convertTo(f, CvType.CV_32F, 1 / 255.0)
        Imgproc.GaussianBlur(f, o, Size(0.0, 0.0), 1.5)
        FloorCv.pic(o).a
      } finally {
        f.release(); o.release()
      }
    }
    val o = DoubleArray(3)
    var seen = 0
    val all = ArrayList<Double>()
    for (i in s.view.indices) {
      val k = s.view[i]
      val x = s.pts[3 * i]
      val y = s.pts[3 * i + 1]
      cam[k].back(x, y, s.pts[3 * i + 2], o)
      if (!(o[2] > 0 && o[0] > 20 && o[0] < w - 20 && o[1] > 20 && o[1] < h - 20)) continue
      seen++
      val v = FloatArray(3) { between(soft[k], w / 8, h / 8, ((o[0] + 0.5) / 8 - 0.5).toFloat(), ((o[1] + 0.5) / 8 - 0.5).toFloat(), 3, it) }
      val j = ((lap.top - atan2(s.pts[3 * i + 2], hypot(x, y)) / RAD) / lap.high * lap.bandH).coerceIn(0.0, lap.bandH - 1.0).toInt()
      val at = (j * lap.bandW + (turn(x, y) * lap.bandW).toInt() % lap.bandW) * 3
      val b = FloatArray(3) { (lap.band[at + it].toInt() and 255) / 255f }
      if (v.max() < 0.9f && b.max() < 0.9f && v.min() > 0.08f && b.min() > 0.05f) all.add((0..2).sumOf { (GREY[it] * (ln(b[it]) - light(v[it], it))).toDouble() })
    }
    return if (seen < 200 || all.size < 200) 0.0 else median(all.toDoubleArray()).coerceIn(-0.4, 0.4)
  }

  /** Each colour over the places that count, spread over [s] of them. */
  private fun spread(t: Pic, on: FloatArray, s: Double): Pic {
    val q = FloorCv.wide(Pic(t.w, t.h, t.c, FloatArray(t.a.size) { t.a[it] * on[it / t.c] }), s)
    val o = FloorCv.wide(Pic(t.w, t.h, 1, on), s).a
    for (i in q.a.indices) q.a[i] /= max(o[i / t.c], 1e-5f)
    return q
  }

  private class Even(val pic: Pic, val floor: Cells, val tone: Pic?)

  /** A floor of one colour: what isn't it goes, and the light on it becomes even. Gives the picture, what is left of the floor, and the plain tone everywhere. */
  private fun oneColour(pic: Pic, floor: Cells): Even {
    val h = 512
    val n = pic.w
    val px = SIDE / h
    val small = FloorCv.size(pic, h, h, Imgproc.INTER_AREA)
    val f = FloorCv.share(floor, h, h, Imgproc.INTER_AREA).a.let { s -> Cells(h, h, BooleanArray(h * h) { s[it] > 0.99f }) }
    val q = tint(small)
    val o = FloorCv.erode(f, 1).on
    if (o.count { it } < 1500) return Even(pic, floor, null)
    val at = o.indices.filter { o[it] }
    val usual = FloatArray(3) { c -> median(DoubleArray(at.size) { q.a[3 * at[it] + c].toDouble() }).toFloat() }
    var on = FloatArray(h * h) { if (o[it] && abs(q.a[3 * it + 1] - usual[1]) < 0.2f && abs(q.a[3 * it + 2] - usual[2]) < 0.2f) 1f else 0f }
    val odd = FloatArray(h * h)
    repeat(3) {
      val near = spread(q, on, 0.22 / px).a
      for (i in odd.indices) {
        val d = q.a[3 * i] - near[3 * i]
        odd[i] = max(max(abs(q.a[3 * i + 1] - near[3 * i + 1]), abs(q.a[3 * i + 2] - near[3 * i + 2])) / 0.10f, if (d < 0) -d / 0.17f else d / 0.20f)
      }
      on = FloatArray(h * h) { if (o[it] && odd[it] < 1) 1f else 0f }
    }
    // a joint is dark too, but thin
    val gone = FloorCv.dilate(FloorCv.open(Cells(h, h, BooleanArray(h * h) { odd[it] >= 1 && f.on[it] }), 1), 2).on
    val left = FloorCv.large(Cells(h, h, BooleanArray(h * h) { f.on[it] && !gone[it] }), 100)
    if (left.count() < 1500) return Even(pic, floor, null)
    val weight = Pic(h, h, 1, FloatArray(h * h) { if (left.on[it]) on[it] else 0f })
    val t = Pic(h, h, 3, FloatArray(h * h * 3) { ln(max(small.a[it], 0.004f)) })
    val grey = FloatArray(h * h) { grey(t.a, it) }
    // the tone is that of the well lit part, a little brighter still: the torch looks along the floor, but straight at the walls
    val some = grey.indices.filter { weight.a[it] > 0 }
    val middle = quantile(DoubleArray(some.size) { grey[some[it]].toDouble() }, 0.75)
    val lit = some.filter { abs(grey[it] - middle) < 0.2 }
    val tone = DoubleArray(3) { c -> median(DoubleArray(lit.size) { t.a[3 * lit[it] + c].toDouble() }) }
    val add = middle - (0..2).sumOf { GREY[it] * tone[it] } + LIFT
    // near a place its own surroundings, further out what lies further on
    val over = DoubleArray(h * h)
    val under = DoubleArray(h * h)
    var share = 1.0
    for (s in doubleArrayOf(0.45, 0.9, 1.8)) {
      val a = FloorCv.wide(Pic(h, h, 1, FloatArray(h * h) { ((grey[it] - middle) * weight.a[it]).toFloat() }), s / px).a
      val b = FloorCv.wide(weight, s / px).a
      for (i in over.indices) { over[i] += share * a[i]; under[i] += share * b[i] }
      share *= 0.05
    }
    val want = Pic(h, h, 3, FloatArray(h * h * 3) { (tone[it % 3] + add + KEEP * over[it / 3] / max(under[it / 3], 1e-9)).toFloat() })
    val here = spread(t, weight.a, EVEN / px).a
    val near = FloorCv.wide(weight, EVEN / px).a
    val k = FloorCv.size(Pic(h, h, 3, FloatArray(h * h * 3) { if (near[it / 3] > 1e-3f) want.a[it] - here[it] else 0f }), n, n, Imgproc.INTER_LINEAR).a
    for (i in k.indices) k[i] = exp(ln(max(pic.a[i], 0.004f)) + k[i]).coerceIn(0f, 1f)
    val more = FloorCv.share(left, n, n, Imgproc.INTER_LINEAR).a
    for (i in want.a.indices) want.a[i] = exp(want.a[i])
    return Even(Pic(n, n, 3, k), Cells(n, n, BooleanArray(n * n) { floor.on[it] && more[it] > 0.5f }), FloorCv.size(want, n, n, Imgproc.INTER_LINEAR))
  }

  /**
   * On a floor with a pattern: what looks unlike the floor and is cut off by the edge of what is shown (the leg of a chair and its shadow, the
   * hem of a curtain, half a rug) goes: it would lie there like a sticker. What is unlike the floor and lies on it whole stays. The second: how
   * much went, a share of the floor.
   */
  private fun cutOff(pic: Pic, floor: Cells): Pair<Cells, Double> {
    val h = 512
    val n = pic.w
    val px = SIDE / h
    val small = FloorCv.size(pic, h, h, Imgproc.INTER_AREA)
    val f = FloorCv.share(floor, h, h, Imgproc.INTER_AREA).a.let { s -> Cells(h, h, BooleanArray(h * h) { s[it] > 0.99f }) }
    if (f.count() < 1500) return floor to 0.0
    val o = FloatArray(h * h) { if (f.on[it]) 1f else 0f }
    val t = tint(spread(small, o, 1.2))
    // a fourth measure: how lively the pattern is, within 4 cm
    val l = Pic(h, h, 1, FloatArray(h * h) { ln(grey(small.a, it) + DARK) })
    val far = spread(l, o, 3.0).a
    val lively = spread(Pic(h, h, 1, FloatArray(h * h) { min(abs(l.a[it] - far[it]), 0.5f) }), o, 3.5).a
    val q = Pic(h, h, 4, FloatArray(h * h * 4) { if (it % 4 < 3) t.a[it / 4 * 3 + it % 4] else ln(lively[it / 4] + 0.02f) })
    val at = f.on.indices.filter { f.on[it] }
    val usual = DoubleArray(4) { c -> median(DoubleArray(at.size) { q.a[4 * at[it] + c].toDouble() }) }
    val wide = DoubleArray(4) { c -> 2.5 * max(1.48 * median(DoubleArray(at.size) { abs(q.a[4 * at[it] + c] - usual[c]) }), 0.05) }
    var on = FloatArray(h * h) { i -> if (f.on[i] && (0..3).all { abs(q.a[4 * i + it] - usual[it]) < wide[it] }) 1f else 0f }
    val colour = FloatArray(h * h) // how odd: colour and light
    val pattern = FloatArray(h * h) // and how lively
    repeat(4) {
      check()
      val c = 0.30 / px
      val b = FloorCv.wide(Pic(h, h, 1, on), c).a
      val near = spread(q, on, c).a
      val d = DoubleArray(h * h * 4) { val z = b[it / 4]; q.a[it] - (near[it] * z + 0.05 * usual[it % 4]) / (z + 0.05) }
      val some = on.indices.filter { on[it] > 0 }
      val limit = DoubleArray(4) { e ->
        val a = doubleArrayOf(ODD[1], ODD[0], ODD[0], ODD[3])[e]
        if (some.isEmpty()) a else (3.5 * 1.48 * median(DoubleArray(some.size) { abs(d[4 * some[it] + e]) })).coerceIn(a, 1.5 * a)
      }
      on = FloatArray(h * h) { i ->
        val z = d[4 * i]
        colour[i] = max(if (z < 0) -z / limit[0] else z / ODD[2], max(abs(d[4 * i + 1]) / limit[1], abs(d[4 * i + 2]) / limit[2])).toFloat()
        pattern[i] = (d[4 * i + 3] / limit[3]).toFloat()
        if (f.on[i] && max(colour[i], pattern[i]) < 1) 1f else 0f
      }
    }
    val a = FloorCv.open(Cells(h, h, BooleanArray(h * h) { colour[it] >= 1 && f.on[it] }), 1).on // joints are thin: they stay
    val z = FloorCv.open(Cells(h, h, BooleanArray(h * h) { pattern[it] >= 1 && f.on[it] }), 5).on // and lively along a narrow band only
    val clear = FloorCv.large(Cells(h, h, BooleanArray(h * h) { a[it] || z[it] }), 12).on
    // what is clearly odd takes the less odd round it with it
    val weak = FloorCv.open(Cells(h, h, BooleanArray(h * h) { max(colour[it], 0.8f * pattern[it]) >= 0.7f && f.on[it] }), 1).on
    var near = Cells(h, h, clear)
    repeat(5) { val more = FloorCv.dilate(near, 2).on; near = Cells(h, h, BooleanArray(h * h) { clear[it] || weak[it] && more[it] }) }
    val odd = FloorCv.parts(FloorCv.close(near, 3), 8)
    val rim = FloorCv.dilate(Cells(h, h, BooleanArray(h * h) { !f.on[it] }), 4).on
    val touch = BooleanArray(odd.n)
    for (i in rim.indices) if (rim[i] && odd.what[i] > 0 && odd.size(odd.what[i]) >= 25) touch[odd.what[i]] = true
    val gone = FloorCv.dilate(Cells(h, h, BooleanArray(h * h) { touch[odd.what[it]] }), 3).on
    val left = FloorCv.large(FloorCv.open(Cells(h, h, BooleanArray(h * h) { f.on[it] && !gone[it] }), 5), 800)
    val more = FloorCv.share(left, n, n, Imgproc.INTER_LINEAR).a
    return Cells(n, n, BooleanArray(n * n) { floor.on[it] && more[it] > 0.5f }) to 1 - left.count().toDouble() / f.count()
  }

  /** The plain tone beside the floor: what lies near a place counts most, what lies further on only where there is nothing nearer. No detail. */
  private fun toneOf(pic: Pic, floor: BooleanArray): Pic {
    val s = 128
    val n = pic.w
    val part = FloorCv.share(Cells(n, n, floor), s, s, Imgproc.INTER_AREA).a
    if (part.sum() < 5) return Pic(n, n, 3)
    val q = FloorCv.size(Pic(n, n, 3, FloatArray(pic.a.size) { if (floor[it / 3]) pic.a[it] else 0f }), s, s, Imgproc.INTER_AREA).a
    fun wide(t: FloatArray, c: Int, by: Double) = FloorCv.soft(Pic(s, s, c, t), by, Core.BORDER_CONSTANT).a
    // a dark rug or the foot of a chair doesn't set the tone: what is unlike the floor further round counts little
    val own = FloatArray(q.size) { ln(max(q[it] / max(part[it / 3], 1e-3f), 0.01f)) }
    var count = FloatArray(s * s) { if (part[it] > 0.3f) part[it] else 0f }
    val at = count.indices.filter { count[it] > 0 }
    val usual = FloatArray(3) { c -> if (at.isEmpty()) 0f else median(DoubleArray(at.size) { own[3 * at[it] + c].toDouble() }).toFloat() }
    for (by in doubleArrayOf(20.0, 14.0)) {
      val a = wide(FloatArray(own.size) { own[it] * count[it / 3] }, 3, by)
      val b = wide(count, 1, by)
      count = FloatArray(s * s) { i ->
        val d = DoubleArray(3) { c -> (own[3 * i + c] - (a[3 * i + c] + 0.02f * usual[c]) / (b[i] + 0.02f)).toDouble() }
        val light = d.sum() / 3
        // another colour, or much darker; brighter is only light
        val odd = d.sumOf { sq(it - light) } / sq(0.12) + sq(min(0.0, light + 0.15) / 0.25)
        (part[i] / sq(1 + odd)).toFloat()
      }
    }
    val over = DoubleArray(s * s * 3)
    val under = DoubleArray(s * s)
    var share = 1.0
    for (by in doubleArrayOf(2.5, 5.0, 9.0, 16.0, 28.0)) {
      val a = wide(FloatArray(own.size) { exp(own[it]) * count[it / 3] }, 3, by)
      val b = wide(count, 1, by)
      for (i in over.indices) over[i] += share * a[i]
      for (i in under.indices) under[i] += share * b[i]
      share *= 0.12
    }
    return FloorCv.size(Pic(s, s, 3, FloatArray(over.size) { (over[it] / max(under[it / 3], 1e-7)).toFloat() }), n, n, Imgproc.INTER_CUBIC)
  }

  /** How far inside the walls a place of the floor's plane lies, m: beyond a wall's foot that plane is the wall itself. */
  private fun inside(x: Double, y: Double): Double {
    val o = lap.outline ?: return 9.0
    val a = turn(x, y) * o.size - 0.5
    val i = floor(a).toInt()
    val f = a - i
    return o[Math.floorMod(i, o.size)] * (1 - f) + o[Math.floorMod(i + 1, o.size)] * f - hypot(x, y)
  }

  // ---------------------------------------------------------------- all of it

  private var clock = System.nanoTime()
  private fun tick(name: String) {
    val t = System.nanoTime()
    ms[name] = (t - clock) / 1_000_000
    clock = t
  }

  private fun picture(): FloorOut {
    val n = PX
    fun nothing() = FloorOut(ByteArray(0), ByteArray(0), "little", mapOf("area" to 0.0), ms, p.asList())
    clock = System.nanoTime()
    open(); tick("open")
    val band = Band()
    val sure = begin(band); tick("begin")
    val j: Joined
    try { j = join(band, sure) } catch (e: NoFloor) { return nothing() }
    tick("join")
    val two = halvesOf(j)
    val plain = rough < PLAIN
    hangOnNothing(j).copyInto(loose)
    // on a floor of one colour nobody sees a few cm: such views stay where the sensor and their neighbours put them. On a pattern they'd show
    if (plain) loose.fill(false) else if (loose.any { it }) say("views ${loose.indices.filter { loose[it] }} hang on nothing: left out")
    val high = heights()
    val surface = try { grow(NEAR, false) } catch (e: NoFloor) { return nothing() }
    val floor = knownFloor(high, surface, plain); tick("check")
    if (floor.count() * sq(SIDE / N) < 0.3) return nothing() // nothing that can be believed to be floor
    val light = even(floor, high.shown, plain)
    shiny = showsTorch(light, floor)
    // a view that shows something else where another one shows the floor must not have the say there
    val calm = BooleanArray(N * N)
    for (s in surface) for (i in s.calm.indices) if (s.calm[i]) calm[(s.box.y0 + i / s.box.w) * N + s.box.x0 + i % s.box.w] = true
    val flat = FloorCv.large(Cells(N, N, BooleanArray(N * N) { high.flat[it] > 0 && high.flat[it] >= high.up[it] }), 60).on
    val poor = Array(m) { k -> val s = surface[k]; BooleanArray(s.calm.size) { val to = (s.box.y0 + it / s.box.w) * N + s.box.x0 + it % s.box.w; !s.calm[it] && calm[to] && !flat[to] } }
    val boxes = surface.map { it.box }
    val label = own(light, floor, Array(m) { k -> val s = high.shown[k]; Shown(s.box, s.ok, BooleanArray(s.stands.size) { s.stands[it] || poor[k][it] }) }); tick("own")
    val noisy = noise > NOISY
    val lines = if (noisy) joints(j.about, poor, boxes, floor) else emptyList(); tick("joints")
    if (lines.isNotEmpty()) say("${lines.size} joints drawn")
    val seen = paint(light, label, floor, poor, boxes, lines, noisy, plain)
    val down = bandDown(256)
    val whole = FloorCv.size(floor, n, n, Imgproc.INTER_LINEAR).on
    var on = Cells(n, n, BooleanArray(n * n) { whole[it] && seen.on.on[it] })
    var pic = seen.pic
    var tone: Pic? = null
    var level: Double? = null
    var went = 0.0
    if (plain) {
      val e = oneColour(pic, on)
      pic = e.pic; on = e.floor; tone = e.tone
      level = exposure(band)
      say("the room picture is brighter by ${r2(level)}")
    } else {
      val (left, share) = cutOff(pic, on)
      on = left; went = share
      say("cut off by the edge and left out: ${(100 * went).toInt()} % of the floor")
    }
    check()
    val gain = shade(pic, on, down, level).let { g -> for (i in g.a.indices) g.a[i] = exp(g.a[i]); FloorCv.size(g, n, n, Imgproc.INTER_LINEAR).a }
    for (i in gain.indices) pic.a[i] = (pic.a[i] * gain[i]).coerceIn(0f, 1f)
    val px = SIDE / n
    val inner = FloorCv.inner(on)
    val beside = tone?.also { for (i in gain.indices) it.a[i] = (it.a[i] * gain[i]).coerceIn(0f, 1f) } ?: toneOf(pic, BooleanArray(n * n) { inner[it] * px > 0.04 })
    val rgb = ByteArray(n * n * 3)
    for (i in 0 until n * n) {
      val a = smooth((inner[i] * px - 0.03) / 0.08).toFloat()
      for (c in 0..2) rgb[3 * i + c] = ((pic.a[3 * i + c] * a + beside.a[3 * i + c] * (1 - a)).coerceIn(0f, 1f) * 255 + 0.5f).toInt().toByte()
    }
    val away = FloorCv.inner(Cells(n, n, BooleanArray(n * n) { !on.on[it] }))
    val ax = axis(n)
    val much = Pic(n, n, 1, FloatArray(n * n) {
      val x = ax[it % n]
      val y = ax[it / n]
      ((1 - smooth((away[it] * px - 1.8) / 0.8)) * smooth((inside(x, y) + 0.014) / 0.016) * (1 - smooth((hypot(x, y) - 2.5) / 0.25))).toFloat()
    })
    val less = FloorCv.size(much, ON, ON, Imgproc.INTER_AREA).a
    tick("paint")
    val s = signs(j, two, band, pic, on, seen.who, went, lines, noisy && plain); tick("signs")
    return FloorOut(rgb, ByteArray(ON * ON) { (less[it].coerceIn(0f, 1f) * 255 + 0.5f).toInt().toByte() }, whyNot(s), s, ms, p.asList())
  }

  // ---------------------------------------------------------------- may it be shown?

  /** What the phone itself can know about how right a floor is. */
  private fun signs(j: Joined, two: List<Pair<Array<DoubleArray>, Array<DoubleArray>>>, band: Band, pic: Pic, on: Cells, who: ByteArray, went: Double, lines: List<Joint>, calm: Boolean): Map<String, Double> {
    val n = PX
    val o = LinkedHashMap<String, Double>()
    val ax = axis(n)
    for (i in who.indices) if (!on.on[i]) who[i] = -1
    val at = (n / 256 until n step n / 128).flatMap { y -> (n / 256 until n step n / 128).map { y * n + it } }.filter { who[it] >= 0 }
    o["area"] = at.size * sq(SIDE / 128)
    if (at.size < 30) return o
    val far = ArrayList<Double>()
    val q = DoubleArray(3)
    val u = DoubleArray(2)
    val v = DoubleArray(2)
    for ((a, z) in two) {
      val ca = cams(a)
      val cz = cams(z)
      for (i in at) {
        val k = who[i].toInt()
        cam[k].back(ax[i % n], ax[i / n], ground, q)
        ca[k].onto(q[0], q[1], ground, u)
        cz[k].onto(q[0], q[1], ground, v)
        far.add(1000 * hypot(u[0] - v[0], u[1] - v[1]))
      }
    }
    o["apart"] = quantile(far.toDoubleArray(), 0.9)
    o["apart_mid"] = median(far.toDoubleArray())
    // the room picture: how many corners fit, and what each view hangs on
    val good = j.about.miss.indices.filter { j.about.miss[it] < 4 }
    o["fit"] = if (j.about.miss.isEmpty()) 0.0 else good.size.toDouble() / j.about.miss.size
    o["held"] = good.size.toDouble()
    val per = IntArray(m)
    for (i in good) per[j.pts.k[i]]++
    o["views"] = per.count { it >= 6 }.toDouble()
    o["loose"] = loose.count { it }.toDouble()
    o["went"] = went
    // the floor against the picture's own floor, where both show it: what one would see as a step
    val n2 = 640
    val down = bandDown(n2)
    val mine = FloorCv.size(pic, n2, n2, Imgproc.INTER_AREA)
    val f = FloorCv.size(on, n2, n2)
    val both = FloorCv.erodeSquare(Cells(n2, n2, BooleanArray(n2 * n2) { f.on[it] && down.on.on[it] }), 9)
    o["off_n"] = 0.0
    if (both.count() > 500) {
      fun mat(p: Pic, ok: BooleanArray) = FloorCv.mat(bytes(calm(Pic(n2, n2, 1, FloatArray(n2 * n2) { grey(p.a, it) }), ok, 10.0)), n2, n2)
      val a = mat(mine, f.on)
      val z = mat(down.img, down.on.on)
      try {
        val c = FloorCv.corners(a, both, 300, 8)
        val (t, ok) = FloorCv.follow(a, z, c, 31, 2, 0.25 / SIDE * n2)
        val d = ok.indices.filter { ok[it] }.map { 1000.0 * hypot(t[2 * it] - c[2 * it], t[2 * it + 1] - c[2 * it + 1]) * SIDE / n2 }.toDoubleArray()
        o["off_n"] = d.size.toDouble()
        if (d.size >= 10) { o["off_band"] = median(d); o["off_band90"] = quantile(d, 0.8) }
      } finally {
        a.release(); z.release()
      }
    }
    steps(j, pic, on, who, lines, calm, o)
    // floor that lies beyond the room's own walls: then the lap as a whole lies wrong, or the walls do
    o["beyond"] = on.on.indices.count { on.on[it] && inside(ax[it % n], ax[it / n]) < -0.10 }.toDouble() / max(1, on.count())
    val like = Start(band).each(p)
    o["alike"] = if (like == null) 0.0 else like.first.indices.sumOf { like.first[it] * like.second[it] } / max(like.second.sum(), 1.0)
    return o
  }

  /**
   * How large the steps are that somebody sees: at places all along the cuts the two views that meet there are laid over each other. Where both
   * show something (a joint, a speck, a pattern), how far is it moved? mm, one number for each place with something to see; and how many places
   * there were where the two show something, but not the same.
   */
  private fun steps(j: Joined, pic: Pic, on: Cells, who: ByteArray, lines: List<Joint>, calm: Boolean, o: MutableMap<String, Double>) {
    val n = PX
    val half = 12
    val reach = 8
    val px = SIDE / n
    o["seen_n"] = 0.0; o["seen_mid"] = 0.0; o["seen90"] = 0.0; o["seen_broken"] = 0.0; o["seen_looked"] = 0.0
    // one place every 5 cm or so
    val cell = 0.05 / px
    val used = HashSet<Int>()
    val all = ArrayList<IntArray>()
    var edges = 0
    for (y in 0 until n - 1) for (x in 0 until n - 1) {
      val i = y * n + x
      if (!on.on[i] || who[i] < 0) continue
      for (next in intArrayOf(i + n, i + 1)) {
        if (who[next] < 0 || who[next] == who[i]) continue
        edges++
        if (used.add((y / cell).toInt() * 4096 + (x / cell).toInt())) all.add(intArrayOf(y, x, who[i].toInt(), who[next].toInt()))
      }
    }
    if (edges < 20) return
    val every = if (all.size > 260) max(1, all.size / 260 + 1) else 1
    val keep = all.filterIndexed { i, _ -> i % every == 0 }
    val g = FloorCv.soft(Pic(n, n, 1, FloatArray(n * n) { grey(pic.a, it) }), 1.5)
    val wide = FloorCv.wide(g, 7.0).a
    val drawn = if (calm) draw(lines, n).second else null
    val big = half + reach + 6
    val side = 2 * big + 1
    val inner = side - 12
    val small = inner - 2 * reach
    val found = DoubleArray(keep.size) { -1.0 } // -2: broken
    val looked = BooleanArray(keep.size)
    /** the strongest 4 % */
    fun top(v: FloatArray) = v.sortedArray().let { s -> val c = (s.size + 24) / 25; (s.size - c until s.size).sumOf { s[it].toDouble() } / c }
    crew.each(keep.size) { e ->
      check()
      val (y, x, i, k) = keep[e]
      val rows = max(0, y - half) until min(n, y + half)
      val cols = max(0, x - half) until min(n, x + half)
      if (rows.sumOf { r -> cols.count { on.on[r * n + it] } } < 0.98 * rows.count() * cols.count()) return@each
      looked[e] = true
      val two = arrayOfNulls<FloatArray>(2)
      for ((q, view) in intArrayOf(i, k).withIndex()) {
        val l = lay(view, side, side, fine[view]!!, 1) { c, r, to -> to[0] = ((x + c - big + 0.5) / n - 0.5) * SIDE; to[1] = ((y + r - big + 0.5) / n - 0.5) * SIDE; to[2] = ground }
        if (l.ok.count { it } <= 0.97 * l.ok.size) return@each
        val lum = max(median(DoubleArray(l.img.a.size) { l.img.a[it].toDouble() }), 0.02).toFloat()
        val s = FloorCv.soft(l.img, 7.0).a
        two[q] = FloatArray(inner * inner) { val c = (it / inner + 6) * side + it % inner + 6; (l.img.a[c] - s[c]) / lum }
      }
      val a = Pic(small, small, 1, FloatArray(small * small) { two[0]!![(it / small + reach) * inner + it % small + reach] })
      val mean = a.a.average().toFloat()
      for (c in a.a.indices) a.a[c] -= mean
      // is there anything to see? the noise of both is what doesn't agree when they lie best on each other
      val ma = FloorCv.mat(a)
      val mb = FloorCv.mat(Pic(inner, inner, 1, two[1]!!))
      val mr = Mat()
      val r = try { Imgproc.matchTemplate(mb, ma, mr, Imgproc.TM_CCOEFF_NORMED); FloorCv.pic(mr) } finally { ma.release(); mb.release(); mr.release() }
      val best = r.a.max()
      val soft = FloorCv.soft(a, 1.5).a
      val middle = soft.average()
      val spread = sqrt(soft.sumOf { sq(it - middle) } / soft.size)
      if (top(FloatArray(soft.size) { abs(soft[it]) }) < max(SEEN, 2.5 * spread)) return@each // noise is everywhere alike, a mark is not
      if (drawn != null) {
        // a drawn joint is one line for all views and can't be broken at a cut; how far the views lie beside it is counted below
        if (rows.any { q -> cols.any { drawn[q * n + it] > 0.5f } }) return@each
        // noise and mirror images were taken out: is the mark still there in what is shown?
        val shown = rows.flatMap { q -> cols.map { val c = q * n + it; abs(g.a[c] / max(wide[c], 0.02f) - 1) } }.toFloatArray()
        if (top(shown) < SEEN / 2) return@each
      }
      if (best < 0.45f) { found[e] = -2.0; return@each }
      var least = 1e9
      for (q in r.a.indices) if (r.a[q] > best - 0.06f) least = min(least, hypot(q / r.w - reach.toDouble(), q % r.w - reach.toDouble()))
      found[e] = least * px * 1000
    }
    val out = ArrayList(found.filter { it >= 0 })
    // and the long lines: how far each view's pieces lie beside the line all share, against the next view that shows it
    val l = j.pts.lines
    for (c in 0 until l.many) {
      val beside = (0 until m).mapNotNull { k -> l.k.indices.filter { l.c[it] == c && l.k[it] == k }.ifEmpty { null }?.map { 1000 * j.about.beside[it] }?.average() }
      for (q in 1 until beside.size) out.add(abs(beside[q] - beside[q - 1]))
    }
    o["seen_n"] = out.size.toDouble()
    if (out.isNotEmpty()) { o["seen_mid"] = median(out.toDoubleArray()); o["seen90"] = quantile(out.toDoubleArray(), 0.9) }
    o["seen_broken"] = found.count { it == -2.0 }.toDouble()
    o["seen_looked"] = looked.count { it }.toDouble()
  }

  private class NoFloor : Exception("no floor at the feet")

  companion object {
    private const val RAD = Math.PI / 180
    private const val ARM = 0.33
    private const val REACH = 3.2
    private const val LEAST = 0.34
    private const val FAR = 3.3
    private const val EDGE = 14
    /** m from the middle: as near to the feet as floor is shown. The solve begins at [LEAST]: there are feet. */
    private const val NEAR = 0.27
    /** m, the square of the picture */
    const val SIDE = 5.6
    const val PX = 1024
    const val ON = 512
    private const val NOISY = 0.007
    private const val AGAIN = 0.15
    /** from here on the likeness to the room picture says where the lap begins */
    private const val LIKE = 0.25
    private val GREY = floatArrayOf(0.3f, 0.6f, 0.1f)
    /** yaw, tilt, roll, x, y, z against the sensor and the arm; and from view to view */
    private val NEAR_SENSOR = doubleArrayOf(1.0 * RAD, 0.5 * RAD, 0.4 * RAD, 0.07, 0.07, 0.05)
    private val NEAR_NEXT = doubleArrayOf(0.3 * RAD, 0.5 * RAD, 0.4 * RAD, 0.03, 0.03, 0.02)
    /** what all views share, and how far it may be from nothing: arm longer, hand aside, phone higher, everything turned, tilted, rolled, the turn's middle elsewhere (x, y), the sensor drifting on the way round */
    private val COMMON = doubleArrayOf(0.15, 0.06, 0.12, 1.2 * RAD, 0.8 * RAD, 0.5 * RAD, 0.12, 0.12, 1.5 * RAD)
    private const val SHARED = 9
    /** how exactly tiles are laid */
    private const val GRID_TURN = 0.4 * RAD
    private const val GRID_OFF = 0.006
    private const val BAND_W = 2048
    /** m a pixel, where views are compared */
    private const val MAP = 0.008
    /** the grid on which the calm surface grows (2.2 cm), and what is added before a logarithm against the noise of the dark */
    private const val GROW = 256
    private const val DARK = 0.02f
    private const val TURNS = 180
    private const val PIECE = 0.24
    /** m: nearer to each other than this two lines may be one */
    private const val ONE = 0.18
    /** the grid on which floor is judged: 1.1 cm */
    private const val N = 512
    private const val TALL = 0.045f
    /** corners that tie two views, corners of the room picture that hold a group of views */
    private const val LINK = 6
    private const val HOLD = 20
    /** straight below the phone a shiny floor shows the torch itself */
    private const val GLARE = 9 * RAD
    private val GLOWS = doubleArrayOf(4.0, 9.0, 18.0)
    /** share of the views that see a place as calm surface; m from floor that nothing speaks against */
    private const val SURE = 0.8
    private const val FRINGE = 0.15
    private const val SPOT = 0.22f
    /** how much the brightness at the feet may vary for a floor to be of one colour */
    private const val PLAIN = 0.11
    private const val NA = 1080
    private const val NR = 200
    private const val STEP = SIDE / 1024
    private val LONG = doubleArrayOf(0.10, 0.30)
    /** joints are drawn this much stronger than measured: the camera smooths thin lines away together with its noise */
    private const val STRONG = 3.0
    private const val GRAIN = 0.12f
    private const val WIDE = 1.0
    private const val EVEN = 0.08
    private const val LIFT = 0.15
    private const val KEEP = 0.4
    /** how unlike the floor round it: in colour, darker, brighter, livelier (ln) */
    private val ODD = doubleArrayOf(0.12, 0.26, 0.60, 0.7)
    /** a mark has to be this much darker or brighter than the floor round it before anybody sees it broken */
    private const val SEEN = 0.035
    private val LIMITS = mapOf(
      "area" to 2.5, "went" to 0.3, "seen" to 12.0, "broken" to 0.15, "apart" to 60.0, "alike" to 0.10, "fit" to 0.45, "held" to 60.0, "band" to 45.0, "band90" to 80.0, "beyond" to 0.4,
    )

    /** Null, or why this floor must not be shown. Said for the log, never for the user. The first question is what somebody would see. */
    fun whyNot(s: Map<String, Double>): String? {
      fun q(k: String) = LIMITS.getValue(k)
      fun v(k: String) = s[k] ?: 0.0
      return when {
        v("area") < q("area") -> "little"
        v("went") > q("went") -> "cut" // rugs, chairs or their shadows are cut off by the edge: what is left is patchwork
        v("seen_n") >= 5 && v("seen90") > q("seen") -> "step" // joints or marks are moved at the cuts
        v("seen_broken") >= 5 && v("seen_broken") > q("broken") * (v("seen_n") + v("seen_broken")) -> "broken" // what two neighbours show there isn't the same at all
        v("apart") > q("apart") -> "apart" // the measurements contradict each other
        v("alike") < q("alike") || v("fit") < q("fit") || v("held") < q("held") -> "band" // nobody knows where in the room it lies
        v("off_n") >= 25 && (v("off_band") > q("band") || v("off_band90") > q("band90")) -> "place"
        v("beyond") > q("beyond") -> "walls"
        else -> null
      }
    }

    private fun cell() = SIDE / N
    private fun axis(n: Int) = DoubleArray(n) { ((it + 0.5) / n - 0.5) * SIDE }
    private fun sq(v: Double) = v * v
    private fun grey(a: FloatArray, i: Int) = GREY[0] * a[3 * i] + GREY[1] * a[3 * i + 1] + GREY[2] * a[3 * i + 2]
    private fun grey(a: ByteArray, i: Int) = GREY[0] * (a[3 * i].toInt() and 255) + GREY[1] * (a[3 * i + 1].toInt() and 255) + GREY[2] * (a[3 * i + 2].toInt() and 255)
    private fun smooth(v: Double): Double { val t = v.coerceIn(0.0, 1.0); return t * t * (3 - 2 * t) }
    /** How far round from ahead to the right: 0..1. */
    private fun turn(x: Double, y: Double): Double = (atan2(x, y) / (2 * Math.PI)).mod(1.0)
    private fun share(a: Int, b: Int) = if (b == 0) 0 else 100 * a / b
    private fun first(a: DoubleArray): Int { var k = 0; for (i in a.indices) if (a[i] > a[k]) k = i; return k }
    private fun r1(v: Double) = Math.rint(v * 10) / 10
    private fun r2(v: Double) = Math.rint(v * 100) / 100
    private fun r3(v: Double) = Math.rint(v * 1000) / 1000

    private fun quantile(a: DoubleArray, q: Double): Double {
      val s = a.sortedArray()
      val at = q * (s.size - 1)
      val i = at.toInt()
      return s[i] + (at - i) * (s[min(i + 1, s.size - 1)] - s[i])
    }
    private fun median(a: DoubleArray) = quantile(a, 0.5)

    /** Read between places, as OpenCV does: in steps of 1/32. */
    private fun between(a: FloatArray, w: Int, h: Int, x: Float, y: Float, c: Int = 1, e: Int = 0): Float {
      val u = Math.rint(x * 32.0).toInt()
      val v = Math.rint(y * 32.0).toInt()
      val i = u shr 5
      val j = v shr 5
      val f = (u and 31) / 32f
      val g = (v and 31) / 32f
      fun at(q: Int, r: Int) = a[(r.coerceIn(0, h - 1) * w + q.coerceIn(0, w - 1)) * c + e]
      return (at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - g) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * g
    }

    /** Only the detail, equally strong everywhere: light doesn't count. Nothing weaker than [least] is made strong: that is noise. */
    fun calm(g: Pic, ok: BooleanArray, s: Double, least: Double = 0.006): Pic {
      val o = Pic(g.w, g.h, 1, FloatArray(ok.size) { if (ok[it]) 1f else 0f })
      val n = FloorCv.wide(o, s).a
      for (i in n.indices) n[i] = max(n[i], 1e-3f)
      val low = FloorCv.wide(Pic(g.w, g.h, 1, FloatArray(ok.size) { g.a[it] * o.a[it] }), s).a
      val d = FloatArray(ok.size) { (g.a[it] - low[it] / n[it]) * o.a[it] }
      val v = FloorCv.wide(Pic(g.w, g.h, 1, FloatArray(ok.size) { d[it] * d[it] }), s).a
      return Pic(g.w, g.h, 1, FloatArray(ok.size) { (d[it] / max(sqrt(v[it] / n[it]), least.toFloat())).coerceIn(-4f, 4f) * o.a[it] })
    }
    private fun bytes(p: Pic) = ByteArray(p.a.size) { (p.a[it] * 32 + 128).coerceIn(0f, 255f).toInt().toByte() }

    /** Brightness and two colour differences, as logarithms: light changes the first and hardly the others. */
    private fun tint(p: Pic): Pic {
      val o = Pic(p.w, p.h, 3)
      for (i in 0 until p.w * p.h) {
        val r = ln(p.a[3 * i] + DARK)
        val g = ln(p.a[3 * i + 1] + DARK)
        val b = ln(p.a[3 * i + 2] + DARK)
        o.a[3 * i] = GREY[0] * r + GREY[1] * g + GREY[2] * b
        o.a[3 * i + 1] = r - g
        o.a[3 * i + 2] = b - g
      }
      return o
    }

    /** a x = y for each y, which becomes x. [a] is symmetric and positive (Cholesky), and is used up. */
    private fun solveInto(a: Array<DoubleArray>, vararg y: DoubleArray) {
      val n = a.size
      for (j in 0 until n) {
        val r = a[j]
        for (k in 0 until j) {
          var s = r[k]
          val q = a[k]
          for (i in 0 until k) s -= r[i] * q[i]
          r[k] = s / q[k]
        }
        var d = r[j]
        for (i in 0 until j) d -= r[i] * r[i]
        r[j] = sqrt(max(d, 1e-12))
      }
      for (v in y) {
        for (i in 0 until n) { var s = v[i]; val r = a[i]; for (k in 0 until i) s -= r[k] * v[k]; v[i] = s / r[i] }
        for (i in n - 1 downTo 0) { var s = v[i]; for (k in i + 1 until n) s -= a[k][i] * v[k]; v[i] = s / a[i][i] }
      }
    }
  }
}
