package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfPoint
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** How well a photo of the floor lap agrees with the others in the end, in px of the whole chart ([SphereChart.PPD] a degree). As fits.npy. */
internal class SphereFit(
  /** the median miss of all its matches; 99 = there were none */
  val miss: Double,
  /** how many matches */
  val many: Int,
  /** the median miss against the band only; 0 = there were none */
  val band: Double,
)

/** [warp]: for each photo of the floor lap a mesh of [SphereAlign.LW] x [SphereAlign.LH] nodes, x and y in turn, in px of the whole chart (D.npy). */
internal class SphereAligned(val warp: Array<FloatArray>, val fits: Array<SphereFit>)

/**
 * Step 4 of the view from inside. After the solve things still lie up to 5 degrees off, for the photos were taken from different places. So all
 * photos and the band are laid on the half chart, corners and thin lines of the floor are found again between them, and every photo gets a
 * smooth small extra warp so that all agree. The band stays where it is.
 *
 * The same as align.py of the laptop program, step by step. No Android in here.
 *
 * [q]: the meshes of SphereDepth.run. [small]: SphereDepth.small, asked with the number of the camera (so level + k); the Mat stays with who made it.
 */
internal class SphereAlign(
  private val s: SphereSolved, private val q: Array<FloatArray>, private val small: (Int) -> Mat,
  private val crew: Crew, private val say: (String) -> Unit, private val check: () -> Unit,
) {
  private val many = s.floor

  /** The warp after the first [done] of the [ROUNDS]. */
  class Turns(val done: Int, val warp: Array<FloatArray>)

  /**
   * [band], [seen]: SphereChart.band(level turn, SphereChart.N / 2), RGB and 0 or 1. They stay with the caller, unchanged. Throws what [check] throws.
   * [begun]: what an earlier run, stopped halfway, gave to [turned], which gets every round but the last.
   */
  fun run(band: Mat, seen: Mat, begun: Turns? = null, turned: (Turns) -> Unit = {}): SphereAligned {
    val warp = Array(many) { begun?.warp?.get(it)?.copyOf() ?: FloatArray(LW * LH * 2) }
    var last = emptyList<Told>()
    val lines = arrayOfNulls<Mat>(many)
    val under = under(band, seen)
    try {
      Bag().use { b ->
        val combs = combs(b)
        crew.each(many) { k -> check(); lines[k] = ridges(small(s.level + k), combs) }
      }
      val floor = Array(many) { onFloor(it) }
      for (turn in (begun?.done ?: 0) until ROUNDS.size) {
        last = search(ROUNDS[turn], under, lines, floor, warp)
        check()
        val x = Joint(last, many, ROUNDS[turn].stiff, crew, check).solve(ROUNDS[turn].soft)
        for (k in 0 until many) for (i in warp[k].indices) warp[k][i] += x[k * LW * LH * 2 + i].toFloat()
        if (turn < ROUNDS.size - 1) turned(Turns(turn + 1, Array(many) { warp[it].copyOf() }))
        say("round $turn, " + listOf("band" to 0, "next" to 1, "lines" to 2).joinToString { (name, kind) ->
          val e = last.filter { it.kind == kind }.flatMap { it.miss.asList() }
          "$name ${e.size} miss %.2f %.2f".format(share(e, 0.5), share(e, 0.8))
        })
      }
    } finally {
      under.close()
      for (m in lines) m?.release()
    }
    return SphereAligned(warp, Array(many) { k ->
      val all = last.filter { it.i == k || it.j == k }.flatMap { it.miss.asList() }
      val own = last.filter { it.i == k && it.j < 0 }.flatMap { it.miss.asList() }
      SphereFit(if (all.isEmpty()) 99.0 else share(all, 0.5), all.size, if (own.isEmpty()) 0.0 else share(own, 0.5))
    })
  }

  /** [far]: how many px of the half chart things are looked for round about, between photos and against the band. Then the stiffness of the warp, and from which miss on a match counts less, px. */
  private class Round(val far: Int, val farBand: Int, val stiff: Double, val soft: DoubleArray) {
    val farLines = min(far, 24)
  }

  /** What is found again in a pair: [i] has to move. [kind]: 0 corners against the band ([j] = -1), 1 corners, 2 lines, both against photo [j]. */
  private class Told(val i: Int, val j: Int, val kind: Int, val n: Int) {
    /** upper left node of the warp's mesh, and the shares of its four, for each of the two photos */
    val ni = IntArray(n)
    val nj = IntArray(n)
    val wi = DoubleArray(4 * n)
    val wj = DoubleArray(4 * n)
    /** how far i has to go to meet j, x and y in px of the whole chart; how sure each way: xx, xy, yy; and what is left in the end */
    val d = DoubleArray(2 * n)
    val sure = DoubleArray(3 * n)
    val miss = DoubleArray(n)
  }

  // ---- laying the photos down

  /**
   * One picture on the half chart, only the part [x0], [y0] and so on where it shows something. [grey], [lines]: 8 bit. [on]: not 0 = there is something,
   * [floor]: and it lies on the floor. [low]: where the photo is at the same part of the small chart, half as many px, x and y in turn.
   */
  private class Sheet(
    val x0: Int, val y0: Int, val grey: Mat, val on: Mat, val lines: Mat? = null, val floor: Mat? = null,
    val low: FloatArray = FloatArray(0), val lowW: Int = 0, val lowH: Int = 0,
  ) : Closeable {
    override fun close() { grey.release(); on.release(); lines?.release(); floor?.release() }

    /** Which place of the photo lies at a place of the half chart. Straight on between the px of the small chart, and again between those of the half one, as everything is laid. */
    fun at(x: Double, y: Double, o: DoubleArray) {
      val i = Math.floor(x - 0.5).toInt()
      val j = Math.floor(y - 0.5).toInt()
      val a = x - 0.5 - i
      val b = y - 0.5 - j
      o[0] = 0.5
      o[1] = 0.5
      half(i, j, (1 - a) * (1 - b), o); half(i + 1, j, a * (1 - b), o)
      half(i, j + 1, (1 - a) * b, o); half(i + 1, j + 1, a * b, o)
    }

    private fun half(i: Int, j: Int, share: Double, o: DoubleArray) {
      val x = ((i - x0 + 0.5) / 2 - 0.5).coerceIn(0.0, lowW - 1.0)
      val y = ((j - y0 + 0.5) / 2 - 0.5).coerceIn(0.0, lowH - 1.0)
      val u = min(x.toInt(), lowW - 2)
      val v = min(y.toInt(), lowH - 2)
      val a = x - u
      val b = y - v
      val k = 2 * (v * lowW + u)
      val d = k + 2 * lowW
      for (e in 0..1) o[e] += share * ((low[k + e] * (1 - a) + low[k + 2 + e] * a) * (1 - b) + (low[d + e] * (1 - a) + low[d + 2 + e] * a) * b)
    }
  }

  private fun under(band: Mat, seen: Mat): Sheet = Bag().use { b ->
    val g = b.mat()
    Imgproc.cvtColor(band, g, Imgproc.COLOR_RGB2GRAY)
    g.convertTo(g, CvType.CV_32F)
    val on = b.mat()
    seen.copyTo(on)
    // what is above the horizon no photo of the floor lap shows
    val row = ByteArray(N)
    for (y in 0 until N) {
      on.get(y, 0, row)
      SphereChart.each(N, 0, y, N, y + 1) { x, _, el -> if (el >= 0) row[x] = 0 }
      on.put(y, 0, row)
    }
    Sheet(0, 0, SphereDepth.even(g), b.keep(on))
  }

  /** The 12 long thin filters, each turned a little further, as what they do to the waves of a picture [WIDE] x [HIGH]. */
  private fun combs(b: Bag) = Array(12) { k ->
    val m = 2 * THIN + 1
    val v = thin(k * PI / 12)
    // round the first px, for then nothing moves
    val a = FloatArray(WIDE * HIGH)
    for (i in v.indices) a[(i / m - THIN + HIGH) % HIGH * WIDE + (i % m - THIN + WIDE) % WIDE] = v[i]
    val o = b.add(Mat(HIGH, WIDE, CvType.CV_32F))
    o.put(0, 0, a)
    Core.dft(o, o)
    o
  }

  /** Thin straight lines (the joints between tiles) out of the grain: the strongest answer of 12 long thin filters, with its sign, round 128. */
  private fun ridges(photo: Mat, combs: Array<Mat>): Mat = Bag().use { b ->
    val g = b.mat()
    photo.convertTo(g, CvType.CV_32F)
    val w = photo.cols()
    val h = photo.rows()
    val waves = b.mat()
    Core.copyMakeBorder(g, waves, THIN, HIGH - h - THIN, THIN, WIDE - w - THIN, Core.BORDER_REFLECT)
    Core.dft(waves, waves)
    val one = b.mat()
    val most = b.mat()
    val least = b.mat()
    for (c in combs) {
      Core.mulSpectrums(waves, c, one, 0)
      Core.dft(one, one, Core.DFT_INVERSE or Core.DFT_SCALE or Core.DFT_REAL_OUTPUT, h + THIN)
      if (most.empty()) { one.copyTo(most); one.copyTo(least) } else { Core.max(most, one, most); Core.min(least, one, least) }
    }
    val under = b.mat()
    Core.add(most, least, one)
    Core.compare(one, Scalar(0.0), under, Core.CMP_LT)
    least.copyTo(most, under)
    val out = Mat()
    b.add(most.submat(Rect(THIN, THIN, w, h))).convertTo(out, CvType.CV_8U, 5.0, 127.5) // it cuts the rest off, convertTo rounds
    out
  }

  /** A thin line at an angle, minus a wider one. */
  private fun thin(angle: Double): FloatArray {
    val m = 2 * THIN + 1
    val c = DoubleArray(m * m)
    val d = DoubleArray(m * m)
    for (i in c.indices) {
      val x = i % m - THIN
      val y = i / m - THIN
      val u = x * cos(angle) + y * sin(angle)
      val v = -x * sin(angle) + y * cos(angle)
      val along = exp(-0.5 * (u / 5.5) * (u / 5.5))
      c[i] = exp(-0.5 * v * v) * along
      d[i] = exp(-0.5 * (v / 3) * (v / 3)) * along
    }
    val sc = c.sum()
    val sd = d.sum()
    return FloatArray(m * m) { (c[it] / sc - d[it] / sd).toFloat() }
  }

  /** Which nodes of the depth's mesh lie on the floor (1). */
  private fun onFloor(k: Int): FloatArray {
    val c = s.cams[s.level + k]
    val o = DoubleArray(3)
    return FloatArray(GW * GH) { i ->
      s.lens.flat((i % GW * G).toDouble(), (i / GW * G).toDouble(), o)
      s.lens.ray(c, o[0], o[1], o, unit = false)
      val f = o[2] / (s.ground - c.at[2])
      if (f > 0.12 && abs(q[k][i] - f) < 0.05 * f) 1f else 0f
    }
  }

  /** Photo [k] as it lies with its warp so far; [pad] px more round about, for what is looked for there. */
  private fun sheet(k: Int, warp: FloatArray, lines: Mat, floor: FloatArray, pad: Int): Sheet? = Bag().use { b ->
    val map = coords(s, k, q[k], warp)
    b.add(map.at)
    b.add(map.on)
    val some = b.mat()
    Core.findNonZero(map.on, some)
    if (some.empty()) return null
    val r = Imgproc.boundingRect(some)
    // in px of the small chart, two of the half one each
    val less = pad / 2 + 2
    val x0 = max(r.x - less, 0)
    val y0 = max(r.y - less, 0)
    val w = min(r.x + r.width + less, SphereChart.SMALL) - x0
    val h = min(r.y + r.height + less, SphereChart.SMALL) - y0
    val box = Rect(x0, y0, w, h)
    val part = b.add(b.add(map.at.submat(box)).clone())
    val size = Size(2.0 * w, 2.0 * h)
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    way.put(0, 0, 0.5, 0.0, -0.25, 0.0, 0.5, -0.25)
    val how = Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP
    val at = b.mat()
    Imgproc.warpAffine(part, at, way, size, how, Core.BORDER_REPLICATE)
    val f = b.mat()
    b.add(map.on.submat(box)).convertTo(f, CvType.CV_32F)
    val soft = b.mat()
    Imgproc.warpAffine(f, soft, way, size, how)
    val on = b.mat()
    Core.compare(soft, Scalar(0.99), on, Core.CMP_GT)

    val none = b.mat()
    val to = b.mat()
    // the pictures are half as big as the photo
    at.convertTo(to, -1, 0.5, 0.0)
    Core.add(to, Scalar.all(-0.25), to)
    val grey = b.mat()
    Imgproc.remap(small(s.level + k), grey, to, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    val thin = b.mat()
    Imgproc.remap(lines, thin, to, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    at.convertTo(to, -1, 1.0 / G)
    val nodes = b.add(Mat(GH, GW, CvType.CV_32F))
    nodes.put(0, 0, floor)
    Imgproc.remap(nodes, soft, to, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    val low = b.mat()
    Core.compare(soft, Scalar(0.6), low, Core.CMP_GT)
    Core.min(low, on, low)
    val where = FloatArray(2 * w * h).also { part.get(0, 0, it) }
    Sheet(2 * x0, 2 * y0, b.keep(grey), b.keep(on), b.keep(thin), b.keep(low), where, w, h)
  }

  // ---- finding things again

  private fun search(r: Round, under: Sheet, lines: Array<Mat?>, floor: Array<FloatArray>, warp: Array<FloatArray>): List<Told> {
    val lays = arrayOfNulls<Sheet>(many)
    try {
      val pad = max(r.far, r.farBand)
      crew.each(many) { k -> check(); lays[k] = sheet(k, warp[k], lines[k]!!, floor[k], pad) }
      class Job(val i: Int, val j: Int, val kind: Int)
      val jobs = (0 until many).flatMap { i ->
        listOf(Job(i, -1, 0), Job(i, (i + 1) % many, 1), Job(i, (i + 2) % many, 1)) + (1..3).map { Job(i, (i + it) % many, 2) }
      }.filter { it.i != it.j }
      val out = arrayOfNulls<Told>(jobs.size)
      crew.each(jobs.size) { e ->
        check()
        val t = jobs[e]
        val a = if (t.j < 0) under else lays[t.j]
        val b = lays[t.i]
        if (a != null && b != null) {
          val f = when (t.kind) { 0 -> corners(a, b, r.farBand, 200); 1 -> corners(a, b, r.far, 110); else -> joints(a, b, r.farLines) }
          if (f.n > 0) out[e] = told(t.i, t.j, t.kind, f, a, b)
        }
      }
      return out.filterNotNull()
    } finally {
      for (l in lays) l?.close()
    }
  }

  /** Places in one picture (px of the half chart), how far they moved in the other one, and how sure that is each way (xx, xy, yy). */
  private class Found(size: Int) {
    var n = 0
    val p = DoubleArray(2 * size)
    val d = DoubleArray(2 * size)
    val sure = DoubleArray(3 * size)
  }

  private fun told(i: Int, j: Int, kind: Int, f: Found, a: Sheet, b: Sheet): Told {
    val t = Told(i, j, kind, f.n)
    val o = DoubleArray(2)
    for (m in 0 until f.n) {
      b.at(f.p[2 * m] + f.d[2 * m], f.p[2 * m + 1] + f.d[2 * m + 1], o)
      t.ni[m] = node(o, t.wi, 4 * m)
      if (j >= 0) {
        a.at(f.p[2 * m], f.p[2 * m + 1], o)
        t.nj[m] = node(o, t.wj, 4 * m)
      }
      t.d[2 * m] = -2 * f.d[2 * m]
      t.d[2 * m + 1] = -2 * f.d[2 * m + 1]
    }
    f.sure.copyInto(t.sure, 0, 0, 3 * f.n)
    return t
  }

  /** The node of the warp to the upper left of a place in the photo, and the shares of the four round it. */
  private fun node(o: DoubleArray, w: DoubleArray, at: Int): Int {
    val x = (o[0] / L).coerceIn(0.0, LW - 1.001)
    val y = (o[1] / L).coerceIn(0.0, LH - 1.001)
    val a = x - x.toInt()
    val b = y - y.toInt()
    w[at] = (1 - a) * (1 - b); w[at + 1] = a * (1 - b); w[at + 2] = (1 - a) * b; w[at + 3] = a * b
    return y.toInt() * LW + x.toInt()
  }

  /** The part of the half chart that two sheets have in common: null = none. */
  private fun common(a: Sheet, b: Sheet): Rect? {
    val x0 = max(a.x0, b.x0)
    val y0 = max(a.y0, b.y0)
    val x1 = min(a.x0 + a.grey.cols(), b.x0 + b.grey.cols())
    val y1 = min(a.y0 + a.grey.rows(), b.y0 + b.grey.rows())
    return if (x1 > x0 && y1 > y0) Rect(x0, y0, x1 - x0, y1 - y0) else null
  }

  private fun cut(b: Bag, m: Mat, s: Sheet, r: Rect): Mat = b.add(m.submat(Rect(r.x - s.x0, r.y - s.y0, r.width, r.height)))

  /** Where both show something all round within [half] px; null = hardly anywhere. */
  private fun both(b: Bag, one: Mat, two: Mat, half: Int): Mat? {
    val m = b.mat()
    Core.min(one, two, m)
    val k = b.add(Mat.ones(2 * half + 1, 2 * half + 1, CvType.CV_8U))
    Imgproc.erode(m, m, k, Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(0.0))
    return if (Core.countNonZero(m) < 200) null else m
  }

  /** Looks for the surroundings of places of one picture in the other one. */
  private inner class Seek(private val a: Mat, private val sa: Sheet, private val b: Mat, private val sb: Sheet, private val half: Int, private val reach: Int) {
    private val edge = 2 * half + 1
    private val own = ByteArray(edge * edge)
    val wide = 2 * reach + 1
    /** how alike they are for each step */
    val like = FloatArray(wide * wide)
    /** the best one */
    var x = 0
    var y = 0
    var best = 0f
    private val out = Mat()

    fun close() = out.release()

    /** False = there is too little drawing (its spread is under [least]) or the end of the chart is too near. */
    fun look(px: Int, py: Int, least: Double): Boolean {
      val r = half + reach
      if (px < r || py < r || px + r >= N || py + r >= N) return false
      val t = a.submat(Rect(px - half - sa.x0, py - half - sa.y0, edge, edge))
      try {
        t.get(0, 0, own)
        var sum = 0
        var sq = 0
        for (v in own) { val u = v.toInt() and 255; sum += u; sq += u * u }
        val mean = sum.toDouble() / own.size
        if (sq.toDouble() / own.size - mean * mean < least * least) return false
        val s = b.submat(Rect(px - r - sb.x0, py - r - sb.y0, 2 * r + 1, 2 * r + 1))
        try { Imgproc.matchTemplate(s, t, out, Imgproc.TM_CCOEFF_NORMED) } finally { s.release() }
      } finally {
        t.release()
      }
      out.get(0, 0, like)
      var k = 0
      for (i in like.indices) if (like[i] > like[k]) k = i
      x = k % wide
      y = k / wide
      best = like[k]
      return true
    }
  }

  private fun corners(a: Sheet, b: Sheet, reach: Int, count: Int): Found = Bag().use { g ->
    val none = Found(0)
    val r = common(a, b) ?: return none
    val both = both(g, cut(g, a.on, a, r), cut(g, b.on, b, r), 15) ?: return none
    val spots = g.add(MatOfPoint())
    // no further round it than its filters look
    val near = Imgproc.boundingRect(both).let { e ->
      val x = max(e.x - 8, 0)
      val y = max(e.y - 8, 0)
      Rect(x, y, min(e.x + e.width + 8, r.width) - x, min(e.y + e.height + 8, r.height) - y)
    }
    r.x += near.x; r.y += near.y; r.width = near.width; r.height = near.height
    Imgproc.goodFeaturesToTrack(cut(g, a.grey, a, r), spots, count, 0.01, 9.0, g.add(both.submat(near)), 7)
    val n = spots.rows()
    if (n == 0) return none
    val p = IntArray(2 * n).also { spots.get(0, 0, it) }
    val f = Found(n)
    val o = DoubleArray(5)
    val s = Seek(a.grey, a, b.grey, b, 15, reach)
    try {
      for (k in 0 until n) {
        if (k % 32 == 0) check()
        val x = p[2 * k] + r.x
        val y = p[2 * k + 1] + r.y
        if (!s.look(x, y, 9.0) || s.best < 0.62 || s.x == 0 || s.y == 0 || s.x == 2 * reach || s.y == 2 * reach) continue
        // how the peak falls: steep across a line, flat along it
        val i = s.y * s.wide + s.x
        val c = s.like
        val w = s.wide
        val v = c[i].toDouble()
        val xx = 2 * v - c[i - 1] - c[i + 1]
        val yy = 2 * v - c[i - w] - c[i + w]
        val xy = -(c[i - w - 1].toDouble() + c[i + w + 1] - c[i - w + 1] - c[i + w - 1]) / 4
        sure(xx, xy, yy, 0.02, 0.12, o)
        if (o[4] < 0.006) continue
        if (o[3] > 0.004 && second(s) > 0.93 * v) continue // the same pattern twice
        f.sure[3 * f.n] = o[0]; f.sure[3 * f.n + 1] = o[1]; f.sure[3 * f.n + 2] = o[2]
        solve(xx + 2e-3, xy, yy + 2e-3, (c[i + 1].toDouble() - c[i - 1]) / 2, (c[i + w].toDouble() - c[i - w]) / 2, 0.7, o)
        f.p[2 * f.n] = x + 0.5
        f.p[2 * f.n + 1] = y + 0.5
        f.d[2 * f.n] = s.x - reach + o[0]
        f.d[2 * f.n + 1] = s.y - reach + o[1]
        f.n++
      }
    } finally {
      s.close()
    }
    f
  }

  /** The best one that isn't right beside the best. */
  private fun second(s: Seek): Float {
    var most = -1f
    for (y in 0 until s.wide) for (x in 0 until s.wide) {
      val v = s.like[y * s.wide + x]
      if (v > most) {
        val dx = abs(x - s.x)
        val dy = abs(y - s.y)
        if (dy > 7 || dx > BESIDE[dy]) most = v
      }
    }
    return most
  }

  /** Points on thin lines of the floor, the strongest one of each small square. */
  private fun joints(a: Sheet, b: Sheet, reach: Int): Found = Bag().use { g ->
    val none = Found(0)
    val r = common(a, b) ?: return none
    val la = a.lines!!
    val both = both(g, cut(g, a.floor!!, a, r), cut(g, b.floor!!, b, r), 20) ?: return none
    val cells = N / CELL
    val best = IntArray(cells * cells)
    val where = IntArray(cells * cells)
    val on = ByteArray(r.width)
    val row = ByteArray(r.width)
    val from = cut(g, la, a, r)
    for (y in 0 until min(r.height, cells * CELL - r.y)) {
      both.get(y, 0, on)
      from.get(y, 0, row)
      val at = (y + r.y) / CELL * cells
      for (x in 0 until min(r.width, cells * CELL - r.x)) if (on[x].toInt() != 0) {
        val v = abs((row[x].toInt() and 255) - 128)
        val c = at + (x + r.x) / CELL
        if (v > best[c]) { best[c] = v; where[c] = (y + r.y) * N + x + r.x }
      }
    }
    val f = Found(best.count { it > 22 })
    if (f.p.isEmpty()) return none
    val o = DoubleArray(5)
    val s = Seek(la, a, b.lines!!, b, 20, reach)
    try {
      for (c in best.indices) {
        if (best[c] <= 22) continue
        if (c % 32 == 0) check()
        val x = where[c] % N
        val y = where[c] / N
        if (!s.look(x, y, 4.0) || s.best < 0.5 || min(s.x, s.y) < 3 || max(s.x, s.y) > 2 * reach - 3) continue
        // the shape of the peak out to 3 px: across a line it falls, along it it doesn't
        var xx = 0.0
        var xy = 0.0
        var yy = 0.0
        var gx = 0.0
        var gy = 0.0
        for (k in 0 until 49) {
          val v = s.like[(s.y - 3 + k / 7) * s.wide + s.x - 3 + k % 7]
          xx += PEAK[0][k] * v; xy += PEAK[1][k] * v; yy += PEAK[2][k] * v; gx += PEAK[3][k] * v; gy += PEAK[4][k] * v
        }
        sure(xx, xy, yy, 0.05, 0.35, o)
        if (o[4] < 0.02) continue
        f.sure[3 * f.n] = o[0]; f.sure[3 * f.n + 1] = o[1]; f.sure[3 * f.n + 2] = o[2]
        solve(xx + 4e-3, xy, yy + 4e-3, gx, gy, 1.0, o)
        f.p[2 * f.n] = x + 0.5
        f.p[2 * f.n + 1] = y + 0.5
        f.d[2 * f.n] = s.x - reach + o[0]
        f.d[2 * f.n + 1] = s.y - reach + o[1]
        f.n++
      }
    } finally {
      s.close()
    }
    f
  }

  /**
   * All warps together: least squares over what was found, with each warp smooth. What does not fit counts less from one solve to the next.
   * 12,096 unknowns with 18 photos, all coupled round the lap. Conjugate gradients; each photo solved by itself (Cholesky) is the guess for the next
   * step, and what whole photos do together, solved for all of them at once: a third of the steps it takes without that.
   */
  private class Joint(private val told: List<Told>, private val many: Int, stiff: Double, private val crew: Crew, private val check: () -> Unit) {
    private val size = 2 * NODES * many
    private val x = DoubleArray(size)
    private val smooth = Smooth(stiff)
    /** xx, xy, yy of each match times what it counts */
    private val force = told.map { DoubleArray(3 * it.n) }
    /** each photo by itself: lower half of its matrix, row by row, the diagonal last; then its Cholesky factor */
    private val own = Array(many) { DoubleArray(2 * NODES * ROW) }
    /** What whole photos do together: [EVEN] even shapes for each, for each node of the warp. */
    private val shape = DoubleArray(EVEN * NODES).also { a ->
      for (n in 0 until NODES) {
        val u = 2.0 * (n % LW) / (LW - 1) - 1
        val v = 2.0 * (n / LW) / (LH - 1) - 1
        doubleArrayOf(1.0, u, v, u * v, u * u, v * v).copyInto(a, EVEN * n)
      }
    }
    /** the same at each match, for its two photos */
    private val si = told.map { t -> shapes(t.ni, t.wi, t.n) }
    private val sj = told.map { t -> if (t.j < 0) null else shapes(t.nj, t.wj, t.n) }
    /** how stiff these shapes are, the same for all photos */
    private val firm = DoubleArray(EVEN * EVEN).also { a ->
      for (n in 0 until NODES) for (u in 0 until EVEN) {
        var s = HOLD * shape[EVEN * n + u]
        for (c in smooth.first[n] until smooth.first[n + 1]) s += smooth.by[c] * shape[EVEN * smooth.col[c] + u]
        for (v in 0 until EVEN) a[EVEN * u + v] += s * shape[EVEN * n + v]
      }
    }
    private val few = 2 * EVEN * many
    /** the shapes' matrix, then its Cholesky factor as in [own]; what pulls at them; how far they go */
    private val whole = DoubleArray(few * few)
    private val pulls = DoubleArray(few)
    private val go = DoubleArray(few)
    /** which of [told] each photo is in */
    private val mine = Array(many) { k -> told.indices.filter { told[it].i == k || told[it].j == k }.toIntArray() }

    /** Three at a time: handing out takes its time too, and this is done hundreds of times. */
    private fun photos(job: (Int) -> Unit) = crew.each((many + 2) / 3) { g -> for (k in 3 * g until min(3 * g + 3, many)) job(k) }

    private fun shapes(node: IntArray, w: DoubleArray, n: Int) = DoubleArray(EVEN * n) { i ->
      val m = i / EVEN
      val e = i % EVEN
      val a = EVEN * node[m] + e
      w[4 * m] * shape[a] + w[4 * m + 1] * shape[a + EVEN] + w[4 * m + 2] * shape[a + EVEN * LW] + w[4 * m + 3] * shape[a + EVEN * (LW + 1)]
    }

    /** The matrix of the even shapes, solved as far as it can be before anything is asked. */
    private fun together() {
      val a = whole
      a.fill(0.0)
      for (k in 0 until many) for (u in 0 until EVEN) for (v in 0 until EVEN) for (e in 0..1) a[(2 * (EVEN * k + u) + e) * few + 2 * (EVEN * k + v) + e] = firm[EVEN * u + v]
      fun pair(i: Int, j: Int, x: DoubleArray, y: DoubleArray, m: Int, f: DoubleArray, sign: Double) {
        for (u in 0 until EVEN) for (v in 0 until EVEN) {
          val c = sign * x[EVEN * m + u] * y[EVEN * m + v]
          val p = 2 * (EVEN * i + u) * few + 2 * (EVEN * j + v)
          a[p] += c * f[3 * m]; a[p + 1] += c * f[3 * m + 1]; a[p + few] += c * f[3 * m + 1]; a[p + few + 1] += c * f[3 * m + 2]
        }
      }
      for (e in told.indices) {
        val t = told[e]
        val x = si[e]
        val y = sj[e]
        for (m in 0 until t.n) {
          pair(t.i, t.i, x, x, m, force[e], 1.0)
          if (y != null) { pair(t.j, t.j, y, y, m, force[e], 1.0); if (t.i > t.j) pair(t.i, t.j, x, y, m, force[e], -1.0) else pair(t.j, t.i, y, x, m, force[e], -1.0) }
        }
      }
      for (i in 0 until few) for (j in 0..i) {
        var v = a[i * few + j]
        for (u in 0 until j) v -= a[i * few + u] * a[j * few + u]
        a[i * few + j] = if (i == j) 1 / sqrt(max(v, 1e-12)) else v * a[j * few + j]
      }
    }

    /** What [r] of photo [k] does to its even shapes. */
    private fun gather(k: Int, r: DoubleArray) {
      val o = 2 * EVEN * k
      for (u in 0 until 2 * EVEN) pulls[o + u] = 0.0
      for (n in 0 until NODES) {
        val a = r[2 * (k * NODES + n)]
        val b = r[2 * (k * NODES + n) + 1]
        for (u in 0 until EVEN) { pulls[o + 2 * u] += shape[EVEN * n + u] * a; pulls[o + 2 * u + 1] += shape[EVEN * n + u] * b }
      }
    }

    /** The even shapes' part of the guess goes on top of [z]. Gives what it adds to r * z. */
    private fun even(z: DoubleArray): Double {
      val a = whole
      for (i in 0 until few) { var v = pulls[i]; for (j in 0 until i) v -= a[i * few + j] * go[j]; go[i] = v * a[i * few + i] }
      for (i in few - 1 downTo 0) { val v = go[i] * a[i * few + i]; go[i] = v; for (j in 0 until i) go[j] -= a[i * few + j] * v }
      for (k in 0 until many) for (n in 0 until NODES) for (u in 0 until EVEN) {
        val c = shape[EVEN * n + u]
        z[2 * (k * NODES + n)] += c * go[2 * (EVEN * k + u)]
        z[2 * (k * NODES + n) + 1] += c * go[2 * (EVEN * k + u) + 1]
      }
      return dot(pulls, go, 0, few)
    }

    fun solve(soft: DoubleArray): DoubleArray {
      for (s in soft) {
        check()
        weigh(s)
        together()
        photos { factor(it) }
        steps()
      }
      if (!x.all { it.isFinite() }) error("no warp found")
      left { t, m, e -> told[t].miss[m] = e }
      return x
    }

    private fun value(v: DoubleArray, photo: Int, node: Int, w: DoubleArray, m: Int, e: Int): Double {
      val o = 2 * (photo * NODES + node) + e
      return w[4 * m] * v[o] + w[4 * m + 1] * v[o + 2] + w[4 * m + 2] * v[o + 2 * LW] + w[4 * m + 3] * v[o + 2 * LW + 2]
    }

    private fun spread(v: DoubleArray, photo: Int, node: Int, w: DoubleArray, m: Int, e: Int, by: Double) {
      val o = 2 * (photo * NODES + node) + e
      v[o] += w[4 * m] * by; v[o + 2] += w[4 * m + 1] * by; v[o + 2 * LW] += w[4 * m + 2] * by; v[o + 2 * LW + 2] += w[4 * m + 3] * by
    }

    /** How far each match is still off, px of the whole chart, each way counted as sure as it is. */
    private inline fun left(to: (t: Int, m: Int, e: Double) -> Unit) {
      for (i in told.indices) {
        val t = told[i]
        for (m in 0 until t.n) {
          var a = value(x, t.i, t.ni[m], t.wi, m, 0) - t.d[2 * m]
          var b = value(x, t.i, t.ni[m], t.wi, m, 1) - t.d[2 * m + 1]
          if (t.j >= 0) { a -= value(x, t.j, t.nj[m], t.wj, m, 0); b -= value(x, t.j, t.nj[m], t.wj, m, 1) }
          to(i, m, sqrt(max(a * a * t.sure[3 * m] + 2 * a * b * t.sure[3 * m + 1] + b * b * t.sure[3 * m + 2], 0.0)))
        }
      }
    }

    private fun weigh(s: Double) = left { i, m, e ->
      val t = told[i]
      val g = 1 / (1 + e * e / (s * s))
      val w = (if (t.j < 0) 3.0 else 1.0) * if (s > 9) g else g * g
      for (k in 0..2) force[i][3 * m + k] = w * t.sure[3 * m + k]
    }

    /** The matrix times [v], the part of photo [k]: smooth, a little held at nothing, and the matches. Gives v * o. */
    private fun times(k: Int, v: DoubleArray, o: DoubleArray): Double {
      val from = 2 * k * NODES
      val to = from + 2 * NODES
      val first = smooth.first
      val col = smooth.col
      val by = smooth.by
      for (n in 0 until NODES) {
        val at = from + 2 * n
        var a = HOLD * v[at]
        var b = HOLD * v[at + 1]
        for (c in first[n] until first[n + 1]) {
          val i = from + 2 * col[c]
          a += by[c] * v[i]
          b += by[c] * v[i + 1]
        }
        o[at] = a
        o[at + 1] = b
      }
      for (e in mine[k]) {
        val t = told[e]
        val f = force[e]
        for (m in 0 until t.n) {
          var a = value(v, t.i, t.ni[m], t.wi, m, 0)
          var b = value(v, t.i, t.ni[m], t.wi, m, 1)
          if (t.j >= 0) { a -= value(v, t.j, t.nj[m], t.wj, m, 0); b -= value(v, t.j, t.nj[m], t.wj, m, 1) }
          pull(o, k, t, m, f[3 * m] * a + f[3 * m + 1] * b, f[3 * m + 1] * a + f[3 * m + 2] * b)
        }
      }
      return dot(v, o, from, to)
    }

    /** What a match does to photo [k], one of its two. */
    private fun pull(o: DoubleArray, k: Int, t: Told, m: Int, a: Double, b: Double) {
      if (t.i == k) { spread(o, k, t.ni[m], t.wi, m, 0, a); spread(o, k, t.ni[m], t.wi, m, 1, b) }
      if (t.j == k) { spread(o, k, t.nj[m], t.wj, m, 0, -a); spread(o, k, t.nj[m], t.wj, m, 1, -b) }
    }

    /** From the last answer on. The photos are added up in their order, so the answer does not depend on the number of threads. */
    private fun steps() {
      val r = DoubleArray(size)
      val z = DoubleArray(size)
      val ap = DoubleArray(size)
      val part = DoubleArray(many)
      photos { k ->
        for (e in mine[k]) {
          val t = told[e]
          val f = force[e]
          for (m in 0 until t.n) {
            val a = t.d[2 * m]
            val b = t.d[2 * m + 1]
            pull(r, k, t, m, f[3 * m] * a + f[3 * m + 1] * b, f[3 * m + 1] * a + f[3 * m + 2] * b)
          }
        }
        part[k] = alone(k, r, z)
        gather(k, r)
      }
      // everything is measured against the size of the task itself, not against the good start
      val enough = (part.sum() + even(z)) * CLOSE * CLOSE
      photos { k ->
        times(k, x, ap)
        for (i in 2 * k * NODES until 2 * (k + 1) * NODES) r[i] -= ap[i]
        part[k] = alone(k, r, z)
        gather(k, r)
      }
      var now = part.sum() + even(z)
      val p = z.copyOf()
      var n = 0
      while (now > enough && n < MOST) {
        photos { k -> part[k] = times(k, p, ap) }
        val a = now / part.sum()
        photos { k ->
          for (i in 2 * k * NODES until 2 * (k + 1) * NODES) { x[i] += a * p[i]; r[i] -= a * ap[i] }
          part[k] = alone(k, r, z)
          gather(k, r)
        }
        val next = part.sum() + even(z)
        val b = next / now
        for (i in p.indices) p[i] = z[i] + b * p[i]
        now = next
        n++
        if (n % 16 == 0) check()
      }
    }

    private fun dot(a: DoubleArray, b: DoubleArray, from: Int, to: Int): Double { var s = 0.0; for (i in from until to) s += a[i] * b[i]; return s }

    private fun factor(k: Int) {
      val a = own[k]
      a.fill(0.0)
      fun add(i: Int, j: Int, v: Double) { if (j <= i) a[i * ROW + WIDE + j - i] += v }
      for (n in 0 until NODES) for (c in smooth.first[n] until smooth.first[n + 1]) for (e in 0..1) add(2 * n + e, 2 * smooth.col[c] + e, smooth.by[c])
      for (i in 0 until 2 * NODES) add(i, i, HOLD)
      for (e in mine[k]) {
        val t = told[e]
        val f = force[e]
        val node = if (t.i == k) t.ni else t.nj
        val w = if (t.i == k) t.wi else t.wj
        for (m in 0 until t.n) for (u in 0..3) for (v in 0..3) {
          val p = 2 * (node[m] + (u and 1) + (u shr 1) * LW)
          val o = 2 * (node[m] + (v and 1) + (v shr 1) * LW)
          val c = w[4 * m + u] * w[4 * m + v]
          add(p, o, c * f[3 * m]); add(p, o + 1, c * f[3 * m + 1]); add(p + 1, o, c * f[3 * m + 1]); add(p + 1, o + 1, c * f[3 * m + 2])
        }
      }
      for (i in 0 until 2 * NODES) {
        val ri = i * ROW + WIDE - i
        for (j in max(0, i - WIDE)..i) {
          val rj = j * ROW + WIDE - j
          var v = a[ri + j]
          for (u in max(0, i - WIDE) until j) v -= a[ri + u] * a[rj + u]
          a[ri + j] = if (i == j) 1 / sqrt(max(v, 1e-12)) else v * a[rj + j] // the diagonal is kept as 1 / it
        }
      }
    }

    /** Photo [k] solved by itself for [b]: into [z]. Gives b * z. Four at once is twice as fast, and this is where the time goes. */
    private fun alone(k: Int, b: DoubleArray, z: DoubleArray): Double {
      val a = own[k]
      val o = 2 * NODES * k
      for (i in 0 until 2 * NODES) {
        val r = i * ROW + WIDE - i
        var j = max(0, i - WIDE)
        var s0 = 0.0
        var s1 = 0.0
        var s2 = 0.0
        var s3 = 0.0
        while (j + 3 < i) {
          s0 += a[r + j] * z[o + j]
          s1 += a[r + j + 1] * z[o + j + 1]
          s2 += a[r + j + 2] * z[o + j + 2]
          s3 += a[r + j + 3] * z[o + j + 3]
          j += 4
        }
        while (j < i) { s0 += a[r + j] * z[o + j]; j++ }
        z[o + i] = (b[o + i] - (s0 + s1 + s2 + s3)) * a[r + i]
      }
      for (i in 2 * NODES - 1 downTo 0) {
        val r = i * ROW + WIDE - i
        val v = z[o + i] * a[r + i]
        z[o + i] = v
        for (j in max(0, i - WIDE) until i) z[o + j] -= a[r + j] * v
      }
      return dot(b, z, o, o + 2 * NODES)
    }

    /** The smooth warp's own matrix for one photo and one of x and y: row n is at [first] n until [first] n + 1. All photos have the same. */
    private class Smooth(stiff: Double) {
      val first = IntArray(NODES + 1)
      val col: IntArray
      val by: DoubleArray

      init {
        val rows = Array(NODES) { java.util.TreeMap<Int, Double>() }
        // these nodes, times these, should make nothing
        fun rule(i: Int, d: IntArray, vararg c: Double) {
          for (u in d.indices) for (v in d.indices) rows[i + d[u]].merge(i + d[v], c[u] * c[v] * stiff * stiff) { a, b -> a + b }
        }
        for (y in 0 until LH) for (x in 0 until LW) {
          val i = y * LW + x
          if (x < LW - 1) rule(i, intArrayOf(0, 1), 0.35, -0.35)
          if (y < LH - 1) rule(i, intArrayOf(0, LW), 0.35, -0.35)
          if (x < LW - 2) rule(i, intArrayOf(0, 1, 2), 1.0, -2.0, 1.0)
          if (y < LH - 2) rule(i, intArrayOf(0, LW, 2 * LW), 1.0, -2.0, 1.0)
          if (x < LW - 1 && y < LH - 1) rule(i, intArrayOf(0, 1, LW, LW + 1), 1.4, -1.4, -1.4, 1.4)
        }
        for (i in rows.indices) first[i + 1] = first[i] + rows[i].size
        col = rows.flatMap { it.keys }.toIntArray()
        by = rows.flatMap { it.values }.toDoubleArray()
      }
    }

    private companion object {
      const val NODES = LW * LH
      /** how far from the diagonal a photo's matrix has something: two rows of nodes, x and y in turn */
      const val WIDE = 4 * LW
      const val ROW = WIDE + 1
      const val HOLD = 1e-3
      /** even shapes of a photo: a step, a slope each way, and how these change */
      const val EVEN = 6
      /** when to stop: a hundred times less changes the first round by 0.1 px of the whole chart at most, and takes twice the steps */
      const val CLOSE = 1e-4
      const val MOST = 600
    }
  }

  companion object {
    /** px of the photo between two nodes of the warp */
    const val L = 64
    const val LW = SphereDepth.W / L + 1
    const val LH = SphereDepth.H / L + 1
    /** the half chart */
    private const val N = SphereChart.N / 2
    private const val G = SphereDepth.G
    private const val GW = SphereDepth.GW
    private const val GH = SphereDepth.GH
    /** half the size of the filters for thin lines */
    private const val THIN = 11
    /** a half photo and what the filters need round it, as big as is quick to transform */
    private const val WIDE = 512
    private const val HIGH = 675
    /** every how many px of the photo its place on the chart is worked out: a part of both meshes' steps. And px of the small chart round it that the filters need */
    private const val EACH = 8
    private const val ROUND = 12
    /** one point on a line for each square of this size */
    private const val CELL = 14
    val TURNS get() = ROUNDS.size
    // near things start up to 5 degrees off the band, so it is looked for further out there
    private val ROUNDS = arrayOf(
      Round(34, 52, 1.2, doubleArrayOf(60.0, 30.0, 15.0, 8.0, 4.0)),
      Round(14, 28, 0.6, doubleArrayOf(24.0, 12.0, 6.0, 3.0)),
      Round(8, 10, 0.4, doubleArrayOf(8.0, 4.0, 3.0)),
    )
    /** what counts as right beside a peak: a disc of 7 px as OpenCV draws it, half its width for each row from the middle on */
    private val BESIDE: IntArray by lazy {
      val m = Mat.zeros(15, 15, CvType.CV_8U)
      Imgproc.circle(m, Point(7.0, 7.0), 7, Scalar(1.0), -1)
      val b = ByteArray(225).also { m.get(0, 0, it) }
      m.release()
      IntArray(8) { y -> (0..7).last { b[(7 + y) * 15 + 7 + it].toInt() != 0 } }
    }
    /** For the 7 x 7 values round a peak: what each counts towards its bend (xx, xy, yy) and slope (x, y), least squares, the middle more. */
    private val PEAK: Array<DoubleArray> by lazy {
      val rows = Array(49) { k ->
        val x = k % 7 - 3.0
        val y = k / 7 - 3.0
        doubleArrayOf(-0.5 * x * x, -x * y, -0.5 * y * y, x, y, 1.0)
      }
      val w = DoubleArray(49) { exp(-(rows[it][3] * rows[it][3] + rows[it][4] * rows[it][4]) / 6) }
      // normal equations, with the 49 values as right sides
      val a = Array(6) { i -> DoubleArray(6 + 49) { j -> if (j < 6) (0 until 49).sumOf { w[it] * rows[it][i] * rows[it][j] } else w[j - 6] * rows[j - 6][i] } }
      for (i in 0 until 6) {
        val by = 1 / a[i][i]
        for (j in a[i].indices) a[i][j] *= by
        for (r in 0 until 6) if (r != i) { val m = a[r][i]; for (j in a[r].indices) a[r][j] -= m * a[i][j] }
      }
      Array(5) { i -> a[i].copyOfRange(6, 55) }
    }

    /**
     * From how a peak bends to how sure a match is each way: [full] = quite sure, less than [none] of that = not at all. [o]: xx, xy, yy, then the smaller
     * and the bigger bend.
     */
    private fun sure(xx: Double, xy: Double, yy: Double, full: Double, none: Double, o: DoubleArray) {
      val mid = (xx + yy) / 2
      val r = sqrt((xx - yy) * (xx - yy) / 4 + xy * xy)
      val a = ((mid - r) / full).coerceIn(0.0, 1.0).let { if (it < none) 0.0 else it }
      val b = ((mid + r) / full).coerceIn(0.0, 1.0).let { if (it < none) 0.0 else it }
      val k = if (r > 1e-12) (b - a) / (2 * r) else 0.0
      o[0] = (a + b) / 2 + k * (xx - mid)
      o[1] = k * xy
      o[2] = (a + b) / 2 + k * (yy - mid)
      o[3] = mid - r
      o[4] = mid + r
    }

    /** Where the top of a peak lies beside its best px, at most [most]. */
    private fun solve(xx: Double, xy: Double, yy: Double, gx: Double, gy: Double, most: Double, o: DoubleArray) {
      val d = xx * yy - xy * xy
      o[0] = ((gx * yy - gy * xy) / d).coerceIn(-most, most)
      o[1] = ((gy * xx - gx * xy) / d).coerceIn(-most, most)
    }

    private fun share(e: List<Double>, p: Double): Double {
      if (e.isEmpty()) return 0.0
      val a = e.toDoubleArray().also { it.sort() }
      val at = (a.size - 1) * p
      val i = at.toInt()
      return a[i] + (a[min(i + 1, a.size - 1)] - a[i]) * (at - i)
    }

    /**
     * Where the small chart lies in photo [k] of the floor lap (k from 0): column and row in the WHOLE photo (960 x 1280), the first pixel's middle = 0.
     * So SphereChart.lay(img, map, ..., wide = 960). About 5 MB each; whoever asks closes it. From any thread. [warp]: null = none yet.
     */
    fun coords(s: SphereSolved, k: Int, q: FloatArray, warp: FloatArray?): SphereMap {
      val c = s.cams[s.level + k]
      val n = SphereChart.SMALL
      // where every 8th px of the photo lies on the small chart: both meshes bend there only, so between them it is as good as straight on. And how much it counts there
      val gw = SphereDepth.W / EACH + 1
      val gh = SphereDepth.H / EACH + 1
      val at = FloatArray(3 * gw * gh)
      val o = DoubleArray(3)
      var x0 = n.toFloat()
      var y0 = n.toFloat()
      var x1 = -1f
      var y1 = -1f
      for (y in 0 until gh) for (x in 0 until gw) {
        val px = (x * EACH).toDouble()
        val py = (y * EACH).toDouble()
        val v = mesh(q, px / G, py / G, GW, GH, 1, 0)
        s.lens.flat(px, py, o)
        s.lens.ray(c, o[0], o[1], o, unit = false)
        SphereChart.place(c.at[0] + o[0] / v, c.at[1] + o[1] / v, c.at[2] + o[2] / v, o)
        if (warp != null) for (e in 0..1) o[e] += mesh(warp, px / L, py / L, LW, LH, 2, e)
        val u = (o[0] / SphereChart.LOW - 0.5).toFloat()
        val w = (o[1] / SphereChart.LOW - 0.5).toFloat()
        val i = 3 * (y * gw + x)
        at[i] = u; at[i + 1] = w; at[i + 2] = exp(6 * v).toFloat() // what is in front wins
        if (u.isFinite() && w.isFinite()) { x0 = min(x0, u); x1 = max(x1, u); y0 = min(y0, w); y1 = max(y1, w) }
      }
      val m = Mat(n, n, CvType.CV_32FC2, Scalar.all(0.5))
      val on = Mat.zeros(n, n, CvType.CV_8UC1)
      // the part where it lies, with room for the filters
      val left = max(0, x0.toInt() - ROUND)
      val top = max(0, y0.toInt() - ROUND)
      val wide = min(n, x1.toInt() + ROUND + 1) - left
      val high = min(n, y1.toInt() + ROUND + 1) - top
      if (wide > 0 && high > 0) lay(at, gw, m, on, Rect(left, top, wide, high))
      return SphereMap(m, on)
    }

    /** Number [e] of [each] at a place between the nodes of a mesh. */
    private fun mesh(a: FloatArray, x: Double, y: Double, w: Int, h: Int, each: Int, e: Int): Double {
      val i = min(x.toInt(), w - 2)
      val j = min(y.toInt(), h - 2)
      val s = x - i
      val t = y - j
      val k = each * (j * w + i) + e
      val d = k + each * w
      return (a[k] * (1 - s) + a[k + each] * s) * (1 - t) + (a[d] * (1 - s) + a[d + each] * s) * t
    }

    /**
     * Turns round where the places of a photo lie: every second px of it is laid on part [r] of the small chart, [m] and [ons] get which one lies where.
     * [at]: of [coords], [gw] in a row.
     */
    private fun lay(at: FloatArray, gw: Int, m: Mat, ons: Mat, r: Rect) = Bag().use { b ->
      val w = r.width
      val h = r.height
      val sum = FloatArray(w * h * 3)
      val row = FloatArray(max(3 * gw, 3 * w))
      val each = EACH / 2
      for (y in 0 until SphereDepth.H / 2) {
        val up = 3 * gw * (y / each)
        val t = (y % each + 0.5f) / each
        for (i in 0 until 3 * gw) row[i] = at[up + i] * (1 - t) + at[up + 3 * gw + i] * t
        for (x in 0 until SphereDepth.W / 2) {
          val d = 3 * (x / each)
          val s = (x % each + 0.5f) / each
          val u = row[d] * (1 - s) + row[d + 3] * s - r.x
          val v = row[d + 1] * (1 - s) + row[d + 4] * s - r.y
          if (!(u > -1 && v > -1 && u < w && v < h)) continue
          val i = (u + 1).toInt() - 1
          val j = (v + 1).toInt() - 1
          val front = row[d + 2] * (1 - s) + row[d + 5] * s
          val a = u - i
          val c = (v - j) * front
          val f = front - c
          val k = 3 * (j * w + i)
          if (j >= 0) { if (i >= 0) add(sum, k, (1 - a) * f, x, y); if (i < w - 1) add(sum, k + 3, a * f, x, y) }
          if (j < h - 1) { if (i >= 0) add(sum, k + 3 * w, (1 - a) * c, x, y); if (i < w - 1) add(sum, k + 3 * w + 3, a * c, x, y) }
        }
      }
      val hit = ByteArray(w * h)
      for (k in hit.indices) {
        val o = 3 * k
        val g = sum[o + 2]
        if (g > 1e-3f) {
          hit[k] = 1
          sum[o] /= g; sum[o + 1] /= g; sum[o + 2] = 1f
        } else { sum[o] = 0f; sum[o + 1] = 0f; sum[o + 2] = 0f }
      }
      // small gaps between the px are filled from round about
      val some = b.add(Mat(h, w, CvType.CV_8UC1))
      some.put(0, 0, hit)
      val five = b.add(Mat.ones(5, 5, CvType.CV_8U))
      val full = b.mat()
      Imgproc.dilate(some, full, five)
      Imgproc.erode(full, full, five, Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(0.0))
      val all = b.add(Mat(h, w, CvType.CV_32FC3))
      all.put(0, 0, sum)
      Imgproc.GaussianBlur(all, all, Size(0.0, 0.0), 1.2)
      val on = ByteArray(w * h).also { full.get(0, 0, it) }
      val to = FloatArray(2 * w * h)
      for (y in 0 until h) {
        all.get(y, 0, row)
        for (x in 0 until w) {
          val k = y * w + x
          val g = row[3 * x + 2]
          val own = hit[k].toInt() != 0
          for (e in 0..1) to[2 * k + e] = (if (own) sum[3 * k + e] else row[3 * x + e] / max(g, 1e-6f)) * 2 + 0.5f // from every second px to the photo itself
          if (g <= 1e-3f) on[k] = 0
        }
      }
      b.add(m.submat(r)).put(0, 0, to)
      b.add(ons.submat(r)).put(0, 0, on)
    }

    private fun add(sum: FloatArray, k: Int, g: Float, x: Int, y: Int) { sum[k] += g * x; sum[k + 1] += g * y; sum[k + 2] += g }
  }
}
