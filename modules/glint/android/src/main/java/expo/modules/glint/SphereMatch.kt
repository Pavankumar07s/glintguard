package expo.modules.glint

import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvException
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.features2d.SIFT
import org.opencv.imgproc.Imgproc
import java.lang.ref.Reference
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sqrt

/** The same spots seen in two photos: number [a] of the first photo's spots is number [b] of the second one's, and so on. */
internal class SphereSame(val first: Int, val second: Int, val a: IntArray, val b: IntArray)

/** [spots]: for each photo x, y of its spots, as seen. [same]: which of them are the same. [crew]: threads that may help with what comes next. */
internal class SphereSpots(val spots: List<DoubleArray>, val same: List<SphereSame>, val crew: Crew? = null)

/**
 * Step 1 of the view from inside: finds the same spots in photos that look the same way, those of the floor lap and of the level turn. A wrong
 * pair does little harm here, SphereSolve throws out what does not fit.
 */
internal class SphereMatch(private val all: SphereIn, private val crew: Crew, private val say: (String) -> Unit, private val check: () -> Unit) {
  private val lens = all.lens
  private val cams = all.cams

  fun run(): SphereSpots {
    val spots = arrayOfNulls<DoubleArray>(cams.size)
    val signs = arrayOfNulls<Mat>(cams.size) // what the surroundings of each spot look like, a row for each
    val ways = arrayOfNulls<FloatArray>(cams.size) // the way into the room on which each spot lies
    try {
      crew.each(cams.size) { k ->
        check()
        val (p, s) = look(k)
        signs[k] = s
        spots[k] = p
        ways[k] = ways(cams[k], p)
      }
      val pairs = pairs()
      val same = arrayOfNulls<SphereSame>(pairs.size)
      crew.each(pairs.size) { k ->
        check()
        val (a, b) = pairs[k]
        same[k] = same(a, b, spots[a]!!, spots[b]!!, signs[a]!!, signs[b]!!, moved(a, b, ways[a]!!), ways[b]!!)
      }
      val good = same.filterNotNull()
      say("spots ${spots.sumOf { it!!.size / 2 }}, ${good.size} of ${pairs.size} pairs, ${good.sumOf { it.a.size }} matches")
      return SphereSpots(spots.map { it!! }, good, crew)
    } finally {
      for (s in signs) s?.release()
    }
  }

  /** Its spots, and how each looks. */
  private fun look(k: Int): Pair<DoubleArray, Mat> = Bag().use { b ->
    val g = b.mat()
    val photo = all.view(k)
    try {
      val grey = b.mat()
      if (photo.channels() == 1) photo.copyTo(grey) else Imgproc.cvtColor(photo, grey, Imgproc.COLOR_RGB2GRAY)
      Imgproc.resize(grey, grey, Size(lens.w / 2.0, lens.h / 2.0), 0.0, 0.0, Imgproc.INTER_AREA)
      grey.convertTo(g, CvType.CV_32F)
    } finally {
      photo.release()
    }
    Imgproc.GaussianBlur(g, g, Size(0.0, 0.0), 0.7)
    // the same contrast everywhere, for the torch lights the middle only
    val mean = b.mat()
    val sd = b.mat()
    wideBlur(g, mean, WIDE)
    Core.subtract(g, mean, g)
    Core.multiply(g, g, sd)
    wideBlur(sd, sd, WIDE)
    Core.sqrt(sd, sd)
    Core.add(sd, Scalar(6.0), sd)
    Core.divide(g, sd, g, 45.0)
    val even = b.mat()
    g.convertTo(even, CvType.CV_8U, 1.0, 128 - 0.4999) // cut off, not rounded
    b.drop(g); b.drop(mean); b.drop(sd)

    val sift = SIFT.create(MANY, 3, 0.012, 12.0, 1.6)
    val found = b.add(MatOfKeyPoint())
    val signs = b.mat()
    sift.detectAndCompute(even, b.mat(), found, signs)
    Reference.reachabilityFence(sift) // else it may be freed as garbage while it still works, and the app crashes
    val n = found.rows()
    if (n == 0) return DoubleArray(0) to b.keep(signs)
    val at = FloatArray(n * found.channels()).also { found.get(0, 0, it) }
    val step = found.channels()
    // the root of the shares: then the distance of two signs says more
    val row = FloatArray(signs.cols())
    for (i in 0 until n) {
      signs.get(i, 0, row)
      val sum = row.sum()
      if (sum > 0) for (j in row.indices) row[j] = sqrt(row[j] / sum)
      signs.put(i, 0, row)
    }
    DoubleArray(n * 2) { at[it / 2 * step + it % 2] * 2.0 + 1 } to b.keep(signs)
  }

  /** Which photos may show the same. */
  private fun pairs(): List<Pair<Int, Int>> {
    val nl = all.level
    val nf = all.floor
    val out = LinkedHashSet<Pair<Int, Int>>()
    for (i in 0 until nf) {
      for (s in 1..2) out.add(nl + i to nl + (i + s) % nf)
      for (j in 0 until nl) if (abs(PanoMath.wrap(cams[nl + i].bear() - cams[j].bear())) < 26) out.add(j to nl + i)
    }
    for (j in 0 until nl) for (s in intArrayOf(1, 3)) out.add(j to (j + s) % nl)
    return out.filter { it.first != it.second }
  }

  /** The ways of the spots [p] into the room, x, y, z each, as the sensors have the camera. */
  private fun ways(c: SphereCam, p: DoubleArray): FloatArray {
    val out = FloatArray(p.size / 2 * 3)
    val u = DoubleArray(3)
    for (i in 0 until p.size / 2) {
      lens.flat(p[2 * i], p[2 * i + 1], u)
      lens.ray(c, u[0], u[1], u)
      for (e in 0..2) out[3 * i + e] = u[e].toFloat()
    }
    return out
  }

  /** On which way from camera [b] the spots of photo [a] about lie: they are taken for things on the floor, or [FAR] m off. */
  private fun moved(a: Int, b: Int, ways: FloatArray): FloatArray {
    val p = cams[a].at
    val q = cams[b].at
    val out = FloatArray(ways.size)
    for (i in ways.indices step 3) {
      val z = ways[i + 2].toDouble()
      val d = if (z < 0) min(FAR, (FLOOR - p[2]) / z) else FAR
      val x = p[0] + d * ways[i] - q[0]
      val y = p[1] + d * ways[i + 1] - q[1]
      val v = p[2] + d * z - q[2]
      val l = sqrt(x * x + y * y + v * v)
      out[i] = (x / l).toFloat(); out[i + 1] = (y / l).toFloat(); out[i + 2] = (v / l).toFloat()
    }
    return out
  }

  /** 1 where a way of [a] (a row) and one of [b] (a column) are less than [BESIDE] degrees apart: only there can it be the same spot. The rest need not be compared. */
  private fun beside(a: FloatArray, b: FloatArray, out: Mat) {
    val n = b.size / 3
    val x = FloatArray(n) { b[3 * it] }
    val y = FloatArray(n) { b[3 * it + 1] }
    val z = FloatArray(n) { b[3 * it + 2] }
    val least = cos(Math.toRadians(BESIDE)).toFloat()
    val row = ByteArray(n)
    out.create(a.size / 3, n, CvType.CV_8UC1)
    for (i in 0 until a.size / 3) {
      val u = a[3 * i]
      val v = a[3 * i + 1]
      val w = a[3 * i + 2]
      for (j in 0 until n) row[j] = if (u * x[j] + v * y[j] + w * z[j] > least) 1 else 0
      out.put(i, 0, row)
    }
  }

  /** [wa]: where the spots of a lie from b, [wb]: the spots of b. */
  private fun same(a: Int, b: Int, pa: DoubleArray, pb: DoubleArray, sa: Mat, sb: Mat, wa: FloatArray, wb: FloatArray): SphereSame? {
    val na = pa.size / 2
    val nb = pb.size / 2
    if (na < LEAST || nb < LEAST) return null
    // for each spot the one most alike, if the next one is clearly less so
    val (to, d) = nearest(sa, sb, 2, wa, wb)
    var ia = (0 until na).filter { to[2 * it] >= 0 && to[2 * it + 1] >= 0 && d[2 * it] < RATIO * RATIO * d[2 * it + 1] }
    if (ia.size < LEAST) return null
    // and the other way round it must be the same one
    val back = Bag().use { g ->
      val some = g.add(Mat(ia.size, sb.cols(), CvType.CV_32F))
      val row = FloatArray(sb.cols())
      ia.forEachIndexed { k, i -> sb.get(to[2 * i], 0, row); some.put(k, 0, row) }
      nearest(some, sa, 1, FloatArray(ia.size * 3) { wb[3 * to[2 * ia[it / 3]] + it % 3] }, wa).first
    }
    ia = ia.filterIndexed { k, i -> back[k] == i }
    if (ia.size < LEAST) return null

    // they must fit one move of the camera
    val fits = ByteArray(ia.size)
    Bag().use { g ->
      fun places(p: DoubleArray, which: (Int) -> Int) = g.add(Mat(ia.size, 1, CvType.CV_64FC2)).also { m ->
        m.put(0, 0, *DoubleArray(ia.size * 2) { p[2 * which(it / 2) + it % 2] })
      }
      val ok = g.mat()
      val e = try {
        val mid = Point(lens.w / 2.0, lens.h / 2.0)
        g.add(Calib3d.findEssentialMat(places(pa) { ia[it] }, places(pb) { to[2 * ia[it]] }, lens.f, mid, Calib3d.USAC_FAST, 0.99, 3.0, 120, ok))
      } catch (_: CvException) { // spots it can't work with
        return null
      }
      if (e.empty() || ok.total() != ia.size.toLong()) return null
      ok.get(0, 0, fits)
    }
    val u = DoubleArray(3)
    val v = DoubleArray(3)
    val near = cos(Math.toRadians(25.0))
    val good = ia.indices.filter { k ->
      val i = ia[k]
      val j = to[2 * i]
      lens.ray(cams[a], pa[2 * i], pa[2 * i + 1], u)
      lens.ray(cams[b], pb[2 * j], pb[2 * j + 1], v)
      fits[k].toInt() != 0 && u[0] * v[0] + u[1] * v[1] + u[2] * v[2] > near
    }
    if (good.size < LEAST) return null
    return SphereSame(a, b, IntArray(good.size) { ia[good[it]] }, IntArray(good.size) { to[2 * ia[good[it]]] })
  }

  /** For each row of [a] the [many] rows of [b] that are most alike, of those whose ways [wa], [wb] fit: which (-1 = none), and how far they are (squared). */
  private fun nearest(a: Mat, b: Mat, many: Int, wa: FloatArray, wb: FloatArray): Pair<IntArray, FloatArray> = Bag().use { g ->
    val may = g.mat()
    beside(wa, wb, may)
    val far = g.mat()
    val which = g.mat()
    Core.batchDistance(a, b, far, CvType.CV_32F, which, Core.NORM_L2SQR, many, may)
    IntArray(a.rows() * many).also { which.get(0, 0, it) } to FloatArray(a.rows() * many).also { far.get(0, 0, it) }
  }

  private companion object {
    /** spots of a photo */
    const val MANY = 1300
    /** px of the half photo over which the contrast is made even */
    const val WIDE = 24.0
    const val RATIO = 0.85f
    /** Degrees by which a spot may lie beside where it should: the sensors are off by a few, and things are nearer or farther than thought. */
    const val BESIDE = 20.0
    /** metres */
    const val FAR = 2.0
    const val FLOOR = -1.5
    const val LEAST = 8
  }
}
