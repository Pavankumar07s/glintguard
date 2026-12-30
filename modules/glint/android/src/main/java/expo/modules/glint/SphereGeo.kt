package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The view from inside as one ball of photos: the cameras, and the round picture all photos are laid on (the "chart"). The steps after it are
 * SphereMatch, SphereSolve and so on. No Android in here: a laptop runs it with OpenCV for Java.
 *
 * Room: metres from the place where the person stood, x to the right of the turn's start, y ahead, z up. Bearings and elevations in degrees.
 * Places in a photo or a chart are continuous: the middle of the first pixel is 0.5. All pictures are RGB, 8 bit, unless something else is said.
 */

/** Mats that are let go together, whatever happens. */
internal class Bag : Closeable {
  private val all = ArrayList<Mat>()
  fun <T : Mat> add(m: T): T { all.add(m); return m }
  fun mat(): Mat = add(Mat())
  /** Lets go of one of them now. */
  fun drop(m: Mat) { all.remove(m); m.release() }
  /** This one stays: whoever gets it lets go of it. */
  fun keep(m: Mat): Mat { all.remove(m); return m }
  override fun close() { all.forEach { it.release() } }
}

/** A very wide blur, made on a picture 4 times smaller: nobody sees the difference, and it takes a tenth of the time. */
internal fun wideBlur(a: Mat, out: Mat, sigma: Double) = Bag().use { b ->
  val less = b.mat()
  val size = a.size()
  Imgproc.resize(a, less, Size(size.width / 4, size.height / 4), 0.0, 0.0, Imgproc.INTER_AREA)
  Imgproc.GaussianBlur(less, less, Size(0.0, 0.0), sigma / 4)
  Imgproc.resize(less, out, size, 0.0, 0.0, Imgproc.INTER_LINEAR)
}

/** One photo: [rows] = right, up and forward in the room (9 numbers), [at] = where it was taken, [spin] = radians it turns while it is read, left to right. */
internal class SphereCam(val name: String, var rows: DoubleArray, var at: DoubleArray, val spin: Double = 0.0) {
  fun bear() = PanoMath.bearing(rows)
  fun copy() = SphereCam(name, rows.copyOf(), at.copyOf(), spin)

  companion object {
    /** The unit of the places that RoomPano solved, metres. */
    const val ARM = 0.4
    /** Of the level turn: [at] in arms, as RoomPano has it. */
    fun level(name: String, rows: DoubleArray, at: DoubleArray) = SphereCam(name, rows, DoubleArray(3) { at[it] * ARM })
    /** Of the floor lap: held a little ahead and lower. The solve finds out where. [rows], [spin]: as FloorViews has them. */
    fun floor(name: String, rows: DoubleArray, spin: Double): SphereCam {
      val b = atan2(rows[6], rows[7])
      return SphereCam(name, rows, doubleArrayOf(0.33 * sin(b), 0.33 * cos(b), -0.2), spin)
    }
  }
}

/** The lens all photos share: size of an upright photo and its focal length in px. "Seen" = in the photo, "true" = as a lens without a bend would show it. */
internal class SphereLens(val w: Int, val h: Int, val f: Double) {
  private val cx = w / 2.0
  private val cy = h / 2.0

  /** Seen -> true. Writes x, y. */
  fun flat(x: Double, y: Double, out: DoubleArray, o: Int = 0) {
    val a = x - cx
    val b = y - cy
    val k = 1 + BEND * (a * a + b * b) / (f * f)
    out[o] = a * k + cx
    out[o + 1] = b * k + cy
  }

  /** True -> seen. */
  fun bent(x: Double, y: Double, out: DoubleArray, o: Int = 0) {
    val a = x - cx
    val b = y - cy
    var u = a
    var v = b
    repeat(3) {
      val k = 1 + BEND * (u * u + v * v) / (f * f)
      u = a / k
      v = b / k
    }
    out[o] = u + cx
    out[o + 1] = v + cy
  }

  /** The way a true place looks into the room, x, y, z. [unit]: 1 long, else 1 along the camera's axis (so times the depth = the thing). */
  fun ray(c: SphereCam, x: Double, y: Double, out: DoubleArray, o: Int = 0, unit: Boolean = true) {
    val r = c.rows
    val a = (x - cx) / f
    val b = -(y - cy) / f
    var dx = a * r[0] + b * r[3] + r[6]
    var dy = a * r[1] + b * r[4] + r[7]
    val dz = a * r[2] + b * r[5] + r[8]
    if (c.spin != 0.0) {
      val t = c.spin * (x / w - 0.5)
      val p = cos(t)
      val q = sin(t)
      val e = dx * p + dy * q
      dy = dy * p - dx * q
      dx = e
    }
    val n = if (unit) sqrt(dx * dx + dy * dy + dz * dz) else 1.0
    out[o] = dx / n
    out[o + 1] = dy / n
    out[o + 2] = dz / n
  }

  /** Where a camera sees something that lies [vx], [vy], [vz] from it: the true place, and how far along its axis (0 or less = behind it). */
  fun pixel(c: SphereCam, vx: Double, vy: Double, vz: Double, out: DoubleArray, o: Int = 0) {
    val r = c.rows
    var x = cx
    var y = cy
    var z = 0.0
    // which moment it was read depends on where it is seen
    repeat(if (c.spin != 0.0) 3 else 1) {
      var ax = vx
      var ay = vy
      if (c.spin != 0.0) {
        val t = -c.spin * (x.coerceIn(0.0, w.toDouble()) / w - 0.5)
        val p = cos(t)
        val q = sin(t)
        ax = vx * p + vy * q
        ay = vy * p - vx * q
      }
      z = ax * r[6] + ay * r[7] + vz * r[8]
      val k = f / max(z, 1e-6)
      x = cx + k * (ax * r[0] + ay * r[1] + vz * r[2])
      y = cy - k * (ax * r[3] + ay * r[4] + vz * r[5])
    }
    out[o] = x
    out[o + 1] = y
    out[o + 2] = z
  }

  private companion object {
    /** true = seen * (1 + BEND r^2), r in focal lengths. */
    const val BEND = -0.03
  }
}

/** All photos of a room. The first [level] of [cams] are of the level turn, the others of the floor lap in the order round the circle. */
internal class SphereIn(
  val lens: SphereLens, val cams: List<SphereCam>, val level: Int,
  /** The upright photo of a camera, RGB; of the level turn grey and half as big is enough. Whoever asks lets go of it. Is asked from several threads, and more than once. */
  val view: (Int) -> Mat,
) {
  val floor get() = cams.size - level
}

/** What the solve found: the cameras where they really stood, and the points they share. */
internal class SphereSolved(
  val lens: SphereLens, val cams: List<SphereCam>, val level: Int,
  /** z of the floor */
  val ground: Double,
  /** x, y, z of each point */
  val points: DoubleArray,
  /** for each time a point was seen: which point, by which camera, at which true place (x, y), and how many px beside it */
  val point: IntArray, val cam: IntArray, val place: DoubleArray, val miss: DoubleArray,
  /** for each point: how far apart the ways are from which it was seen, degrees. Small = its distance is not sure */
  val apart: DoubleArray,
) {
  val floor get() = cams.size - level
}

/** For each place of the small chart: where the photo shows it ([at], 2 floats: column and row in the grid it was made of), and whether it does ([on], 0 or 1). */
internal class SphereMap(val at: Mat, val on: Mat) : Closeable {
  override fun close() { at.release(); on.release() }
}

/** The picture of the level turn: [rgb] all round from the turn's start, [seen] (0 or 1) = photographed, [top] = elevation of its upper edge. */
internal class SphereBand(val rgb: Mat, val seen: Mat, val top: Double) : Closeable {
  val perDeg get() = rgb.cols() / 360.0
  /** where it shows the finds, by their id: bearing, elevation. Only those that are known for sure */
  var finds: Map<Int, DoubleArray> = emptyMap()
  override fun close() { rgb.release(); seen.release() }
}

/**
 * The one picture all photos are laid on: round, straight down is the middle, every degree of elevation is equally long. No line where it
 * closes and no trouble at the feet; the lower part of the band lies in its outer ring.
 */
internal object SphereChart {
  /** pixels a degree */
  const val PPD = 16
  /** up to this elevation */
  const val TOP = 4.0
  const val N = 3008
  const val C = N / 2.0
  /** maps of places are kept this much smaller */
  const val LOW = 4
  const val SMALL = N / LOW
  private const val DEG = 180 / PI

  /** A direction -> its place on the whole chart, x, y. */
  fun place(dx: Double, dy: Double, dz: Double, out: DoubleArray, o: Int = 0) {
    val h = hypot(dx, dy)
    val r = (90 + atan2(dz, h) * DEG) * PPD / max(h, 1e-9)
    out[o] = C + r * dx
    out[o + 1] = C - r * dy
  }

  /** Bearing (-180..180) and elevation of the pixels of a chart [n] wide, from [x0], [y0] to before [x1], [y1], row by row. */
  inline fun each(n: Int, x0: Int, y0: Int, x1: Int, y1: Int, job: (k: Int, rel: Float, el: Float) -> Unit) {
    val s = N.toDouble() / n
    var k = 0
    for (j in y0 until y1) {
      val y = C - (j + 0.5) * s
      for (i in x0 until x1) {
        val x = (i + 0.5) * s - C
        job(k++, Math.toDegrees(atan2(x, y)).toFloat(), (sqrt(x * x + y * y) / PPD - 90).toFloat())
      }
    }
  }

  /**
   * Turns round where the places of a photo lie. [p]: x, y on the whole chart for a grid of [w] x [h] places in the photo; [near]: 1 / distance of
   * each, for what is in front wins. The map gives column and row in that grid.
   */
  fun invert(p: FloatArray, near: FloatArray, w: Int, h: Int): SphereMap {
    val n = SMALL
    val sum = FloatArray(n * n * 3)
    for (k in 0 until w * h) {
      val x = p[2 * k] / LOW - 0.5f
      val y = p[2 * k + 1] / LOW - 0.5f
      if (!(x > -1 && y > -1 && x < n && y < n)) continue
      val i = floor(x).toInt()
      val j = floor(y).toInt()
      val a = x - i
      val b = y - j
      val front = exp(6 * near[k])
      for (dy in 0..1) for (dx in 0..1) {
        val u = i + dx
        val v = j + dy
        if (u < 0 || v < 0 || u >= n || v >= n) continue
        val g = (if (dx == 1) a else 1 - a) * (if (dy == 1) b else 1 - b) * front
        val o = (v * n + u) * 3
        sum[o] += g * (k % w)
        sum[o + 1] += g * (k / w)
        sum[o + 2] += g
      }
    }
    val hit = ByteArray(n * n)
    for (k in hit.indices) {
      val o = 3 * k
      val g = sum[o + 2]
      if (g > 1e-3f) {
        hit[k] = 1
        sum[o] /= g; sum[o + 1] /= g; sum[o + 2] = 1f
      } else { sum[o] = 0f; sum[o + 1] = 0f; sum[o + 2] = 0f }
    }
    Bag().use { b ->
      // small gaps between the grid's places are filled from round about
      val is1 = b.add(Mat(n, n, CvType.CV_8UC1))
      is1.put(0, 0, hit)
      val five = b.add(Mat.ones(5, 5, CvType.CV_8U))
      val wide = b.mat()
      val full = b.mat()
      Imgproc.dilate(is1, wide, five)
      Imgproc.erode(wide, full, five, Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(0.0))
      val m = b.add(Mat(n, n, CvType.CV_32FC3))
      m.put(0, 0, sum)
      val soft = b.mat()
      Imgproc.GaussianBlur(m, soft, Size(0.0, 0.0), 1.2)
      val on = ByteArray(n * n).also { full.get(0, 0, it) }
      val at = FloatArray(n * n * 2)
      val row = FloatArray(n * 3)
      for (y in 0 until n) {
        soft.get(y, 0, row)
        for (x in 0 until n) {
          val k = y * n + x
          val g = row[3 * x + 2]
          val from = hit[k].toInt() != 0
          at[2 * k] = if (from) sum[3 * k] else row[3 * x] / max(g, 1e-6f)
          at[2 * k + 1] = if (from) sum[3 * k + 1] else row[3 * x + 1] / max(g, 1e-6f)
          if (g <= 1e-3f) on[k] = 0
        }
      }
      val atMat = Mat(n, n, CvType.CV_32FC2)
      atMat.put(0, 0, at)
      full.put(0, 0, on)
      return SphereMap(atMat, b.keep(full))
    }
  }

  /**
   * A photo laid on a part of the chart, from [x0], [y0] to before [x1], [y1]; the chart is [less] times smaller than the whole one. [m]: columns and
   * rows of a photo that is [wide] px wide (0 = as wide as [img]). [img]: any type OpenCV can read between pixels. Gives the picture and where it shows something (0 or 255).
   */
  fun lay(img: Mat, m: SphereMap, x0: Int, y0: Int, x1: Int, y1: Int, less: Int = 1, wide: Int = 0): Pair<Mat, Mat> = Bag().use { b ->
    val s = less.toDouble() / LOW
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    way.put(0, 0, s, 0.0, (x0 + 0.5) * s - 0.5, 0.0, s, (y0 + 0.5) * s - 0.5)
    val size = Size((x1 - x0).toDouble(), (y1 - y0).toDouble())
    val how = Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP
    val at = b.mat()
    Imgproc.warpAffine(m.at, at, way, size, how, Core.BORDER_REPLICATE)
    if (wide != 0 && wide != img.cols()) {
      val k = img.cols().toDouble() / wide
      at.convertTo(at, -1, k)
      Core.add(at, Scalar.all(0.5 * k - 0.5), at)
    }
    val on = b.mat()
    val ons = b.mat()
    m.on.convertTo(on, CvType.CV_32F)
    Imgproc.warpAffine(on, ons, way, size, how)
    val ok = b.mat()
    Core.compare(ons, Scalar(0.99), ok, Core.CMP_GT)
    val none = b.mat()
    val out = b.mat()
    Imgproc.remap(img, out, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    b.keep(out) to b.keep(ok)
  }

  /** The band on a part of a chart [n] wide, and where it was photographed (0 or 1). */
  fun band(b: SphereBand, n: Int, x0: Int = 0, y0: Int = 0, x1: Int = n, y1: Int = n): Pair<Mat, Mat> = Bag().use { g ->
    val pad = 16
    val pic = g.mat()
    Core.copyMakeBorder(b.rgb, pic, 0, 0, pad, pad, Core.BORDER_WRAP)
    val seen = g.mat()
    Core.copyMakeBorder(b.seen, seen, 0, 0, pad, pad, Core.BORDER_WRAP)
    if (n < N * 0.75) Imgproc.GaussianBlur(pic, pic, Size(0.0, 0.0), 0.35 * N / n * 22.7 / 16)
    val s = b.perDeg
    val at = g.add(Mat(y1 - y0, x1 - x0, CvType.CV_32FC2))
    val row = FloatArray((x1 - x0) * 2)
    for (y in y0 until y1) {
      each(n, x0, y, x1, y + 1) { k, rel, el ->
        row[2 * k] = ((if (rel < 0) rel + 360 else rel) * s - 0.5 + pad).toFloat()
        row[2 * k + 1] = ((b.top - el) * s - 0.5).toFloat()
      }
      at.put(y - y0, 0, row)
    }
    val none = g.mat()
    val out = g.mat()
    val on = g.mat()
    Imgproc.remap(pic, out, at, none, Imgproc.INTER_LINEAR)
    Imgproc.remap(seen, on, at, none, Imgproc.INTER_NEAREST)
    g.keep(out) to g.keep(on)
  }

  /** Where a stored band was photographed: what is not is black and reaches its upper or lower end. A little narrower, for its rim is soft. */
  fun seenIn(rgb: Mat): Mat = Bag().use { b ->
    val w = rgb.cols()
    val h = rgb.rows()
    val c = b.mat()
    val most = b.mat()
    Core.extractChannel(rgb, most, 0)
    for (k in 1..2) { Core.extractChannel(rgb, c, k); Core.max(most, c, most) }
    val f = b.mat()
    most.convertTo(f, CvType.CV_32F)
    Imgproc.blur(f, f, Size(5.0, 5.0))
    val dark = b.mat()
    Core.compare(f, Scalar(2.5), dark, Core.CMP_LT)
    val framed = b.mat()
    Core.copyMakeBorder(dark, framed, 1, 1, 0, 0, Core.BORDER_CONSTANT, Scalar(255.0))
    // everything black that hangs together with the upper or lower end gets another tone
    val none = b.mat()
    for (y in intArrayOf(0, h + 1)) Imgproc.floodFill(framed, none, Point(0.0, y.toDouble()), Scalar(128.0))
    val out = b.mat()
    Core.compare(framed.submat(1, h + 1, 0, w).also { b.add(it) }, Scalar(128.0), out, Core.CMP_NE)
    Core.min(out, Scalar(1.0), out)
    val seven = b.add(Mat.ones(7, 7, CvType.CV_8U))
    val seen = b.mat()
    Imgproc.erode(out, seen, seven, Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(1.0))
    b.keep(seen)
  }
}
