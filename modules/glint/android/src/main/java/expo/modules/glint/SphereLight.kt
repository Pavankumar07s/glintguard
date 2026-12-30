package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** What the photos of the floor lap need so that they agree with each other and with the band. */
internal class SphereTone(
  /** what is added to the two colours: at 7 brightnesses, and the same once more for the way to the photo's edge */
  val red: DoubleArray, val blue: DoubleArray,
  /** ln of the brightness: 13 numbers all photos share (torch and lens), then one number and a slope across and down for each photo */
  val bright: DoubleArray,
  /** one number for each of the two colours of each photo */
  val colour: DoubleArray,
  /** how far apart the same places are in ln of their brightness, median and 90 %: before and after */
  val signs: Map<String, Double>,
)

/** A photo with its light and colour put right. [ycc]: Y Cr Cb, floats 0..1. [glare]: degrees from where a shiny floor shows the torch; 0 = burnt out. */
internal class SphereLit(val ycc: Mat, val glare: Mat) : Closeable {
  override fun close() { ycc.release(); glare.release() }
}

/**
 * Light and colour of the floor lap's photos: the torch lights the middle more than the edges, and the dark adds purple. Both are measured where
 * two photos, or a photo and the band, show the same calm place.
 *
 * The same as light.py of the laptop program, step by step. No Android in here.
 *
 * [photo]: the upright photo of a camera, RGB, 8 bit; whoever asks lets go of it. A photo is counted from the first of the floor lap everywhere
 * else in here.
 */
internal class SphereLight(private val s: SphereSolved, private val photo: (Int) -> Mat, private val crew: Crew, private val check: () -> Unit) {
  private val lens = s.lens
  private val w = lens.w
  private val h = lens.h
  private val many = s.floor
  private val spots = arrayOfNulls<DoubleArray>(many)

  /** The way to where the torch is mirrored in photo [k]: the brightest place within 7 degrees of straight down, or straight down itself. */
  private fun spot(k: Int, rgb: Mat): DoubleArray = spots[k] ?: Bag().use { b ->
    val c = s.cams[s.level + k]
    val best = doubleArrayOf(0.0, 0.0, -1.0)
    val d = DoubleArray(3)
    val y = b.mat()
    val one = b.mat()
    Core.extractChannel(rgb, y, 0)
    for (e in 1..2) { Core.extractChannel(rgb, one, e); Core.max(y, one, y) }
    y.convertTo(y, CvType.CV_32F)
    Imgproc.GaussianBlur(y, y, Size(0.0, 0.0), 4.0)
    val row = FloatArray(w)
    val low = -cos(7 * RAD)
    var most = 215f
    for (j in 0 until h step 4) {
      y.get(j, 0, row)
      for (i in 0 until w step 4) if (row[i] > most) {
        ray(c, i + 0.5, j + 0.5, d)
        if (d[2] < low) { most = row[i]; d.copyInto(best) }
      }
    }
    best
  }.also { spots[k] = it }

  private fun ray(c: SphereCam, x: Double, y: Double, d: DoubleArray) {
    lens.flat(x, y, d)
    lens.ray(c, d[0], d[1], d)
  }

  /** Degrees between what a pixel sees and the mirrored torch. */
  private fun glare(k: Int, x: Double, y: Double, spot: DoubleArray, d: DoubleArray): Double {
    ray(s.cams[s.level + k], x, y, d)
    return acos((d[0] * spot[0] + d[1] * spot[1] + d[2] * spot[2]).coerceIn(-1.0, 1.0)) / RAD
  }

  /** What the photos share: how the light falls off, and the glow round the mirrored torch (which is held at nothing: [correct] takes it away). */
  private fun base(x: Double, y: Double, t: Double, o: DoubleArray) {
    val a = (x - w / 2) / 640
    val b = (y - h / 2) / 640
    o[0] = a; o[1] = b; o[2] = a * a; o[3] = a * b; o[4] = b * b
    o[5] = a * a * a; o[6] = a * a * b; o[7] = a * b * b; o[8] = b * b * b
    o[9] = (a * a + b * b) * (a * a + b * b)
    o[10] = exp(-0.5 * t * t / 9); o[11] = exp(-0.5 * t * t / 36); o[12] = exp(-0.5 * t * t / 196)
  }

  /** What one photo shows on the small chart, only the places it shows at all, row by row. */
  private class Lay(
    val at: IntArray, val y: FloatArray, val cr: FloatArray, val cb: FloatArray, val px: FloatArray, val py: FloatArray,
    /** nothing drawn there: only on such places brightness can be compared */
    val calm: BooleanArray, val glare: FloatArray,
  ) {
    val n = at.size
    val log = FloatArray(n) { bright(y[it]) }
    // the brightness between two of KNOTS, and how far towards the edge
    val knot = ByteArray(n) { knot(y[it]).toByte() }
    val part = FloatArray(n) { part(y[it], knot[it].toInt()) }
    var out = FloatArray(0)
  }

  /** The band on the small chart, whole. */
  private class Ground(val n: Int, val y: FloatArray, val cr: FloatArray, val cb: FloatArray, val calm: BooleanArray, val on: BooleanArray) {
    val log = FloatArray(y.size) { bright(y[it]) }
  }

  private fun lay(k: Int, map: SphereMap, n: Int): Lay = Bag().use { b ->
    val rgb = b.add(photo(s.level + k))
    val spot = spot(k, rgb)
    val less = b.mat()
    Imgproc.resize(rgb, less, Size(w / 8.0, h / 8.0), 0.0, 0.0, Imgproc.INTER_AREA)
    val im = b.add(ycc(less))
    Imgproc.GaussianBlur(im, im, Size(0.0, 0.0), 0.7)
    val (laid, on) = SphereChart.lay(im, map, 0, 0, n, n, SphereChart.N / n, w)
    b.add(laid); b.add(on)
    // where in the photo that is
    val k2 = SphereChart.SMALL.toDouble() / n
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    way.put(0, 0, k2, 0.0, 0.5 * k2 - 0.5, 0.0, k2, 0.5 * k2 - 0.5)
    val at = b.mat()
    Imgproc.warpAffine(map.at, at, way, Size(n.toDouble(), n.toDouble()), Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE)
    val c = FloatArray(n * n * 3).also { laid.get(0, 0, it) }
    val p = FloatArray(n * n * 2).also { at.get(0, 0, it) }
    val ok = ByteArray(n * n).also { on.get(0, 0, it) }
    val calm = calm(b, laid, n)
    var many = 0
    for (v in ok) if (v.toInt() != 0) many++
    val i = IntArray(many)
    many = 0
    for (q in ok.indices) if (ok[q].toInt() != 0) i[many++] = q
    val d = DoubleArray(3)
    val px = FloatArray(many) { p[2 * i[it]] + 0.5f }
    val py = FloatArray(many) { p[2 * i[it] + 1] + 0.5f }
    Lay(i, FloatArray(many) { c[3 * i[it]] }, FloatArray(many) { c[3 * i[it] + 1] }, FloatArray(many) { c[3 * i[it] + 2] }, px, py,
      BooleanArray(many) { calm[i[it]] }, FloatArray(many) { glare(k, px[it].toDouble(), py[it].toDouble(), spot, d).toFloat() })
  }

  private fun ground(band: Mat, seen: Mat, n: Int): Ground = Bag().use { b ->
    val size = Size(n.toDouble(), n.toDouble())
    val all = b.add(ycc(band))
    val im = b.mat()
    Imgproc.resize(all, im, size, 0.0, 0.0, Imgproc.INTER_AREA)
    b.drop(all)
    Imgproc.GaussianBlur(im, im, Size(0.0, 0.0), 0.7)
    val f = b.mat()
    val less = b.mat()
    seen.convertTo(f, CvType.CV_32F)
    Imgproc.resize(f, less, size, 0.0, 0.0, Imgproc.INTER_AREA)
    val on = FloatArray(n * n).also { less.get(0, 0, it) }
    val c = FloatArray(n * n * 3).also { im.get(0, 0, it) }
    val ok = BooleanArray(n * n) { on[it] > 0.99f }
    // higher up the photos of the floor lap end anyway
    SphereChart.each(n, 0, 0, n, n) { k, _, el -> if (el >= -12) ok[k] = false }
    Ground(n, FloatArray(n * n) { c[3 * it] }, FloatArray(n * n) { c[3 * it + 1] }, FloatArray(n * n) { c[3 * it + 2] }, calm(b, im, n), ok)
  }

  private fun calm(b: Bag, im: Mat, n: Int): BooleanArray {
    val y = b.mat()
    val dx = b.mat()
    val dy = b.mat()
    Core.extractChannel(im, y, 0)
    Imgproc.Sobel(y, dx, CvType.CV_32F, 1, 0, 3, 1 / 8.0)
    Imgproc.Sobel(y, dy, CvType.CV_32F, 0, 1, 3, 1 / 8.0)
    val a = FloatArray(n * n).also { dx.get(0, 0, it) }
    val c = FloatArray(n * n).also { dy.get(0, 0, it) }
    return BooleanArray(n * n) { a[it] * a[it] + c[it] * c[it] < 0.035f * 0.035f }
  }

  /** Places that two photos ([j] = -1: a photo and the band) both show: their numbers in the two lists, one after the other. */
  private class Same(val i: Int, val j: Int, val at: IntArray) {
    val n = at.size / 2
  }

  /** All that [ok] says yes to, or every [each]th of them. */
  private inline fun same(lays: Array<Lay>, i: Int, j: Int, each: Int, ok: (Int, Int) -> Boolean): Same {
    val a = lays[i]
    val b = if (j < 0) null else lays[j]
    val out = IntArray(2 * min(a.n, b?.n ?: a.n) / each + 2)
    var n = 0
    var count = 0
    var q = 0
    for (p in 0 until a.n) {
      val at = a.at[p]
      val o = if (b == null) at else {
        while (q < b.n && b.at[q] < at) q++
        if (q == b.n) break
        if (b.at[q] != at) continue
        q
      }
      if (ok(p, o) && count++ % each == 0) { out[2 * n] = p; out[2 * n + 1] = o; n++ }
    }
    return Same(i, j, out.copyOf(2 * n))
  }

  /**
   * [maps]: where the chart lies in each photo of the floor lap, in px of the whole photo. [band], [seen]: the level turn on a chart (SphereChart.band), RGB
   * and 0 or 1. All stay with the caller. Throws what [check] throws.
   */
  fun solve(maps: List<SphereMap>, band: Mat, seen: Mat): SphereTone {
    val n = SphereChart.N / 8
    val found = arrayOfNulls<Lay>(many)
    crew.each(many) { k -> check(); found[k] = lay(k, maps[k], n) }
    val lays = Array(many) { found[it]!! }
    val under = ground(band, seen, n)
    check()
    val colours = purple(lays, under)
    check()
    val signs = LinkedHashMap<String, Double>()
    val x = brightness(lays, under, signs)
    check()
    val rest = DoubleArray(many * 2)
    for (e in 0..1) rest(lays, under, e, colours[e]).forEachIndexed { k, v -> rest[2 * k + e] = v }
    return SphereTone(colours[0], colours[1], x, rest, signs)
  }

  private fun far(x: Float, y: Float): Double { val a = (x - w / 2) / 800.0; val b = (y - h / 2) / 800.0; return a * a + b * b }

  /** How much colour the dark adds, by brightness and by the way to the edge: against the band, and between photos that show a place differently far out. */
  private fun purple(lays: Array<Lay>, g: Ground): Array<DoubleArray> {
    fun alike(a: Float, b: Float) = abs(ln((a + 0.05f) / (b + 0.05f))) < 0.5f
    val all = (0 until many).flatMap { i ->
      listOf(-1, (i + 1) % many, (i + 2) % many).filter { it != i }.map { i to it }
    }
    val sets = arrayOfNulls<Same>(all.size)
    crew.each(all.size) { e ->
      val (i, j) = all[e]
      val a = lays[i]
      sets[e] = if (j < 0) same(lays, i, j, 1) { p, o -> g.on[o] && a.calm[p] && g.calm[o] && alike(a.y[p], g.y[o]) } else {
        val b = lays[j]
        same(lays, i, j, 3) { p, o -> a.calm[p] && b.calm[o] && a.glare[p] > 9 && b.glare[o] > 9 && alike(a.y[p], b.y[o]) }
      }
    }
    // each brightness counts the same, however often it is there
    val often = IntArray(KNOTS.size)
    fun nearest(l: Lay, p: Int) = l.knot[p] + if (l.part[p] > 0.5f) 1 else 0
    for (t in sets) if (t!!.j < 0) for (q in 0 until t.n) often[nearest(lays[t.i], t.at[2 * q])]++
    return Array(2) { e ->
      val x = DoubleArray(14)
      repeat(8) {
        check()
        val parts = Array(sets.size) { Normal(14) }
        crew.each(sets.size) { c ->
          val t = sets[c]!!
          val a = lays[t.i]
          val b = if (t.j < 0) null else lays[t.j]
          val own = if (e == 0) a.cr else a.cb
          val other = if (b == null) (if (e == 0) g.cr else g.cb) else if (e == 0) b.cr else b.cb
          val r = DoubleArray(14)
          for (q in 0 until t.n) {
            val p = t.at[2 * q]
            val o = t.at[2 * q + 1]
            r.fill(0.0)
            dark(a, p, 1.0, r)
            if (b != null) dark(b, o, -1.0, r)
            val v = (other[o] - own[p]).toDouble()
            var off = -v
            for (u in r.indices) off += r[u] * x[u]
            val m = if (b == null) 300.0 / max(often[nearest(a, p)], 100) / (1 + sq(off / 0.012)) else 0.6 / (1 + sq(off / 0.008))
            parts[c].row(r, v, m)
          }
        }
        val sum = Normal(14)
        for (p in parts) sum.join(p)
        for (u in 0 until 14) sum.a[u][u] += if (u < 7) 20.0 else 6.0
        sum.solve().copyInto(x)
      }
      x
    }
  }

  private fun dark(l: Lay, p: Int, sign: Double, r: DoubleArray) {
    val j = l.knot[p].toInt()
    val t = l.part[p] * sign
    val u = sign - t
    val f = far(l.px[p], l.py[p])
    r[j] += u; r[j + 1] += t
    r[j + 7] += u * f; r[j + 8] += t * f
  }

  /** The fall-off all photos share, and one number and a slope for each. */
  private fun brightness(lays: Array<Lay>, g: Ground, signs: MutableMap<String, Double>): DoubleArray {
    val size = SHARED + 3 * many
    val all = (0 until many).flatMap { i -> listOf(i to -1) + (i + 1 until many).map { i to it } }
    val sets = arrayOfNulls<Same>(all.size)
    crew.each(all.size) { e ->
      val (i, j) = all[e]
      val a = lays[i]
      sets[e] = if (j < 0) same(lays, i, j, 3) { p, o -> g.on[o] && a.calm[p] && g.calm[o] && a.y[p] > 0.09f && g.y[o] > 0.09f } else {
        val b = lays[j]
        same(lays, i, j, 3) { p, o -> a.calm[p] && b.calm[o] && a.y[p] > 0.09f && b.y[o] > 0.09f && a.glare[p] > 10 && b.glare[o] > 10 }.takeIf { it.n >= 10 }
      }
    }
    val x = DoubleArray(size)
    fun each(t: Same, job: (r: DoubleArray, v: Double, off: Double) -> Unit) {
      val a = lays[t.i]
      val b = if (t.j < 0) null else lays[t.j]
      val r = DoubleArray(SHARED + 6) // the shared ones, then three of the first photo and three of the other
      val c = DoubleArray(SHARED)
      val ai = SHARED + 3 * t.i
      val bi = SHARED + 3 * t.j
      for (q in 0 until t.n) {
        val p = t.at[2 * q]
        val o = t.at[2 * q + 1]
        base(a.px[p].toDouble(), a.py[p].toDouble(), a.glare[p].toDouble(), r)
        r[SHARED] = 1.0; r[SHARED + 1] = r[0]; r[SHARED + 2] = r[1]
        if (b != null) {
          base(b.px[o].toDouble(), b.py[o].toDouble(), b.glare[o].toDouble(), c)
          r[SHARED + 3] = -1.0; r[SHARED + 4] = -c[0]; r[SHARED + 5] = -c[1]
          for (u in c.indices) r[u] -= c[u]
        }
        val v = ((b?.log ?: g.log)[o] - a.log[p]).toDouble()
        var off = -v
        for (u in 0 until SHARED) off += r[u] * x[u]
        for (u in 0..2) off += r[SHARED + u] * x[ai + u]
        if (b != null) for (u in 0..2) off += r[SHARED + 3 + u] * x[bi + u]
        job(r, v, off)
      }
    }
    repeat(6) {
      check()
      val parts = Array(sets.size) { if (sets[it] == null) null else Normal(SHARED + 6) }
      crew.each(sets.size) { e ->
        val t = sets[e] ?: return@each
        val sum = parts[e]!!
        val weight = if (t.j < 0) 1.5 else 1.0
        each(t) { r, v, off -> sum.row(r, v, weight / (1 + sq(off / 0.1))) }
      }
      val sum = Normal(size)
      for (e in sets.indices) {
        val t = sets[e] ?: continue
        fun to(u: Int) = if (u < SHARED) u else if (u < SHARED + 3) u + 3 * t.i else SHARED + 3 * t.j + u - SHARED - 3
        val p = parts[e]!!
        for (u in 0 until if (t.j < 0) SHARED + 3 else SHARED + 6) {
          sum.b[to(u)] += p.b[u]
          for (q in 0..u) max(to(u), to(q)).let { r -> sum.a[r][to(u) + to(q) - r] += p.a[u][q] }
        }
      }
      for (u in 0 until size) sum.a[u][u] += when {
        u == 9 -> 8.0
        u < 10 -> 3.0
        u < SHARED -> 1e5
        (u - SHARED) % 3 == 0 -> 2.0
        else -> 60.0
      }
      sum.solve().copyInto(x)
    }
    // how well it went, for the log
    val total = sets.sumOf { it?.n ?: 0 }
    val before = DoubleArray(total)
    val after = DoubleArray(total)
    var n = 0
    for (t in sets) if (t != null) each(t) { _, v, off -> before[n] = abs(v); after[n++] = abs(off) }
    before.sort()
    after.sort()
    if (total > 0) {
      signs["before"] = before[total / 2]; signs["before90"] = before[total * 9 / 10]
      signs["after"] = after[total / 2]; signs["after90"] = after[total * 9 / 10]
    }
    return x
  }

  /** What colour is still different after [purple]: one number for each photo. [e]: 0 = Cr, 1 = Cb. */
  private fun rest(lays: Array<Lay>, g: Ground, e: Int, purple: DoubleArray): DoubleArray {
    for (l in lays) l.out = FloatArray(l.n).also { o ->
      val r = DoubleArray(14)
      for (p in o.indices) {
        r.fill(0.0)
        dark(l, p, 1.0, r)
        var v = 0.0
        for (u in r.indices) v += r[u] * purple[u]
        o[p] = ((if (e == 0) l.cr else l.cb)[p] + v).toFloat()
      }
    }
    val all = (0 until many).flatMap { i -> (i + 1 until many).map { i to it } + (i to -1) }
    val apart = DoubleArray(all.size)
    val count = IntArray(all.size)
    crew.each(all.size) { c ->
      val (i, j) = all[c]
      val a = lays[i]
      val b = if (j < 0) null else lays[j]
      val t = if (b == null) same(lays, i, j, 1) { p, o -> a.calm[p] && a.y[p] > 0.06f && a.glare[p] > 6 && g.on[o] && g.calm[o] }
      else same(lays, i, j, 1) { p, o -> a.calm[p] && a.y[p] > 0.06f && a.glare[p] > 6 && b.calm[o] && b.glare[o] > 6 }
      count[c] = t.n
      if (t.n < 60) return@each
      val to = b?.out ?: if (e == 0) g.cr else g.cb
      apart[c] = middle(FloatArray(t.n) { to[t.at[2 * it + 1]] - a.out[t.at[2 * it]] })
    }
    val sum = Normal(many)
    for (i in 0 until many) sum.a[i][i] = 4.0
    for (c in all.indices) if (count[c] >= 60) {
      val (i, j) = all[c]
      val m = min(count[c] / 400.0, 4.0) * if (j < 0) 1.5 else 1.0
      sum.a[i][i] += m
      sum.b[i] += m * apart[c]
      if (j >= 0) { sum.a[j][j] += m; sum.a[j][i] -= m; sum.b[j] -= m * apart[c] }
    }
    for (l in lays) l.out = FloatArray(0)
    return sum.solve()
  }

  /** Photo [k] of the floor lap, whole size. Whoever asks lets go of it. */
  fun correct(k: Int, tone: SphereTone): SphereLit = Bag().use { b ->
    check()
    val rgb = b.add(photo(s.level + k))
    val spot = spot(k, rgb)
    val size = Size(w.toDouble(), h.toDouble())
    // Y, Cr, Cb each for itself. All that is done to them goes in parts of a few rows: a whole photo in floats is 15 MB, and what is still near is quick
    val planes = List(3) { b.add(Mat(h, w, CvType.CV_32F)) }
    rows { from, to, g ->
      val im = g.add(ycc(g.add(rgb.rowRange(from, to))))
      for (e in planes.indices) Core.extractChannel(im, g.add(planes[e].rowRange(from, to)), e)
    }
    b.drop(rgb)

    // brightness and the mirrored torch change slowly: asked every 16 px
    val gw = w / 16
    val gh = h / 16
    val gain = FloatArray(gw * gh)
    val off = FloatArray(gw * gh)
    val d = DoubleArray(3)
    val c = DoubleArray(SHARED)
    val x = tone.bright
    val own = SHARED + 3 * k
    for (i in gain.indices) {
      val px = (i % gw + 0.5) * 16
      val py = (i / gw + 0.5) * 16
      val t = glare(k, px, py, spot, d)
      base(px, py, t, c)
      var v = x[own] + x[own + 1] * c[0] + x[own + 2] * c[1]
      for (u in c.indices) v += c[u] * x[u]
      gain[i] = exp(v.coerceIn(-1.5, 0.9)).toFloat()
      off[i] = t.toFloat()
    }
    fun whole(a: FloatArray): Mat {
      val less = b.add(Mat(gh, gw, CvType.CV_32F))
      less.put(0, 0, a)
      return b.mat().also { Imgproc.resize(less, it, size, 0.0, 0.0, Imgproc.INTER_LINEAR) }
    }
    val gains = whole(gain)
    val glare = whole(off)

    val soft = b.mat()
    Imgproc.GaussianBlur(planes[0], soft, Size(0.0, 0.0), 3.0)
    // how much colour is added by brightness, and the same once more for the way to the photo's edge
    fun table(v: DoubleArray, from: Int) = b.add(Mat(1, 256, CvType.CV_32F)).also { m ->
      m.put(0, 0, FloatArray(256) { i ->
        val y = (i / 255.0).toFloat()
        val j = knot(y)
        val t = part(y, j)
        (v[from + j] * (1 - t) + v[from + j + 1] * t).toFloat()
      })
    }
    val tables = arrayOf(table(tone.red, 0), table(tone.red, 7), table(tone.blue, 0), table(tone.blue, 7))

    val across = b.add(Mat(ROWS, w, CvType.CV_32F))
    val line = FloatArray(w) { (it - w / 2) / 800f * ((it - w / 2) / 800f) }
    for (j in 0 until ROWS) across.put(j, 0, line)
    rows { from, to, g ->
      val y = g.mat()
      g.add(soft.rowRange(from, to)).convertTo(y, CvType.CV_8U, 255.0, -0.5) // it cuts the rest off, convertTo rounds
      val far = g.add(g.add(across.rowRange(0, to - from)).clone())
      for (j in from until to) { val m = far.row(j - from); try { Core.add(m, Scalar(((j - h / 2) / 800f * ((j - h / 2) / 800f)).toDouble()), m) } finally { m.release() } }
      val add = g.mat()
      for (e in 0..1) {
        val c = g.add(planes[1 + e].rowRange(from, to))
        Core.LUT(y, tables[2 * e], add)
        Core.add(c, add, c)
        Core.LUT(y, tables[2 * e + 1], add)
        Core.multiply(add, far, add)
        Core.add(c, add, c)
        Core.add(c, Scalar(tone.colour[2 * k + e] - 0.5), c)
      }
    }
    for (e in 1..2) Imgproc.GaussianBlur(planes[e], planes[e], Size(0.0, 0.0), 1.6)
    val burnt = b.add(Mat(h, w, CvType.CV_8UC1))
    val round = b.add(Mat(h, w, CvType.CV_8UC1)) // round the mirrored torch
    val im = b.add(Mat(h, w, CvType.CV_32FC3))
    rows { from, to, g ->
      val y = g.add(planes[0].rowRange(from, to))
      val gain = g.add(gains.rowRange(from, to))
      val near = g.add(glare.rowRange(from, to))
      val hot = g.add(burnt.rowRange(from, to))
      val one = g.mat()
      Core.compare(y, Scalar(0.8f.toDouble()), one, Core.CMP_GT)
      Core.compare(near, Scalar(5.0), hot, Core.CMP_LT)
      Core.min(hot, one, hot)
      Core.inRange(near, Scalar(Math.nextUp(10f).toDouble()), Scalar(Math.nextDown(14f).toDouble()), g.add(round.rowRange(from, to)))
      val low = g.add(soft.rowRange(from, to))
      Core.min(low, Scalar(BLACK.toDouble()), low)
      Core.subtract(y, low, y)
      Core.multiply(y, gain, y)
      Core.add(y, Scalar(BLACK.toDouble()), y)
      Core.min(gain, Scalar(1.3f.toDouble()), gain)
      val all = arrayListOf(y)
      for (e in 1..2) { val c = g.add(planes[e].rowRange(from, to)); Core.multiply(c, gain, c); Core.add(c, Scalar(0.5), c); all.add(c) }
      Core.merge(all, g.add(im.rowRange(from, to)))
    }
    b.drop(gains); b.drop(soft)
    for (m in planes) b.drop(m)

    val many = Core.countNonZero(round)
    if (many > 3000 && Core.minMaxLoc(glare).minVal < 8) {
      // the glow round the mirrored torch: what is brighter there than the floor round it goes, the fine drawing stays
      val row = FloatArray(3 * w)
      val hot = ByteArray(w)
      val ring = Array(3) { FloatArray(many) }
      var n = 0
      val wide = Imgproc.boundingRect(round)
      for (j in wide.y until wide.y + wide.height) {
        round.get(j, 0, hot)
        im.get(j, 0, row)
        for (i in wide.x until wide.x + wide.width) if (hot[i].toInt() != 0) { for (e in 0..2) ring[e][n] = row[3 * i + e]; n++ }
      }
      val mid = FloatArray(3) { SphereCompose.middle(ring[it], many).toFloat() }
      // all of it lies inside of that ring, up to where the ring leaves the photo. In whole steps of the smaller picture
      Core.compare(glare, Scalar(13.0), round, Core.CMP_LT)
      val r = Imgproc.boundingRect(round).let { o ->
        val x = o.x / 4 * 4
        val y = o.y / 4 * 4
        Rect(x, y, min((o.x + o.width + 3) / 4 * 4, w) - x, min((o.y + o.height + 3) / 4 * 4, h) - y)
      }
      val less = b.mat()
      Imgproc.resize(im, less, Size(w / 4.0, h / 4.0), 0.0, 0.0, Imgproc.INTER_AREA)
      Imgproc.GaussianBlur(less, less, Size(0.0, 0.0), 3.0)
      // one px more on each side, for it reads between them
      val part = b.mat()
      val x0 = max(r.x / 4 - 1, 0)
      val y0 = max(r.y / 4 - 1, 0)
      val from = b.add(less.submat(Rect(x0, y0, min((r.x + r.width) / 4 + 1, w / 4) - x0, min((r.y + r.height) / 4 + 1, h / 4) - y0)))
      Imgproc.resize(from, part, Size(from.cols() * 4.0, from.rows() * 4.0), 0.0, 0.0, Imgproc.INTER_LINEAR)
      val low = b.add(part.submat(Rect(r.x - 4 * x0, r.y - 4 * y0, r.width, r.height)))
      Imgproc.dilate(burnt, round, b.add(Mat.ones(25, 25, CvType.CV_8U)))
      val q = FloatArray(3 * r.width)
      val a = FloatArray(r.width)
      val own = FloatArray(3 * r.width)
      for (j in 0 until r.height) {
        glare.get(r.y + j, r.x, a)
        im.get(r.y + j, r.x, own)
        low.get(j, 0, q)
        for (i in a.indices) if (a[i] < 13) {
          val t = min((13 - a[i]) / 4, 1f)
          val more = max(q[3 * i] - mid[0], 0f)
          val keep = 1 / (1 + 2.5f * t * more / mid[0])
          for (e in 0..2) own[3 * i + e] = q[3 * i + e] + (own[3 * i + e] - q[3 * i + e]) * keep
          own[3 * i] -= more * t
          val tint = t * min(more / 0.03f, 1f)
          for (e in 1..2) own[3 * i + e] -= (q[3 * i + e] - mid[e]) * tint
        }
        im.put(r.y + j, r.x, own)
      }
      // its middle is burnt out: nothing to see there
      glare.fill(Scalar(0.0), round)
    }
    SphereLit(b.keep(im), b.keep(glare))
  }

  /** The rows of a photo in parts of [ROWS]. */
  private inline fun rows(job: (from: Int, to: Int, g: Bag) -> Unit) {
    for (from in 0 until h step ROWS) Bag().use { job(from, min(from + ROWS, h), it) }
  }

  /** Sums of a least squares problem: [a] x = [b]. Only the half below the diagonal is filled. */
  private class Normal(private val n: Int) {
    val a = Array(n) { DoubleArray(it + 1) }
    val b = DoubleArray(n)
    fun row(r: DoubleArray, v: Double, m: Double) {
      for (i in 0 until n) {
        val u = r[i] * m
        if (u == 0.0) continue
        val to = a[i]
        for (j in 0..i) to[j] += u * r[j]
        b[i] += u * v
      }
    }
    fun join(o: Normal) { for (i in 0 until n) { for (j in 0..i) a[i][j] += o.a[i][j]; b[i] += o.b[i] } }
    /** Cholesky; the sums are used up. */
    fun solve(): DoubleArray {
      for (j in 0 until n) {
        val r = a[j]
        for (k in 0..j) {
          val q = a[k]
          var v = r[k]
          for (i in 0 until k) v -= r[i] * q[i]
          r[k] = if (k < j) v / q[k] else sqrt(max(v, 1e-12))
        }
      }
      for (i in 0 until n) { var v = b[i]; for (k in 0 until i) v -= a[i][k] * b[k]; b[i] = v / a[i][i] }
      for (i in n - 1 downTo 0) { var v = b[i]; for (k in i + 1 until n) v -= a[k][i] * b[k]; b[i] = v / a[i][i] }
      return b
    }
  }

  companion object {
    private const val RAD = PI / 180
    /** as dark as the camera shows black, Y */
    const val BLACK = 0.02f
    private const val SHARED = 13
    private const val ROWS = 64
    /** the brightnesses at which the purple is told */
    private val KNOTS = floatArrayOf(0f, 0.06f, 0.12f, 0.2f, 0.3f, 0.45f, 0.7f)

    private fun sq(v: Double) = v * v
    private fun bright(y: Float) = ln(max(y - BLACK, 0.005f) + 0.01f)
    private fun knot(y: Float): Int { var j = 0; while (j < KNOTS.size - 2 && y >= KNOTS[j + 1]) j++; return j }
    private fun part(y: Float, j: Int) = ((y - KNOTS[j]) / (KNOTS[j + 1] - KNOTS[j])).coerceIn(0f, 1f)
    private fun middle(a: FloatArray): Double { a.sort(); return (a[(a.size - 1) / 2] + a[a.size / 2]) / 2.0 }

    /** RGB, 8 bit -> Y Cr Cb, floats 0..1. */
    fun ycc(rgb: Mat, o: Mat = Mat()): Mat {
      rgb.convertTo(o, CvType.CV_32F, 1 / 255.0)
      Imgproc.cvtColor(o, o, Imgproc.COLOR_RGB2YCrCb)
      return o
    }
  }
}
