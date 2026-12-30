package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDouble
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** How far one may look, and what to look at first. All in degrees; as sphere.json of the laptop program. */
internal class SphereLook(
  /** is there a disc below? Else the level turn alone */
  val floor: Boolean,
  /** where the screen's upper and lower edge must stop, at every zoom */
  val edgeUp: Double, val edgeDown: Double,
  /** the same for each 10 degrees of bearing (36), for a view that shows 25 degrees to each side of there. [bottomAt]: null with a disc */
  val topAt: DoubleArray, val bottomAt: DoubleArray?,
  /** never more than this from the screen's top to its bottom */
  val mostHigh: Double,
  val startMiddle: Double, val startHigh: Double,
  /** what nobody saw below the feet is as large as a round patch of so many degrees: the floor's even colour. Its own shape is seldom round, signs["plainMost"] = how far it reaches */
  val plainBelowFeet: Double,
  /** bearings at which the floor lap misses photos */
  val askAgain: IntArray,
)

/** A find in the new pictures. [sure]: it was found again there with certainty; else it moved with its neighbours, or stays where it was. */
internal class SphereMoved(val id: Int, val rel: Double, val elevation: Double, val sure: Boolean)

/** What the room screen shows. RGB, 8 bit, the same colours in both. The Mats belong to who asked. */
internal class SpherePainted(
  /** all bearings, rows and columns as the level turn's picture ([SphereBand]) has them; [top] = elevation of its upper edge */
  val band: Mat, val top: Double,
  /** a quarter as wide and high, 0..255: how much of the place is a real photo and not a tone that goes on */
  val real: Mat,
  /** [SpherePaint.DISC] wide: straight down in the middle, [SpherePaint.EDGE] degrees to the side; null = no floor lap */
  val disc: Mat?,
  /** 256 wide, 0..255: how much of it covers the band */
  val discOn: Mat?,
  val look: SphereLook,
  val marks: List<SphereMoved>,
  /** every 3 degrees where something is drawn: bearing, elevation, moved right, moved up, how sure */
  val table: List<FloatArray>,
  /** numbers that say how well it went, for the log */
  val signs: Map<String, Double>,
) : Closeable {
  override fun close() { band.release(); real.release(); disc?.release(); discOn?.release() }
}

/**
 * Y Cr Cb in 16 bit whole numbers, -0.5..3.5: half as big as floats, and OpenCV reads between their pixels at once. A pixel that is not a number becomes the lowest
 * value, far below everything real.
 */
private object Fine {
  private const val ONE = 16384.0
  private const val LIFT = 0.5
  /** below this it was not a number */
  const val NONE = -0.25f

  fun of(ycc: Mat, out: Mat = Mat()): Mat = out.also { ycc.convertTo(it, CvType.CV_16UC3, ONE, ONE * LIFT) }
  fun floats(m: Mat, out: Mat) = m.convertTo(out, CvType.CV_32F, 1 / ONE, -LIFT)
  fun of(v: Float): Short = ((v + LIFT.toFloat()) * ONE.toFloat() + 0.5f).toInt().coerceIn(0, 65535).toShort()
  fun value(v: Short): Float = (v.toInt() and 0xffff) / ONE.toFloat() - LIFT.toFloat()
}

/**
 * The photos of the floor lap with their light put right, held small for painting: 7.7 MB each. Give it what SphereLight.correct made, for each photo once, from any
 * thread; the [SphereLit] stays with the caller.
 */
internal class SphereShelf(many: Int) : Closeable {
  private val pics = arrayOfNulls<Mat>(many)
  private val glares = arrayOfNulls<Mat>(many)

  fun keep(k: Int, lit: SphereLit) {
    drop(k)
    pics[k] = Fine.of(lit.ycc)
    // every fourth pixel: it changes slowly
    glares[k] = Mat().also { Imgproc.resize(lit.glare, it, Size(lit.glare.cols() / 4.0, lit.glare.rows() / 4.0), 0.0, 0.0, Imgproc.INTER_NEAREST) }
  }

  fun pic(k: Int) = pics[k]!!
  fun glare(k: Int) = glares[k]!!
  fun drop(k: Int) { pics[k]?.release(); glares[k]?.release(); pics[k] = null; glares[k] = null }
  override fun close() { for (k in pics.indices) drop(k) }
}

/**
 * Step 7, final.py: paints the level turn's picture and the photos of the floor lap into the two pictures the app shows.
 *
 * First the photos go onto the chart (16 px a degree), piece by piece; then the holes are closed, one gentle light is found for the whole room, and band and disc are
 * read from the chart in tiles. No picture of the whole sphere is ever made.
 */
internal class SpherePaint(private val crew: Crew, private val say: (String) -> Unit, private val check: () -> Unit) {
  /** The floor lap. [bears]: of its cameras after the solve. ALL OF IT IS USED UP: photos, maps and sheets are let go of as soon as they are painted. */
  class Floor(val cuts: SphereCuts, val maps: List<SphereMap>, val shelf: SphereShelf, val bears: DoubleArray) : Closeable {
    override fun close() { cuts.close(); maps.forEach { it.close() }; shelf.close() }
  }

  /**
   * [level]: of SphereLevel.run (or the phone's own). [phone]: the picture the [marks] were found on. [floor]: null = the level turn alone. [level] and [phone] stay
   * with the caller and may be the same.
   */
  fun run(level: SphereBand, phone: SphereBand, floor: Floor?, marks: List<SphereMark>): SpherePainted = Bag().use { b ->
    val signs = LinkedHashMap<String, Double>()
    var last = System.nanoTime()
    fun done(what: String) { val t = System.nanoTime(); signs["ms $what"] = (t - last) / 1e6; last = t; check() }
    val who = floor?.cuts?.who
    var chart: Mat? = null
    var on: Mat? = null
    var plain = 0.0
    var ask = IntArray(0)
    floor?.use { f ->
      ask = gaps(f)
      val c = b.add(Mat(SphereChart.N, SphereChart.N, CvType.CV_16UC3))
      val o = b.add(Mat(SphereChart.N, SphereChart.N, CvType.CV_8UC1))
      Bag().use { g ->
        val off = offsets(f.cuts, signs, g)
        f.cuts.close()
        done("offsets")
        chart(f, off, level, c, o)
      }
      chart = c
      on = o
      done("photos")
    }
    val c = chart
    val o = on
    if (c != null && o != null) {
      val nine = b.add(Mat.ones(9, 9, CvType.CV_8U))
      Imgproc.erode(o, o, nine)
      close(c, o)
      val patch = try { feet(c, o) } catch (e: RuntimeException) { // then the soft tone of [close] stays there
        check()
        say("feet: ${e.message?.take(120) ?: e.javaClass.simpleName}")
        HOLE.toDouble() to HOLE.toDouble()
      }
      plain = Math.rint(patch.first * 10) / 10
      signs["plainMost"] = patch.second
      done("holes")
    }
    val inside = inside(level, c != null)
    val light = light(level, c, inside)
    done("light")
    val band = b.add(Mat(level.rgb.rows(), level.rgb.cols(), CvType.CV_8UC3))
    val real = b.add(Mat((band.rows() + 3) / 4, band.cols() / 4, CvType.CV_8UC1))
    bandTiles(level, c, o, light, band, real)
    done("band")
    var disc: Mat? = null
    var discOn: Mat? = null
    if (c != null && who != null) {
      disc = b.add(Mat(DISC, DISC, CvType.CV_8UC3))
      discOn = b.add(Mat(ON, ON, CvType.CV_8UC1))
      discTiles(c, light, who, disc, discOn)
      done("disc")
    }
    if (c != null) b.drop(c)
    if (o != null) b.drop(o)
    val look = look(inside, light.line, plain, ask)
    // the very same picture: nothing has moved
    val moves = if (level === phone && c == null) null else SphereMoves(phone, band, level.top, crew, check)
    val moved = moves?.use { it.finds(marks, level, floor?.cuts) } ?: marks.map { SphereMoved(it.id, it.rel, it.elevation, true) }
    done("marks")
    signs["plain"] = plain
    signs["up"] = look.edgeUp
    signs["high"] = look.mostHigh
    signs["places"] = (moves?.table?.size ?: 0).toDouble()
    say("painted: " + signs.entries.joinToString { "${it.key} ${(it.value * 100).toLong() / 100.0}" })
    disc?.let { b.keep(it) }
    discOn?.let { b.keep(it) }
    SpherePainted(b.keep(band), level.top, b.keep(real), disc, discOn, look, moved, moves?.table ?: emptyList(), signs)
  }

  /** Directions of the floor lap to ask for again: where two photos in a row are missing. */
  private fun gaps(f: Floor): IntArray {
    val b = f.bears.indices.filter { f.cuts.used[it] }.map { (f.bears[it] % 360 + 360) % 360 }.sorted()
    return b.indices.mapNotNull { i ->
      val wide = (if (i + 1 < b.size) b[i + 1] else b[0] + 360) - b[i]
      if (wide > 45) Math.rint((b[i] + wide / 2) % 360).toInt() else null
    }.toIntArray()
  }

  // ---- the photos onto the chart

  /** What is shown at the middle of each place of the sheet, 2 px a degree. [who]: on the polar sheet. */
  private fun sheet(who: ByteArray): ByteArray {
    val out = ByteArray(SHEET * SHEET)
    SphereChart.each(SHEET, 0, 0, SHEET, SHEET) { k, rel, el ->
      out[k] = if (el > SphereCompose.PT) SphereCompose.BAND.toByte() else {
        val x = Math.rint((if (rel < 0) rel + 360.0 else rel.toDouble()) * PS - 0.5).toInt().coerceIn(0, PW - 1)
        val y = Math.rint((SphereCompose.PT - el) * PS - 0.5).toInt().coerceIn(0, PH - 1)
        who[y * PW + x]
      }
    }
    return out
  }

  /**
   * What is to be added to each photo so that it meets its neighbours without a step: a field as flat as possible that jumps at the cuts by as much as the pictures
   * differ there. The band stays. ln of Y, and the colours as they are; for each photo that is shown a sheet of 3 numbers for each place.
   */
  private fun offsets(cuts: SphereCuts, signs: MutableMap<String, Double>, bag: Bag): Array<Mat?> {
    val m = SHEET
    val lab = sheet(cuts.who)
    val shown = lab.toSet().filter { it >= 0 }.map { it.toInt() }
    // what each shows there: ln Y, Cr, Cb, and whether it does
    val pic = arrayOfNulls<FloatArray>(SphereCompose.BAND + 1)
    crew.each(shown.size) { i ->
      val k = shown[i]
      val soft = Mat()
      val p = FloatArray(m * m * 4)
      try {
        Imgproc.GaussianBlur(cuts.low[if (k == SphereCompose.BAND) cuts.low.size - 1 else k], soft, Size(0.0, 0.0), 0.6)
        soft.get(0, 0, p)
      } finally { soft.release() }
      for (q in 0 until m * m) {
        val g = max(p[4 * q + 3], 1e-3f)
        p[4 * q] = ln(max(p[4 * q] / g, 0f) + 0.03f)
        p[4 * q + 1] /= g
        p[4 * q + 2] /= g
        if (!(p[4 * q] + p[4 * q + 1] + p[4 * q + 2]).isFinite()) p[4 * q + 3] = 0f
      }
      pic[k] = p
    }
    check()
    // each neighbour in a row or column: how much one more than the other, and how much that counts
    val free = IntArray(m * m)
    var n = 0
    for (q in lab.indices) if (lab[q] >= 0 && lab[q].toInt() != SphereCompose.BAND) free[n++] = q
    val g = Flat(m, free.copyOf(n))
    val d = FloatArray(3)
    for (down in 0..1) {
      val step = if (down == 1) m else 1
      for (y in 0 until m - down) for (x in 0 until m - 1 + down) {
        val a = y * m + x
        val c = a + step
        val p = lab[a].toInt()
        val q = lab[c].toInt()
        if (p < 0 || q < 0 || p == SphereCompose.BAND && q == SphereCompose.BAND) continue
        var w = 1.0
        d.fill(0f)
        if (p != q) {
          val u = pic[p]!!
          val v = pic[q]!!
          if (u[4 * a + 3] > 0.25f && v[4 * a + 3] > 0.25f) {
            for (e in 0..2) d[e] = 0.5f * (v[4 * a + e] - u[4 * a + e] + v[4 * c + e] - u[4 * c + e])
            if ((d[0] + d[1] + d[2]).isFinite()) {
              val l = d[0] / 0.25
              val t = (abs(d[1]) + abs(d[2])) / 0.04
              val far = 1 + l * l + t * t
              w = 1.5 / (far * sqrt(far))
            } else { d.fill(0f); w = 0.0015 }
          } else w = 0.0015
        }
        g.pair(a, down, w, d, p != SphereCompose.BAND, q != SphereCompose.BAND)
      }
    }
    g.ready()
    val rounds = IntArray(3)
    val x = arrayOfNulls<FloatArray>(3)
    crew.each(3) { e -> x[e] = g.solve(e, check) { rounds[e] = it } }
    signs["offsets rounds"] = rounds.max().toDouble()
    val out = arrayOfNulls<FloatArray>(cuts.used.size)
    val photos = shown.filter { it != SphereCompose.BAND }
    crew.each(photos.size) { i ->
      check()
      val k = photos[i]
      val v = FloatArray(m * m * 3)
      val on = FloatArray(m * m)
      for (q in lab.indices) if (lab[q].toInt() == k) { on[q] = 1f; for (e in 0..2) v[3 * q + e] = x[e]!![q] }
      out[k] = onwards(v, on, m, m, 0f)
    }
    return Array(out.size) { k -> out[k]?.let { v -> bag.add(Mat(m, m, CvType.CV_32FC3)).also { it.put(0, 0, v) } } }
  }

  /** Goes on calmly past the end of what is seen ([part] over [least]): averages of ever larger surroundings. [v]: 3 numbers for each place, changed and given back. */
  private fun onwards(v: FloatArray, part: FloatArray, w: Int, h: Int, least: Float): FloatArray = Bag().use { b ->
    val pics = ArrayList<Mat>()
    val parts = ArrayList<Mat>()
    val first = FloatArray(v.size) { if (part[it / 3] > least) v[it] else 0f }
    pics.add(b.add(Mat(h, w, CvType.CV_32FC3)).also { it.put(0, 0, first) })
    parts.add(b.add(Mat(h, w, CvType.CV_32FC1)).also { m -> m.put(0, 0, FloatArray(part.size) { if (part[it] > least) 1f else 0f }) })
    while (min(parts.last().rows(), parts.last().cols()) > 4) {
      pics.add(b.mat().also { Imgproc.pyrDown(pics.last(), it) })
      parts.add(b.mat().also { Imgproc.pyrDown(parts.last(), it) })
    }
    fun floats(m: Mat) = FloatArray(m.rows() * m.cols() * m.channels()).also { m.get(0, 0, it) }
    var out = floats(pics.last())
    floats(parts.last()).forEachIndexed { q, g -> for (e in 0..2) out[3 * q + e] /= max(g, 1e-4f) }
    for (l in pics.size - 2 downTo 0) {
      val less = b.add(Mat(pics[l + 1].size(), CvType.CV_32FC3))
      less.put(0, 0, out)
      val up = b.mat()
      Imgproc.pyrUp(less, up, pics[l].size())
      out = floats(up)
      if (l == 0) break // where it is seen v stays, and elsewhere there is nothing of its own
      val a = floats(pics[l])
      floats(parts[l]).forEachIndexed { q, g ->
        if (g > 1e-3f) {
          val t = min(g * 1.5f, 1f)
          for (e in 0..2) out[3 * q + e] = a[3 * q + e] / g * t + out[3 * q + e] * (1 - t)
        }
      }
      b.drop(less); b.drop(up)
    }
    for (q in part.indices) if (part[q] <= least) for (e in 0..2) v[3 * q + e] = out[3 * q + e]
    v
  }

  /** Paints [out] and says in [on] (0 or 1) what somebody saw. */
  private fun chart(f: Floor, off: Array<Mat?>, level: SphereBand, out: Mat, on: Mat) {
    val many = f.maps.size
    val lab = f.cuts.who.toSet()
    val under = sheet(f.cuts.under)
    val count = IntArray(many)
    // for each photo the part of the small map where it is shown, a little wider
    val box = Array(many) { intArrayOf(SHEET, SHEET, 0, 0) }
    for (q in under.indices) {
      val k = under[q].toInt()
      if (k < 0 || k >= many) continue
      count[k]++
      val x = q % SHEET
      val y = q / SHEET
      val r = box[k]
      r[0] = min(r[0], x); r[1] = min(r[1], y); r[2] = max(r[2], x + 1); r[3] = max(r[3], y + 1)
    }
    val paints = BooleanArray(many) { count[it] >= 3 && it.toByte() in lab }
    // which others see enough of the same to calm it
    val small = SphereChart.SMALL
    val ons = Array(many) { k -> ByteArray(small * small).also { f.maps[k].on.get(0, 0, it) } }
    val near = Array(many) { k ->
      if (!paints[k]) IntArray(0) else {
        val r = box[k]
        val x0 = max(0, 2 * r[0] - 6)
        val x1 = min(small, 2 * r[2] + 6)
        val y0 = max(0, 2 * r[1] - 6)
        val y1 = min(small, 2 * r[3] + 6)
        (0 until many).filter { j ->
          if (j == k || abs(PanoMath.wrap(f.bears[j] - f.bears[k])) > NEAR) return@filter false
          var both = 0
          for (y in y0 until y1) for (q in y * small + x0 until y * small + x1) if (ons[k][q].toInt() != 0 && ons[j][q].toInt() != 0) both++
          both >= 0.02 * (x1 - x0) * (y1 - y0)
        }.toIntArray()
      }
    }
    // a photo that was left out (blurred, or its place is not sure) is not on the shelf
    val spots = Array(many) { k -> if (f.cuts.used[k]) spots(f.maps[k], ons[k], f.shelf.glare(k)) else BooleanArray(SHEET * SHEET) }
    // above this only the level turn's picture is shown
    val high = SphereCompose.PT - ((0 until PH).firstOrNull { y -> (0 until PW).any { f.cuts.under[y * PW + it].toInt() != SphereCompose.BAND } } ?: PH) / PS.toDouble() + 1
    val most = 2 * f.cuts.soft.max()
    val plan = Plan(off, paints, near, spots, high.toFloat(), f.cuts.rim.max() + most, f.cuts.rim.min() - max(most, 0.3f), ons)
    // small ones: then little is laid that is not shown
    tiles(SphereChart.N, SphereChart.N, 188, 188) { x0, y0, x1, y1 -> chartTile(f, plan, level, out, on, x0, y0, x1, y1) }
  }

  /**
   * What all tiles of the chart share. [off]: the offsets; [paints]: which photos are shown; [near]: who calms them; [spots]: of [spots]; [high]: no photo above this;
   * [over], [below]: above the one there is only the level turn's picture, under the other none of it.
   */
  private class Plan(
    val off: Array<Mat?>, val paints: BooleanArray, val near: Array<IntArray>, val spots: Array<BooleanArray>, val high: Float, val over: Float, val below: Float,
    val ons: Array<ByteArray>,
  ) {
    /** Whether photo [k] shows this px of the chart (as [where] tells it: all four places of the small map round it). */
    fun sees(k: Int, x: Int, y: Int): Boolean {
      if (k < 0 || k >= paints.size || !paints[k]) return false
      val n = SphereChart.SMALL
      val i = (x - 2) shr 2
      val j = (y - 2) shr 2
      if (i < 0 || j < 0 || i > n - 2 || j > n - 2) return false
      val a = ons[k]
      val o = j * n + i
      return a[o].toInt() != 0 && a[o + 1].toInt() != 0 && a[o + n].toInt() != 0 && a[o + n + 1].toInt() != 0
    }

    /** Of all that are painted and show it, the one that looked most that way; -1 = nobody. */
    fun other(bears: DoubleArray, rel: Float, x: Int, y: Int): Byte {
      var best = -1
      var least = Float.MAX_VALUE
      for (k in paints.indices) if (paints[k]) {
        val d = abs(PanoMath.wrap(bears[k] - rel)).toFloat()
        if (d < least && sees(k, x, y)) { least = d; best = k }
      }
      return best.toByte()
    }
  }

  /** Places of the sheet that a photo shows near its mirror spot. All others need not be asked how near. */
  private fun spots(m: SphereMap, on: ByteArray, glare: Mat): BooleanArray {
    val n = SphereChart.SMALL
    val w = glare.cols()
    val h = glare.rows()
    val g = FloatArray(w * h).also { glare.get(0, 0, it) }
    val row = FloatArray(2 * n)
    val out = BooleanArray(SHEET * SHEET)
    for (y in 0 until SHEET) {
      m.at.get(2 * y, 0, row)
      for (x in 0 until SHEET) if (on[(2 * y) * n + 2 * x].toInt() != 0) {
        val i = (row[4 * x] / 4).toInt().coerceIn(0, w - 1)
        val j = (row[4 * x + 1] / 4).toInt().coerceIn(0, h - 1)
        out[y * SHEET + x] = g[j * w + i] < 9
      }
    }
    return out
  }

  private fun chartTile(
    f: Floor, plan: Plan, level: SphereBand, out: Mat, on: Mat, x0: Int, y0: Int, x1: Int, y1: Int,
  ) = Bag().use { b ->
    // with a margin, for all that looks round about
    val ax = max(0, x0 - RIM)
    val ay = max(0, y0 - RIM)
    val aw = min(SphereChart.N, x1 + RIM) - ax
    val ah = min(SphereChart.N, y1 + RIM) - ay
    val rels = FloatArray(aw * ah)
    val els = FloatArray(aw * ah)
    // whose place it is: where two share one between them, the one with more
    val whose = ByteArray(aw * ah)
    val there = BooleanArray(plan.paints.size)
    val sheet = f.cuts.under
    val four = ByteArray(4)
    val much = FloatArray(4)
    for (y in 0 until ah) for (x in 0 until aw) {
      val k = y * aw + x
      val dx = (x + ax + 0.5f) - SphereChart.C.toFloat()
      val dy = SphereChart.C.toFloat() - (y + ay + 0.5f)
      val el = sqrt(dx * dx + dy * dy) / SphereChart.PPD - 90
      val rel = turn(dx, dy)
      rels[k] = rel
      els[k] = el
      if (el > plan.high) { whose[k] = SphereCompose.BAND.toByte(); continue }
      val u = rel * PS - 0.5f
      val v = ((SphereCompose.PT.toFloat() - el) * PS - 0.5f).coerceIn(0f, PH - 1f)
      val i = floor(u).toInt()
      val j = min(v.toInt(), PH - 2)
      val s = u - i
      val t = v - j
      val i0 = (i + PW) % PW
      val i1 = (i0 + 1) % PW
      four[0] = sheet[j * PW + i0]; four[1] = sheet[j * PW + i1]; four[2] = sheet[(j + 1) * PW + i0]; four[3] = sheet[(j + 1) * PW + i1]
      much[0] = (1 - s) * (1 - t); much[1] = s * (1 - t); much[2] = (1 - s) * t; much[3] = s * t
      var c: Byte = -1
      if (four[0] == four[1] && four[0] == four[2] && four[0] == four[3]) c = four[0] else for (e in 0..3) {
        var g = 0f
        for (q in 0..3) if (four[q] == four[e]) g += much[q]
        if (g >= 0.5f) { c = four[e]; break }
      }
      if (el < LOW_DOWN && !plan.sees(c.toInt(), x + ax, y + ay)) c = plan.other(f.bears, rel, x + ax, y + ay)
      whose[k] = c
      if (c >= 0 && c < there.size) there[c.toInt()] = true
    }
    val w = x1 - x0
    val h = y1 - y0
    val inner = Rect(x0 - ax, y0 - ay, w, h)
    // Y, Cr, Cb each for itself, and how much of it there is
    val sum = List(3) { b.add(Mat.zeros(h, w, CvType.CV_32F)) }
    val part = b.add(Mat.zeros(h, w, CvType.CV_32F))
    val owner = b.add(Mat(ah, aw, CvType.CV_8UC1))
    owner.put(0, 0, whose)
    for (k in there.indices) if (there[k] && plan.paints[k]) Bag().use { g ->
      check()
      // shown softly past its end
      val mine = g.mat()
      Core.compare(owner, Scalar(k.toDouble()), mine, Core.CMP_EQ)
      mine.convertTo(mine, CvType.CV_32F, 1 / 255.0)
      Imgproc.GaussianBlur(mine, mine, Size(0.0, 0.0), SOFT * SphereChart.PPD)
      val some = g.mat()
      Core.compare(g.add(mine.submat(inner)), Scalar(0.0), some, Core.CMP_GT)
      val r = Imgproc.boundingRect(some)
      if (r.width == 0) return@use
      val bx = max(0, x0 + r.x - RIM)
      val by = max(0, y0 + r.y - RIM)
      val bw = min(SphereChart.N, x0 + r.x + r.width + RIM) - bx
      val bh = min(SphereChart.N, y0 + r.y + r.height + RIM) - by
      val ok = fused(f, plan, k, bx, by, bw, bh, g) ?: return@use
      val at = Rect(x0 + r.x - bx, y0 + r.y - by, r.width, r.height)
      val much = g.add(g.add(mine.submat(Rect(inner.x + r.x, inner.y + r.y, r.width, r.height))).clone())
      Core.bitwise_not(ok.on, some)
      much.fill(NOTHING, g.add(some.submat(at)))
      val own = ok.planes.map { g.add(it.submat(at)) }
      plan.off[k]?.let { m ->
        // the offsets' sheet is 8 times smaller
        val way = g.add(Mat(2, 3, CvType.CV_64F))
        way.put(0, 0, 0.125, 0.0, (x0 + r.x + 0.5) / 8 - 0.5, 0.0, 0.125, (y0 + r.y + 0.5) / 8 - 0.5)
        val add = g.mat()
        Imgproc.warpAffine(m, add, way, r.size(), Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE)
        val one = g.mat()
        Core.extractChannel(add, one, 0)
        Core.exp(one, one)
        Core.add(own[0], Scalar(0.03), own[0])
        Core.multiply(own[0], one, own[0])
        Core.add(own[0], Scalar(-0.03), own[0])
        for (e in 1..2) { Core.extractChannel(add, one, e); Core.add(own[e], one, own[e]) }
      }
      for (e in 0..2) {
        numbers(own[e], some, much, NOTHING)
        Imgproc.accumulateProduct(own[e], much, g.add(sum[e].submat(r)))
      }
      val all = g.add(part.submat(r))
      Core.add(all, much, all)
    }
    // the level turn's picture over it, down to the cut
    val rim = f.cuts.rim
    val soft = f.cuts.soft
    val top = FloatArray(w * h)
    val parts = FloatArray(w * h).also { part.get(0, 0, it) }
    var any = false
    for (y in 0 until h) for (x in 0 until w) {
      val q = (y + y0 - ay) * aw + x + x0 - ax
      if (els[q] <= plan.below) continue
      if (els[q] > plan.over) { top[y * w + x] = 1f; any = true; continue }
      val u = rels[q] * PS - 0.5f
      val i = floor(u).toInt()
      val s = u - i
      val i0 = (i + PW) % PW
      val i1 = (i0 + 1) % PW
      val e = rim[i0] * (1 - s) + rim[i1] * s
      val a = if (parts[y * w + x] > 0.4f) smooth((els[q] - e) / (4 * (soft[i0] * (1 - s) + soft[i1] * s)) + 0.5f) else if (els[q] > e - 0.3f) 1f else 0f
      top[y * w + x] = a
      if (a > 0) any = true
    }
    val one = b.mat()
    Core.max(part, Scalar(1e-3), one)
    for (m in sum) Core.divide(m, one, m)
    if (any) {
      val s = level.perDeg.toFloat()
      val rows = level.rgb.rows()
      val places = FloatArray(2 * w * h)
      for (y in 0 until h) for (x in 0 until w) {
        val q = (y + y0 - ay) * aw + x + x0 - ax
        val v = (level.top.toFloat() - els[q]) * s - 0.5f
        places[2 * (y * w + x)] = rels[q] * s - 0.5f
        places[2 * (y * w + x) + 1] = v.coerceIn(0f, rows - 1f) // only round the room it goes on at the other end
        if (v < -0.5f || v > rows - 0.5f) top[y * w + x] = 0f
      }
      val at = b.add(Mat(h, w, CvType.CV_32FC2))
      at.put(0, 0, places)
      val over = b.add(Mat(h, w, CvType.CV_32F))
      over.put(0, 0, top)
      val none = b.mat()
      val got = b.mat()
      Imgproc.remap(level.seen, got, at, none, Imgproc.INTER_NEAREST, Core.BORDER_WRAP)
      Core.compare(got, Scalar(0.0), got, Core.CMP_EQ)
      over.fill(NOTHING, got)
      Imgproc.remap(level.rgb, got, at, none, Imgproc.INTER_LINEAR, Core.BORDER_WRAP)
      val c = b.add(SphereLight.ycc(got))
      val under = b.mat()
      less(over, under)
      for (e in 0..2) {
        Core.multiply(sum[e], under, sum[e])
        Core.extractChannel(c, one, e)
        Imgproc.accumulateProduct(one, over, sum[e])
      }
      Core.max(part, over, part)
    }
    val ons = b.mat()
    Core.compare(part, Scalar(0.4f.toDouble()), ons, Core.CMP_GT)
    // one px that is no number would spread over the whole room
    val not = b.mat()
    for (m in sum) numbers(m, not, m, NOTHING, ons)
    Core.min(ons, Scalar(1.0), b.add(on.submat(y0, y1, x0, x1)))
    val all = b.mat()
    Core.merge(sum, all)
    Fine.of(all, b.add(out.submat(y0, y1, x0, x1)))
  }

  /** Where [m] is no number, [to] gets [value] (and [also] 0). [not]: of the same size, gets used up. */
  private fun numbers(m: Mat, not: Mat, to: Mat, value: Scalar, also: Mat? = null) {
    if (Core.checkRange(m)) return
    Core.inRange(m, Scalar(-1e9), Scalar(1e9), not)
    Core.bitwise_not(not, not)
    to.fill(value, not)
    also?.fill(value, not)
  }

  /** Y, Cr, Cb of a part of the chart, and where it can be shown at all (0 or 255). */
  private class Fused(val planes: List<Mat>, val on: Mat)

  /**
   * Photo [k] on a part of the chart, calmer where others near it show the very same thing, and without the torch's mirror spot. Y Cr Cb, and where it can be shown at
   * all; null = nowhere. Everything belongs to [b].
   */
  private fun fused(f: Floor, plan: Plan, k: Int, x0: Int, y0: Int, w: Int, h: Int, b: Bag): Fused? {
    val five = b.add(Mat.ones(5, 5, CvType.CV_8U))
    val at = b.mat()
    val ok = b.mat()
    if (where(f.maps[k], at, ok, x0, y0, w, h) == 0) return null
    val laid = b.mat()
    val im = b.mat()
    val one = b.mat()
    val two = b.mat()
    val none = b.mat()
    val not = b.mat()
    /** The photo there, each of the three for itself; also a blur of it, and its fine drawing. */
    fun lay(k: Int, planes: List<Mat>, low: Mat, fine: Mat) {
      Imgproc.remap(f.shelf.pic(k), laid, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
      Fine.floats(laid, im)
      Imgproc.blur(im, low, Size(9.0, 9.0))
      for (e in 0..2) Core.extractChannel(im, planes[e], e)
      Imgproc.GaussianBlur(planes[0], fine, Size(0.0, 0.0), 1.2)
      Core.extractChannel(low, one, 0)
      Core.subtract(fine, one, fine)
    }
    /** 0 at the photo's mirror spot, 1 away from it: into [g]. False = 1 everywhere here. [at] is used up. */
    fun away(k: Int, g: Mat): Boolean {
      val near = plan.spots[k]
      val u = max(0, x0 / 8 - 1)..min(SHEET - 1, (x0 + w) / 8 + 1)
      if ((max(0, y0 / 8 - 1)..min(SHEET - 1, (y0 + h) / 8 + 1)).none { y -> u.any { near[y * SHEET + it] } }) return false
      // a quarter as wide: the middle of its first pixel is 0 too
      at.convertTo(at, -1, 0.25)
      Core.add(at, Scalar.all(0.125 - 0.5), at)
      Imgproc.remap(f.shelf.glare(k), g, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
      smooth(g, 1 / 6.0, -0.2, one)
      return true
    }
    val round = Size(13.0, 13.0)
    fun around(p: Mat, q: Mat, o: Mat) { Core.multiply(p, q, o); Imgproc.blur(o, o, round) }

    val low = b.mat()
    val fine = b.mat()
    val sum = List(3) { b.mat() }
    lay(k, sum, low, fine)
    val own = b.mat()
    val spot = away(k, own)
    val va = b.mat()
    around(fine, fine, va)
    // a running sum can end a hair under 0
    Core.max(va, NOTHING, va)
    Core.compare(sum[0], Scalar(Fine.NONE.toDouble()), not, Core.CMP_LT)
    ok.fill(NOTHING, not)
    val part = b.mat()
    if (spot) {
      Core.add(own, Scalar(0.0005), part)
      for (m in sum) Core.multiply(m, part, m)
      less(own, own)
    } else {
      part.create(h, w, CvType.CV_32F)
      part.fill(Scalar(1.0005))
      for (m in sum) m.convertTo(m, -1, 1.0005)
    }
    val c = List(3) { b.mat() }
    val lower = b.mat()
    val finer = b.mat()
    val there = b.mat()
    val vb = b.mat()
    val ab = b.mat()
    val same = b.mat()
    val off = b.mat()
    val all = b.add(Mat(1, 3, CvType.CV_32FC1, Scalar(1.0)))
    for (j in plan.near[k]) {
      check()
      val sees = where(f.maps[j], at, there, x0, y0, w, h)
      if (sees == 0) continue
      Core.min(there, ok, not)
      if (Core.countNonZero(not) == 0) continue
      lay(j, c, lower, finer)
      around(finer, finer, vb)
      Core.max(vb, NOTHING, vb)
      around(fine, finer, ab)
      Core.absdiff(lower, low, lower)
      Core.transform(lower, one, all)
      Imgproc.dilate(one, same, five)
      if (sees == 1) Imgproc.erode(there, there, b.add(Mat.ones(9, 9, CvType.CV_8U)))
      Core.compare(c[0], Scalar(Fine.NONE.toDouble()), not, Core.CMP_LT)
      there.fill(NOTHING, not)
      // how alike they are: exp(-(apart / 0.035)^2)
      Core.multiply(same, same, same, -1 / (0.035 * 0.035))
      Core.exp(same, same)
      // a thin line in both must lie in the same place: 1 - drawn x how little the drawing is the same
      Core.multiply(va, vb, one)
      Core.add(one, Scalar(1e-9), one)
      Core.sqrt(one, one)
      Core.divide(ab, one, one, -1 / 0.3)
      Core.add(one, Scalar(0.8 / 0.3), one)
      within(one)
      Core.max(va, vb, two)
      Core.sqrt(two, two)
      two.convertTo(two, -1, 1 / 0.004, -1.0)
      within(two)
      Core.multiply(one, two, one)
      less(one, one)
      Core.multiply(same, one, same)
      // near its own mirror spot whatever the others show is better
      if (spot) Core.max(same, own, same)
      if (away(j, off)) Core.multiply(same, off, same)
      Core.compare(there, NOTHING, not, Core.CMP_EQ)
      same.fill(NOTHING, not)
      Core.add(part, same, part)
      for (e in 0..2) Imgproc.accumulateProduct(c[e], same, sum[e])
    }
    for (m in sum) Core.divide(m, part, m)
    Core.compare(part, Scalar(0.004), not, Core.CMP_GT)
    Core.compare(ok, NOTHING, ok, Core.CMP_NE)
    Core.min(ok, not, ok)
    return Fused(sum, ok)
  }

  /** Where a part of the chart lies in a photo ([at]), and whether it does ([ok], 0 or not). Gives 0 = nowhere, 2 = everywhere. */
  private fun where(m: SphereMap, at: Mat, ok: Mat, x0: Int, y0: Int, w: Int, h: Int): Int = Bag().use { b ->
    val less = SphereChart.LOW
    val s = 1.0 / less
    // only that part of the small map
    val i0 = max(0, x0 / less - 2)
    val j0 = max(0, y0 / less - 2)
    val r = Rect(i0, j0, min(SphereChart.SMALL, (x0 + w) / less + 3) - i0, min(SphereChart.SMALL, (y0 + h) / less + 3) - j0)
    val on = b.add(m.on.submat(r))
    val many = Core.countNonZero(on)
    if (many == 0) return@use 0
    val part = b.add(m.at.submat(r))
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    way.put(0, 0, s, 0.0, (x0 + 0.5) * s - 0.5 - i0, 0.0, s, (y0 + 0.5) * s - 0.5 - j0)
    val size = Size(w.toDouble(), h.toDouble())
    val how = Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP
    Imgproc.warpAffine(part, at, way, size, how, Core.BORDER_REPLICATE)
    // at the end of the chart nothing is
    if (many == r.width * r.height && x0 >= less && y0 >= less && x0 + w <= SphereChart.N - less && y0 + h <= SphereChart.N - less) {
      ok.create(h, w, CvType.CV_8UC1)
      ok.fill(Scalar(255.0))
      return@use 2
    }
    val f = b.mat()
    val g = b.mat()
    on.convertTo(f, CvType.CV_32F)
    Imgproc.warpAffine(f, g, way, size, how)
    Core.compare(g, Scalar(0.99), ok, Core.CMP_GT)
    1
  }

  // ---- what nobody saw

  /** Where the chart shows nothing it goes on softly, made four times smaller. */
  private fun close(chart: Mat, on: Mat) {
    val n = SphereChart.SMALL
    val less = SphereChart.LOW
    val v = FloatArray(n * n * 3)
    val part = FloatArray(n * n)
    /** 47 rows of the small chart, the same on the chart itself, and where nothing is there */
    fun strips(job: (Int, Mat, Mat, Bag) -> Unit) = crew.each(n / 47) { t ->
      check()
      Bag().use { b ->
        val not = b.mat()
        Core.compare(b.add(on.rowRange(t * 47 * less, (t + 1) * 47 * less)), NOTHING, not, Core.CMP_EQ)
        job(t * 47, b.add(chart.rowRange(t * 47 * less, (t + 1) * 47 * less)), not, b)
      }
    }
    strips { j, c, not, b ->
      val m = b.mat()
      Fine.floats(c, m)
      m.fill(NOTHING, not)
      Imgproc.resize(m, m, Size(n.toDouble(), 47.0), 0.0, 0.0, Imgproc.INTER_AREA)
      // how much of each place is there
      not.convertTo(not, CvType.CV_32F, -1 / 255.0, 1.0)
      Imgproc.resize(not, not, m.size(), 0.0, 0.0, Imgproc.INTER_AREA)
      val row = FloatArray(3 * n * 47).also { m.get(0, 0, it) }
      val ons = FloatArray(n * 47).also { not.get(0, 0, it) }
      for (o in ons.indices) if (ons[o] > 0) for (e in 0..2) row[3 * o + e] /= ons[o]
      row.copyInto(v, 3 * j * n)
      ons.copyInto(part, j * n)
    }
    onwards(v, part, n, n, 0.02f)
    Bag().use { a ->
      val all = a.add(Mat(n, n, CvType.CV_32FC3))
      all.put(0, 0, v)
      strips { j, c, not, b ->
        if (Core.countNonZero(not) == 0) return@strips
        val way = b.add(Mat(2, 3, CvType.CV_64F))
        way.put(0, 0, 1.0 / less, 0.0, 0.5 / less - 0.5, 0.0, 1.0 / less, j + 0.5 / less - 0.5)
        val m = b.mat()
        Imgproc.warpAffine(all, m, way, c.size(), Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE)
        b.add(Fine.of(m)).copyTo(c, not)
      }
    }
  }

  /**
   * What nobody saw below the feet gets the floor's own colour, in the hole's own shape: the light goes on evenly from the floor round about, with the photos' own fine
   * grain, and the edge is narrow. No lines and no things are made up. What stands beside the hole (a bed, a mat, a leg of a table) gives it no colour.
   * Gives how many degrees it reaches (a round patch that is just as large), and how far its furthest corner is.
   */
  private fun feet(chart: Mat, on: Mat): Pair<Double, Double> = Bag().use { b ->
    val half = FEET * SphereChart.PPD
    val n = 2 * half
    val from = SphereChart.N / 2 - half
    val box = Rect(from, from, n, n)
    // the hole: all that is not seen and hangs together with what is near straight down
    val hole = b.mat()
    Core.compare(b.add(on.submat(box)), NOTHING, hole, Core.CMP_EQ)
    val round = b.add(Mat.zeros(n, n, CvType.CV_8UC1))
    val middle = Point(half.toDouble(), half.toDouble())
    Imgproc.circle(round, middle, half - 2, Scalar(255.0), -1)
    Core.min(hole, round, hole)
    val parts = b.mat()
    val many = Imgproc.connectedComponents(hole, parts, 8, CvType.CV_16U)
    if (many < 2) return@use 0.0 to 0.0
    val near = BooleanArray(many)
    val names = ShortArray(n)
    val mine = ByteArray(n)
    fun far(x: Int, y: Int) = hypot(x + 0.5f - half, y + 0.5f - half) / SphereChart.PPD
    for (y in 0 until n) {
      parts.get(y, 0, names)
      for (x in 0 until n) { val k = names[x].toInt() and 0xffff; if (k > 0 && !near[k] && far(x, y) < HOLE) near[k] = true }
    }
    var count = 0
    var furthest = 0f
    for (y in 0 until n) {
      parts.get(y, 0, names)
      for (x in 0 until n) {
        val k = names[x].toInt() and 0xffff
        val here = k > 0 && near[k]
        mine[x] = if (here) 0 else -1
        if (here) { count++; furthest = max(furthest, far(x, y)) }
      }
      hole.put(y, 0, mine)
    }
    if (count == 0) return@use 0.0 to 0.0
    check()
    // from here on: how far each seen place is from the hole, degrees
    val away = b.mat()
    Imgproc.distanceTransform(hole, away, Imgproc.DIST_L2, 5)
    away.convertTo(away, -1, 1.0 / SphereChart.PPD)

    // all four times smaller: ln of Y, and the colours for each part of light
    val less = 4
    val m = n / less
    val v = FloatArray(m * m * 3)
    val seen = FloatArray(m * m)
    val row = ShortArray(3 * n)
    val ons = ByteArray(n)
    for (y in 0 until n) {
      chart.get(y + from, from, row)
      on.get(y + from, from, ons)
      for (x in 0 until n) if (ons[x].toInt() != 0) {
        val o = y / less * m + x / less
        seen[o] += 1f / (less * less)
        for (e in 0..2) v[3 * o + e] += Fine.value(row[3 * x + e]) / (less * less)
      }
    }
    val small = b.mat()
    Imgproc.resize(away, small, Size(m.toDouble(), m.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
    val gap = FloatArray(m * m).also { small.get(0, 0, it) }
    for (o in seen.indices) if (seen[o] > 0.5f) {
      val l = max(v[3 * o] / seen[o], 0.01f)
      v[3 * o + 1] = (v[3 * o + 1] / seen[o] - 0.5f) / l
      v[3 * o + 2] = (v[3 * o + 2] / seen[o] - 0.5f) / l
      v[3 * o] = ln(l)
    } else for (e in 0..2) v[3 * o + e] = 0f
    val floor = ground(v, seen, gap, m)
    check()

    // the light round the hole, calm, and evenly on into it
    val part = b.add(Mat(m, m, CvType.CV_32FC1))
    part.put(0, 0, floor)
    val sum = b.add(Mat(m, m, CvType.CV_32FC3))
    sum.put(0, 0, FloatArray(v.size) { v[it] * floor[it / 3] })
    Imgproc.GaussianBlur(part, part, Size(0.0, 0.0), 0.7 * SphereChart.PPD / less)
    Imgproc.GaussianBlur(sum, sum, Size(0.0, 0.0), 0.7 * SphereChart.PPD / less)
    val much = FloatArray(m * m).also { part.get(0, 0, it) }
    val tone = FloatArray(m * m * 3).also { sum.get(0, 0, it) }
    // a photo is not as bright as it should be in its last degrees (the lens, the mirrored torch): there the light goes on as it is further out
    var known = FloatArray(m * m) { if (floor[it] > 0 && much[it] > 0.05f && gap[it] > LAST) 1f else 0f }
    if (known.count { it > 0 } < 200) known = FloatArray(m * m) { if (floor[it] > 0 && much[it] > 0.05f) 1f else 0f }
    val size = sqrt(count / PI) / SphereChart.PPD to furthest.toDouble()
    if (known.none { it > 0 }) return@use size // no floor to go on from: the soft tone of [close] stays
    val own = FloatArray(v.size) { if (much[it / 3] > 0.05f) tone[it] / much[it / 3] else Float.NaN }
    for (o in known.indices) if (known[o] > 0) for (e in 0..2) tone[3 * o + e] = own[3 * o + e]
    onwards(tone, known, m, m, 0f)
    crew.each(3) { e -> even(tone, known, m, e) }
    // how much the floor's light is off there, less and less further out: what the photo draws stays
    val sure = FloatArray(m * m) { if (floor[it] > 0 && known[it] == 0f && !own[3 * it].isNaN()) 1f else 0f }
    val off = FloatArray(v.size) {
      val most = if (it % 3 == 0) 0.2f else 0.03f
      if (sure[it / 3] == 0f) 0f else (tone[it] - own[it]).coerceIn(-most, most)
    }
    for (o in seen.indices) {
      val l = exp(tone[3 * o])
      tone[3 * o] = l
      tone[3 * o + 1] = tone[3 * o + 1] * l + 0.5f
      tone[3 * o + 2] = tone[3 * o + 2] * l + 0.5f
    }

    // onto the chart, only where the hole and its edge are
    val some = b.mat()
    Core.compare(away, Scalar(LAST * 1.5), some, Core.CMP_LT)
    val r = Imgproc.boundingRect(some)
    val low = b.add(Mat(m, m, CvType.CV_32FC3))
    low.put(0, 0, tone)
    val add = b.add(Mat(m, m, CvType.CV_32FC3))
    add.put(0, 0, off)
    part.put(0, 0, sure)
    Imgproc.GaussianBlur(add, add, Size(0.0, 0.0), 1.5)
    Imgproc.GaussianBlur(part, part, Size(0.0, 0.0), 1.5)
    part.get(0, 0, much)
    add.get(0, 0, off)
    for (o in much.indices) {
      // and nothing at the end of what is looked at here, or there would be a step
      val end = smooth((FEET - far(o % m * less + less / 2, o / m * less + less / 2)) * 2 / LAST_FEET)
      val g = if (much[o] > 0.05f) (1 - smooth(gap[o] / LAST - 0.25f)) / much[o] * end else 0f
      for (e in 0..2) off[3 * o + e] *= g
    }
    add.put(0, 0, off)
    // how wide the edge may be: narrow at a thing, else its colour would run into the floor
    val wide = b.add(Mat(m, m, CvType.CV_32FC1))
    wide.put(0, 0, FloatArray(m * m) { if (seen[it] > 0.5f && floor[it] == 0f) 0f else 1f })
    val five = b.add(Mat.ones(5, 5, CvType.CV_8U))
    Imgproc.erode(wide, wide, five)
    Imgproc.blur(wide, wide, Size(3.0, 3.0))
    val grain = grain(chart, floor, gap, m, less, from, r, b)
    val fresh = Array(3) { FloatArray(r.width) }
    val whole = FloatArray(3 * r.width)
    val gaps = FloatArray(r.width)
    val width = FloatArray(r.width)
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    way.put(0, 0, 1.0 / less, 0.0, (r.x + 0.5) / less - 0.5, 0.0, 1.0 / less, (r.y + 0.5) / less - 0.5)
    val how = Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP
    val lows = b.mat()
    Imgproc.warpAffine(low, lows, way, r.size(), how, Core.BORDER_REPLICATE)
    val adds = b.mat()
    Imgproc.warpAffine(add, adds, way, r.size(), how, Core.BORDER_REPLICATE)
    val more = FloatArray(3 * r.width)
    val wides = b.mat()
    Imgproc.warpAffine(wide, wides, way, r.size(), how, Core.BORDER_REPLICATE)
    val line = ShortArray(3 * r.width)
    for (y in 0 until r.height) {
      away.get(y + r.y, r.x, gaps)
      lows.get(y, 0, whole)
      wides.get(y, 0, width)
      adds.get(y, 0, more)
      grain?.let { g -> for (e in 0..2) g[e].get(y, 0, fresh[e]) }
      chart.get(y + r.y + from, r.x + from, line)
      for (x in 0 until r.width) {
        var t = smooth(gaps[x] / (EDGE_HARD + (EDGE_SOFT - EDGE_HARD) * width[x]))
        if (t > 0 && more[3 * x] * more[3 * x] + more[3 * x + 1] * more[3 * x + 1] + more[3 * x + 2] * more[3 * x + 2] > 1e-8f) {
          val was = Fine.value(line[3 * x])
          val now = was * exp(more[3 * x])
          line[3 * x] = Fine.of(now)
          // and the coloured specks there are calmer: the floor has one colour
          val calm = 0.6f * (1 - smooth(gaps[x] / LAST)) * width[x]
          for (e in 1..2) {
            val c = 0.5f + (Fine.value(line[3 * x + e]) - 0.5f) * now / max(was, 0.01f) + more[3 * x + e] * now
            line[3 * x + e] = Fine.of(c + (whole[3 * x + e] - c) * calm)
          }
        }
        if (t >= 1) continue
        // a hole that goes on past what is looked at here: the soft tone of [close] takes over evenly, not with a step
        t = max(t, 1 - smooth((FEET - far(x + r.x, y + r.y)) / LAST_FEET))
        if (t >= 1) continue
        // two halves of grain are calmer than one whole: so it gets more in between
        val g = sqrt(1 - t * t)
        for (e in 0..2) line[3 * x + e] = Fine.of(Fine.value(line[3 * x + e]) * t + whole[3 * x + e] * (1 - t) + fresh[e][x] * g)
      }
      chart.put(y + r.y + from, r.x + from, line)
    }
    size
  }

  /**
   * Which places round the hole are the floor (1) and which something else (0): the light and colour that most of the rim has, and what changes from there only as slowly
   * as light does. [v]: ln Y, and both colours for each part of light, [m] wide. [gap]: degrees from the hole.
   */
  private fun ground(v: FloatArray, seen: FloatArray, gap: FloatArray, m: Int): FloatArray {
    val rim = seen.indices.filter { seen[it] > 0.9f && gap[it] > 0.3f && gap[it] < RIM_WIDE }.toIntArray()
    val out = FloatArray(m * m)
    if (rim.size < 50) { for (o in seen.indices) if (seen[o] > 0.9f) out[o] = 1f; return out }
    fun apart(o: Int, c: FloatArray): Float {
      val l = (v[3 * o] - c[0]) / 0.25f
      val r = (v[3 * o + 1] - c[1]) / 0.05f
      val u = (v[3 * o + 2] - c[2]) / 0.05f
      return l * l + r * r + u * u
    }
    // the colour that most have
    val step = max(1, rim.size / 1500)
    var best = 0f
    val colour = FloatArray(3)
    for (i in 0 until 160) {
      val o = rim[(i.toLong() * rim.size / 160).toInt()]
      val c = floatArrayOf(v[3 * o], v[3 * o + 1], v[3 * o + 2])
      var like = 0f
      for (k in rim.indices step step) like += exp(-apart(rim[k], c)) / (1 + 0.3f * gap[rim[k]])
      if (like > best) { best = like; c.copyInto(colour) }
    }
    // and how it changes from side to side: a gentle bow, which things that don't fit have no say in
    val bows = Array(3) { e -> doubleArrayOf(colour[e].toDouble(), 0.0, 0.0, 0.0, 0.0, 0.0) }
    val p = DoubleArray(6)
    fun place(o: Int) {
      val x = (o % m + 0.5) / m * 2 - 1
      val y = (o / m + 0.5) / m * 2 - 1
      p[0] = 1.0; p[1] = x; p[2] = y; p[3] = x * x; p[4] = x * y; p[5] = y * y
    }
    val c = FloatArray(3)
    fun fits(o: Int): Float {
      place(o)
      for (e in 0..2) { var s = 0.0; for (i in 0..5) s += bows[e][i] * p[i]; c[e] = s.toFloat() }
      return apart(o, c)
    }
    repeat(6) { turn ->
      val a = Array(6) { DoubleArray(9) }
      for (k in rim.indices step step) {
        val g = exp(-fits(rim[k]).toDouble() * if (turn < 2) 1.0 else 2.0)
        for (i in 0..5) {
          for (j in 0..5) a[i][j] += g * p[i] * p[j]
          for (e in 0..2) a[i][6 + e] += g * p[i] * v[3 * rim[k] + e]
        }
      }
      // rather flat than bowed
      for (i in 0..5) a[i][i] += rim.size / step * (if (i == 0) 1e-6 else if (i < 3) 0.002 else 0.01)
      solve(a)
      for (e in 0..2) for (i in 0..5) bows[e][i] = a[i][6 + e]
    }
    for (o in seen.indices) if (seen[o] > 0.5f && gap[o] < RIM_WIDE && fits(o) < 2.2f) out[o] = 1f
    return out
  }

  /** Six numbers from six lines, for three right sides at once: they are in the last three columns afterwards. */
  private fun solve(a: Array<DoubleArray>) {
    val n = a.size
    for (i in 0 until n) {
      val p = (i until n).maxByOrNull { abs(a[it][i]) }!!
      val t = a[i]; a[i] = a[p]; a[p] = t
      val d = a[i][i]
      if (abs(d) < 1e-12) continue
      for (k in i until a[i].size) a[i][k] /= d
      for (j in 0 until n) if (j != i) { val f = a[j][i]; if (f != 0.0) for (k in i until a[i].size) a[j][k] -= f * a[i][k] }
    }
  }

  /** Number [e] of each place becomes the middle of its four neighbours, where nothing is [known]: no bows and no steps where it begins. */
  private fun even(v: FloatArray, known: FloatArray, m: Int, e: Int) {
    val free = (0 until m * m).filter { val x = it % m; val y = it / m; known[it] == 0f && x > 0 && y > 0 && x < m - 1 && y < m - 1 }.toIntArray()
    repeat(150) {
      for (o in free) {
        val i = 3 * o + e
        v[i] += 1.85f * ((v[i - 3] + v[i + 3] + v[i - 3 * m] + v[i + 3 * m]) / 4 - v[i])
      }
    }
  }

  /**
   * The photos' own fine grain for part [r] of the hole: noise as strong and as coarse as on the floor beside it (how strong each fineness is there, but not what is
   * drawn). Y, Cr, Cb; null = no clean floor to learn it from. Belongs to [b].
   */
  private fun grain(chart: Mat, floor: FloatArray, gap: FloatArray, m: Int, less: Int, from: Int, r: Rect, b: Bag): List<Mat>? {
    val s = GRAIN / less
    // places where all is floor, the calmest of them: no tile lines and no crumbs
    val spots = ArrayList<Pair<Int, Double>>()
    val pic = b.mat()
    val one = b.mat()
    val mean = MatOfDouble()
    val dev = MatOfDouble()
    try {
      for (y in 0..m - s step s / 2) for (x in 0..m - s step s / 2) {
        if (gap[(y + s / 2) * m + x + s / 2] > 5) continue
        if ((0 until s * s).any { floor[(y + it / s) * m + x + it % s] == 0f }) continue
        Core.extractChannel(b.add(chart.submat(from + y * less, from + (y + s) * less, from + x * less, from + (x + s) * less)), one, 0)
        Core.meanStdDev(one, mean, dev)
        spots.add(y * m + x to dev.toArray()[0])
      }
    } finally { mean.release(); dev.release() }
    if (spots.size < 3) return null
    spots.sortBy { it.second }
    val use = spots.subList(spots.size / 8, max(spots.size / 8 + 3, spots.size / 2).coerceAtMost(spots.size)).let { l -> l.filterIndexed { i, _ -> i % max(1, l.size / 12) == 0 } }
    val hann = b.mat()
    Imgproc.createHanningWindow(hann, Size(GRAIN.toDouble(), GRAIN.toDouble()), CvType.CV_32F)
    val power = List(3) { b.add(Mat.zeros(GRAIN, GRAIN, CvType.CV_32F)) }
    val f = b.mat()
    val ways = List(2) { b.mat() }
    val piece = FloatArray(GRAIN * GRAIN)
    val window = FloatArray(GRAIN * GRAIN)
    val steps = FloatArray(GRAIN * GRAIN)
    val strong = List(3) { ArrayList<Float>() }
    for ((o, _) in use) {
      val x = from + o % m * less
      val y = from + o / m * less
      Fine.floats(b.add(chart.submat(y, y + GRAIN, x, x + GRAIN)), pic)
      Imgproc.blur(pic, f, Size(17.0, 17.0))
      Core.subtract(pic, f, pic)
      for (e in 0..2) {
        Core.extractChannel(pic, one, e)
        Core.multiply(one, hann, one)
        Core.dft(one, f, Core.DFT_COMPLEX_OUTPUT)
        Core.split(f, ways)
        // the mean of the logarithms: one wild piece does not count for all
        Core.multiply(ways[0], ways[0], ways[0])
        Imgproc.accumulateSquare(ways[1], ways[0])
        Core.max(ways[0], Scalar(1e-12), ways[0])
        Core.log(ways[0], ways[0])
        Core.add(power[e], ways[0], power[e])
        // and how strong it is: the middle of all steps
        one.get(0, 0, piece)
        hann.get(0, 0, window)
        var c = 0
        for (i in piece.indices) if (window[i] > 0.25f) steps[c++] = abs(piece[i] / window[i])
        strong[e].add((1.4826 * SphereCompose.middle(steps, c)).toFloat())
      }
    }
    // the filter that makes just this grain out of even noise
    val out = ArrayList<Mat>()
    val reach = 7
    var seed = 88172645463325252L
    for (e in 0..2) {
      power[e].convertTo(one, -1, 0.5 / use.size)
      Core.exp(one, one)
      Core.merge(listOf(one, b.add(Mat.zeros(GRAIN, GRAIN, CvType.CV_32F))), f)
      Core.idft(f, f, Core.DFT_SCALE or Core.DFT_REAL_OUTPUT)
      val all = FloatArray(GRAIN * GRAIN).also { f.get(0, 0, it) }
      val k = FloatArray((2 * reach + 1) * (2 * reach + 1)) {
        val x = it % (2 * reach + 1) - reach
        val y = it / (2 * reach + 1) - reach
        all[Math.floorMod(y, GRAIN) * GRAIN + Math.floorMod(x, GRAIN)]
      }
      // as strong as it is in the photos
      val by = strong[e].toFloatArray().let { SphereCompose.middle(it, it.size) }.toFloat() / max(sqrt(k.sumOf { (it * it).toDouble() }.toFloat()), 1e-9f)
      for (i in k.indices) k[i] *= by
      val kernel = b.add(Mat(2 * reach + 1, 2 * reach + 1, CvType.CV_32F))
      kernel.put(0, 0, k)
      val noise = b.add(Mat(r.height, r.width, CvType.CV_32F))
      val row = FloatArray(r.width)
      for (y in 0 until r.height) {
        // even noise of strength 1: -1.732 to 1.732
        for (x in row.indices) { seed = seed xor (seed shl 13); seed = seed xor (seed ushr 7); seed = seed xor (seed shl 17); row[x] = (seed.toInt() * 8.0655e-10f) }
        noise.put(y, 0, row)
      }
      Imgproc.filter2D(noise, noise, -1, kernel)
      out.add(noise)
    }
    return out
  }

  // ---- one light for the room

  /** How far inside the band's upper end (without a disc: any end), 0..1 over 5 degrees, 2 px a degree, all round and from +90 down. */
  private fun inside(level: SphereBand, floor: Boolean): FloatArray = Bag().use { b ->
    val pad = level.rgb.cols() / 20
    val wide = b.mat()
    // above it nobody saw anything; below it the disc goes on
    Core.copyMakeBorder(level.seen, wide, 0, 0, pad, pad, Core.BORDER_WRAP)
    Core.copyMakeBorder(wide, wide, 1, 0, 0, 0, Core.BORDER_CONSTANT, Scalar(0.0))
    Core.copyMakeBorder(wide, wide, 0, 1, 0, 0, Core.BORDER_CONSTANT, Scalar(if (floor) 1.0 else 0.0))
    val far = b.mat()
    Imgproc.distanceTransform(wide, far, Imgproc.DIST_L2, 5)
    b.drop(wide)
    val s = level.perDeg
    far.convertTo(far, -1, 1 / (s * 5))
    Imgproc.threshold(far, far, 1.0, 1.0, Imgproc.THRESH_TRUNC)
    val part = b.add(far.submat(1, far.rows() - 1, 0, far.cols()))
    val at = b.add(Mat(H, W, CvType.CV_32FC2))
    at.put(0, 0, FloatArray(W * H * 2) { q ->
      val x = (q / 2 % W + 0.5) / 2
      val y = 90 - (q / 2 / W + 0.5) / 2
      (if (q % 2 == 0) x * s - 0.5 + pad else (level.top - y) * s - 0.5).toFloat()
    })
    val none = b.mat()
    val out = b.mat()
    Imgproc.remap(part, out, at, none, Imgproc.INTER_LINEAR)
    FloatArray(W * H).also { out.get(0, 0, it) }
  }

  /** All on a sheet of the whole sphere, 2 px a degree: [gain] and [colour] = how much brighter, and how much more colour; [tone] (Y Cr Cb) = what goes on where the photos end. */
  private class Light(
    val gain: FloatArray, val colour: FloatArray, val tone: FloatArray,
    /** 0..1: how much of the photo is shown */
    val keep: FloatArray,
    /** without a disc: for each of the 720 columns the elevation at which the picture ends */
    val line: FloatArray?,
  )

  private fun light(level: SphereBand, chart: Mat?, inside: FloatArray): Light = Bag().use { b ->
    // the band 8 times smaller
    val lw = level.rgb.cols() / 8
    val lh = (level.rgb.rows() + 7) / 8
    val less = FloatArray(lw * lh * 3)
    crew.each(lh) { j ->
      val row = FloatArray(lw * 3)
      Bag().use { g ->
        val m = g.mat()
        g.add(level.rgb.submat(j * 8, min(level.rgb.rows(), j * 8 + 8), 0, lw * 8)).convertTo(m, CvType.CV_32F, 1 / 255.0)
        Imgproc.resize(m, m, Size(lw.toDouble(), 1.0), 0.0, 0.0, Imgproc.INTER_AREA)
        m.get(0, 0, row)
      }
      val c = FloatArray(3)
      for (x in 0 until lw) { ycc(row[3 * x], row[3 * x + 1], row[3 * x + 2], c); c.copyInto(less, 3 * (j * lw + x)) }
    }
    check()
    val s = level.perDeg / 8
    val under = chart?.let { c ->
      val at = b.add(Mat(H, W, CvType.CV_32FC2))
      at.put(0, 0, FloatArray(W * H * 2) { q ->
        val a = (q / 2 % W + 0.5) / 2 * RAD
        val r = (180 - (q / 2 / W + 0.5) / 2) * SphereChart.PPD
        (SphereChart.C + (if (q % 2 == 0) r * sin(a) else -r * cos(a)) - 0.5).toFloat()
      })
      val none = b.mat()
      val got = b.mat()
      Imgproc.remap(c, got, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
      Fine.floats(got, got)
      FloatArray(W * H * 3).also { got.get(0, 0, it) }
    }
    var lo = FloatArray(W * H * 3)
    for (y in 0 until H) {
      val el = 90 - (y + 0.5f) / 2
      val t = if (under == null) 1f else smooth((el + 8) / 6)
      val v = ((level.top.toFloat() - el) * s.toFloat() - 0.5f).coerceIn(0f, lh - 1.001f)
      val j = v.toInt()
      val f = v - j
      for (x in 0 until W) {
        val u = (x + 0.5f) / 2 * s.toFloat() - 0.5f
        val i = floor(u).toInt()
        val g = u - i
        val i0 = (i + lw) % lw
        val i1 = (i0 + 1) % lw
        val o = 3 * (y * W + x)
        for (e in 0..2) {
          val a = (less[3 * (j * lw + i0) + e] * (1 - g) + less[3 * (j * lw + i1) + e] * g) * (1 - f) + (less[3 * ((j + 1) * lw + i0) + e] * (1 - g) + less[3 * ((j + 1) * lw + i1) + e] * g) * f
          lo[o + e] = if (t == 1f) a else a * t + under!![o + e] * (1 - t)
        }
      }
    }
    // above the last row that is seen the wall goes on; without a disc also below: an even line round the room, then one calm tone
    lo = above(lo, IntArray(W) { x -> (0 until H / 2).firstOrNull { inside[it * W + x] > 0.25f } ?: (H / 2) }, false)
    var line: FloatArray? = null
    if (chart == null) {
      val end = FloatArray(W) { x -> (H - 1 - ((0 until H / 2 - 1).firstOrNull { inside[(H - 1 - it) * W + x] > 0.1f }?.takeIf { it > 0 } ?: 110)).toFloat() }
      val low = FloatArray(W + 120) { x -> (max(0, x - 12)..min(W + 119, x + 12)).minOf { end[(it - 60 + W) % W] } }
      val m = b.add(Mat(1, W + 120, CvType.CV_32FC1))
      m.put(0, 0, low)
      Imgproc.GaussianBlur(m, m, Size(0.0, 0.0), 8.0)
      m.get(0, 0, low)
      line = FloatArray(W) { 90 - (low[it + 60] + 0.5f) / 2 }
      lo = above(lo, IntArray(W) { (H - 1 - (low[it + 60] + 0.5f)).toInt() }, true)
    }
    check()
    // the light, not the things: bright surfaces tell how much of it there is
    val pad = 120
    val pw = W + 2 * pad
    val sums = b.add(Mat(H, pw, CvType.CV_32FC2))
    val two = FloatArray(2 * pw * H)
    for (y in 0 until H) {
      val c = cos((90 - (y + 0.5) / 2) * RAD).toFloat()
      for (x in 0 until pw) {
        val l = lo[3 * (y * W + (x - pad + W) % W)]
        val m = l.coerceIn(0.03f, 0.6f)
        val g = c * m * m
        two[2 * (y * pw + x)] = ln(max(l, 0.02f)) * g
        two[2 * (y * pw + x) + 1] = g
      }
    }
    sums.put(0, 0, two)
    // on a picture 4 times smaller, as [wideBlur]
    val few = b.mat()
    Imgproc.resize(sums, few, Size(pw / 4.0, H / 4.0), 0.0, 0.0, Imgproc.INTER_AREA)
    Imgproc.GaussianBlur(few, few, Size(0.0, 0.0), 7.5, 7.5, Core.BORDER_REPLICATE)
    Imgproc.resize(few, sums, sums.size(), 0.0, 0.0, Imgproc.INTER_LINEAR)
    sums.get(0, 0, two)
    val gain = FloatArray(W * H)
    val colour = FloatArray(W * H)
    for (y in 0 until H) {
      var mean = 0f
      for (x in 0 until W) {
        val q = 2 * (y * pw + x + pad)
        val g = (0.68f * (ln(0.66f) - two[q] / two[q + 1])).coerceIn(-0.3f, 1.1f)
        gain[y * W + x] = g
        mean += g / W
      }
      // all ways round meet straight down: one value there
      val t = smooth((-(90 - (y + 0.5f) / 2) - 55) / 27)
      for (x in 0 until W) { val g = gain[y * W + x] * (1 - t) + mean * t; gain[y * W + x] = exp(g); colour[y * W + x] = exp(0.8f * g) }
    }
    Light(gain, colour, lo, FloatArray(W * H) { ((inside[it] - 0.04f) / 0.2f).coerceIn(0f, 1f) }, line)
  }

  /**
   * [end]: for each column the first row that is seen. What is above goes on as the wall below it, softer and softer. [over]: the same for what is below, rows counted
   * from the lower end.
   */
  private fun above(lo: FloatArray, end: IntArray, over: Boolean): FloatArray = Bag().use { b ->
    fun at(y: Int, x: Int) = 3 * ((if (over) H - 1 - y else y) * W + x)
    val tone = FloatArray(W * 3)
    for (x in 0 until W) for (e in 0..2) {
      val a = min(end[x] + if (e == 0) 0 else 2, H - 1)
      tone[3 * x + e] = middle(FloatArray(min(H, a + if (e == 0) 4 else 16) - a) { lo[at(a + it, x) + e] })
    }
    val pad = 60
    val pw = W + 2 * pad
    val calm = FloatArray(pw * 3) { q -> middle(FloatArray(25) { tone[3 * (((q / 3 + it - 12).coerceIn(0, pw - 1) - pad + W) % W) + q % 3] }) }
    val row = b.add(Mat(1, pw, CvType.CV_32FC3))
    row.put(0, 0, calm)
    val soft = b.mat()
    val softer = Array(6) { l ->
      Imgproc.GaussianBlur(row, soft, Size(0.0, 0.0), if (l == 5) 24.0 else 2.0 * (1 shl l))
      FloatArray(pw * 3).also { soft.get(0, 0, it) }
    }
    val out = lo.copyOf()
    for (x in 0 until W) for (y in 0 until end[x]) {
      val d = (end[x] - y).toFloat()
      val s = (ln(d * 0.5f + 2) / LN2 - 1).coerceIn(0f, 3.999f)
      val i = s.toInt()
      val f = s - i
      val q = 3 * (x + pad)
      val o = at(y, x)
      out[o] = (softer[i][q] * (1 - f) + softer[i + 1][q] * f) * (1 - 0.15f * (1 - exp(-d / 16))) // it was getting darker upwards: that goes on for a while
      out[o + 1] = softer[5][q + 1]
      out[o + 2] = softer[5][q + 2]
    }
    out
  }

  // ---- the two pictures

  private fun tiles(w: Int, h: Int, tw: Int, th: Int, job: (x0: Int, y0: Int, x1: Int, y1: Int) -> Unit) {
    val nx = (w + tw - 1) / tw
    val ny = (h + th - 1) / th
    crew.each(nx * ny) { k ->
      check()
      val x = k % nx * tw
      val y = k / nx * th
      job(x, y, min(w, x + tw), min(h, y + th))
    }
  }

  private fun bandTiles(level: SphereBand, chart: Mat?, on: Mat?, light: Light, out: Mat, real: Mat) {
    val w = out.cols()
    val h = out.rows()
    val s = level.perDeg
    val sins = FloatArray(w) { sin((it + 0.5) / s * RAD).toFloat() }
    val coss = FloatArray(w) { cos((it + 0.5) / s * RAD).toFloat() }
    val rim = 22
    tiles(w, h, 512, 256) { x0, y0, x1, y1 ->
      Bag().use { b ->
        val ay = max(0, y0 - rim)
        val th = min(h, y1 + rim) - ay
        val tw = x1 - x0 + 2 * rim
        val col = IntArray(tw) { (it + x0 - rim + w) % w }
        val els = FloatArray(th) { (level.top - (it + ay + 0.5) / s).toFloat() }
        val im = b.add(Mat(th, tw, CvType.CV_32FC3))
        // 0 = nobody saw it
        val got = b.add(Mat(th, tw, CvType.CV_8UC1))
        // from -2 down the chart comes in, below -8 it is all
        val own = if (chart == null) th else els.indexOfFirst { it <= -8 }.let { if (it < 0) th else it }
        val from = if (chart == null) th else els.indexOfFirst { it < -2 }.let { if (it < 0) th else it }
        if (own > 0) {
          val top = b.add(round(level.rgb, x0 - rim, tw, ay, own))
          SphereLight.ycc(top, b.add(im.rowRange(0, own)))
          b.add(round(level.seen, x0 - rim, tw, ay, own)).copyTo(b.add(got.rowRange(0, own)))
        }
        if (from < th) {
          val n = th - from
          val at = b.add(Mat(n, tw, CvType.CV_32FC2))
          val places = FloatArray(tw * 2)
          for (y in 0 until n) {
            val r = (90 + els[from + y]) * SphereChart.PPD
            for (x in 0 until tw) { places[2 * x] = SphereChart.C.toFloat() - 0.5f + r * sins[col[x]]; places[2 * x + 1] = SphereChart.C.toFloat() - 0.5f - r * coss[col[x]] }
            at.put(y, 0, places)
          }
          val none = b.mat()
          val m = b.mat()
          Imgproc.remap(chart, m, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
          Fine.floats(m, m)
          val o = b.mat()
          Imgproc.remap(on!!, o, at, none, Imgproc.INTER_NEAREST, Core.BORDER_REPLICATE)
          for (y in from until own) {
            val t = smooth((els[y] + 8) / 6)
            val a = b.add(im.row(y))
            Core.addWeighted(a, t.toDouble(), b.add(m.row(y - from)), 1.0 - t, 0.0, a)
            if (t < 0.5f) b.add(o.row(y - from)).copyTo(b.add(got.row(y)))
          }
          if (own < th) {
            b.add(m.rowRange(own - from, n)).copyTo(b.add(im.rowRange(own, th)))
            b.add(o.rowRange(own - from, n)).copyTo(b.add(got.rowRange(own, th)))
          }
        }
        val sheet = Look(tw, th)
        sheet.gains(light) { x, y, o -> o[0] = (col[0] + x + 0.5) / s; o[1] = level.top - (y + ay + 0.5) / s }
        // only near its upper end (without a disc: any end) something else than the photo is shown
        for (y in 0 until th) if (els[y] > (if (chart == null) -91f else -3f)) sheet.ends(light, y, els[y]) { ((col[it] + 0.5) / s * 2 - 0.5).toFloat() }
        val seen = ByteArray(tw * th).also { got.get(0, 0, it) }
        light.line?.let { l ->
          val end = FloatArray(tw * th)
          for (x in 0 until tw) {
            val u = (col[x] + 0.5) / s * 2 - 0.5
            val i = floor(u).toInt()
            val f = (u - i).toFloat()
            val e = l[(i + W) % W] * (1 - f) + l[(i + 1) % W] * f
            for (y in 0 until th) { end[y * tw + x] = smooth((els[y] - e) / 2.5f); if (els[y] < e) seen[y * tw + x] = 0 }
          }
          sheet.end = end
        }
        paint(im, sheet, 1.0, rim, y0 - ay, b.add(out.submat(y0, y1, x0, x1)))
        // how much of it is a photo, 4 times smaller
        val part = ByteArray((x1 - x0) / 4)
        for (j in 0 until (y1 - y0 + 3) / 4) {
          val rows = 4 * j until min(y1 - y0, 4 * j + 4)
          for (i in part.indices) {
            var n = 0
            for (y in rows) for (x in 4 * i until 4 * i + 4) if (seen[(y + y0 - ay) * tw + x + rim].toInt() != 0) n++
            part[i] = (n * 255 / (4 * (rows.last - rows.first + 1))).toByte()
          }
          real.put(j + y0 / 4, x0 / 4, part)
        }
      }
    }
  }

  /** A part of a picture that goes round the room, from column [x] on, [wide] columns; [y], [high]: its rows. */
  private fun round(m: Mat, x: Int, wide: Int, y: Int, high: Int): Mat = Bag().use { b ->
    val w = m.cols()
    if (x >= 0 && x + wide <= w) return@use m.submat(y, y + high, x, x + wide)
    val parts = ArrayList<Mat>()
    var from = x
    while (from < x + wide) {
      val c = Math.floorMod(from, w)
      val n = min(w - c, x + wide - from)
      parts.add(b.add(m.submat(y, y + high, c, c + n)))
      from += n
    }
    Mat().also { Core.hconcat(parts, it) }
  }

  private fun discTiles(chart: Mat, light: Light, who: ByteArray, out: Mat, on: Mat) {
    val k = DISC / 2 / EDGE / BAND_PX
    val rim = 16
    val part = FloatArray(ON * ON)
    out.fill(Scalar.all(0.0))
    tiles(DISC, DISC, 256, 256) { x0, y0, x1, y1 ->
      // beyond the edge it is never shown
      val far = { x: Int -> if (x <= DISC / 2 && x + 256 >= DISC / 2) 0 else min(abs(x - DISC / 2), abs(x + 256 - DISC / 2)) }
      if (hypot(far(x0).toDouble(), far(y0).toDouble()) < DISC / 2 + 24) Bag().use { b ->
        val ax = max(0, x0 - rim)
        val ay = max(0, y0 - rim)
        val tw = min(DISC, x1 + rim) - ax
        val th = min(DISC, y1 + rim) - ay
        // the same picture as the chart, only a little smaller
        val s = EDGE / (DISC / 2) * SphereChart.PPD
        val way = b.add(Mat(2, 3, CvType.CV_64F))
        way.put(0, 0, s, 0.0, SphereChart.C + (ax + 0.5 - DISC / 2) * s - 0.5, 0.0, s, SphereChart.C + (ay + 0.5 - DISC / 2) * s - 0.5)
        val m = b.mat()
        Imgproc.warpAffine(chart, m, way, Size(tw.toDouble(), th.toDouble()), Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE)
        Fine.floats(m, m)
        val sheet = Look(tw, th)
        val deg = EDGE / (DISC / 2)
        sheet.gains(light) { x, y, o ->
          val u = x + ax + 0.5 - DISC / 2
          val v = DISC / 2 - (y + ay + 0.5)
          o[0] = turn(u.toFloat(), v.toFloat()).toDouble()
          o[1] = hypot(u, v) * deg - 90
        }
        for (y in y0 until y1) for (x in x0 until x1) {
          val u = x + 0.5f - DISC / 2
          val v = DISC / 2 - (y + 0.5f)
          val r = sqrt(u * u + v * v) * deg.toFloat()
          if (r > EDGE) continue
          // where the band is not shown
          val q = ((SphereCompose.PT.toFloat() + 90 - r) * PS - 0.5f).coerceIn(0f, PH - 1.001f)
          val p = turn(u, v) * PS - 0.5f
          val i = floor(p).toInt()
          val j = q.toInt()
          val f = p - i
          val g = q - j
          fun one(i: Int, j: Int) = if (who[j * PW + (i + PW) % PW].toInt() != SphereCompose.BAND) 1f else 0f
          part[y / 8 * ON + x / 8] += ((one(i, j) * (1 - f) + one(i + 1, j) * f) * (1 - g) + (one(i, j + 1) * (1 - f) + one(i + 1, j + 1) * f) * g) / 64
        }
        paint(m, sheet, k, x0 - ax, y0 - ay, b.add(out.submat(y0, y1, x0, x1)))
      }
    }
    on.put(0, 0, ByteArray(ON * ON) { (min(part[it], 1f) * 255 + 0.5f).toInt().toByte() })
  }

  /** What [Light] says for each pixel of a tile. */
  private class Look(val w: Int, val h: Int) {
    /** one row and one column for every 8 px: they change slowly */
    val wide = w / 8 + 2
    val gain = FloatArray(wide * (h / 8 + 2))
    val colour = FloatArray(gain.size)
    /** how much of the photo is shown, and what else; [some]: in which rows anything else is */
    val keep by lazy(LazyThreadSafetyMode.NONE) { FloatArray(w * h) { 1f } }
    val tone by lazy(LazyThreadSafetyMode.NONE) { FloatArray(3 * w * h) }
    val some = BooleanArray(h)
    /** without a disc: 0 = below the line where the picture ends */
    var end: FloatArray? = null

    /** [at]: gives bearing and elevation of a place of the tile. The light changes slowly: asked every 8 px. */
    fun gains(l: Light, at: (x: Double, y: Double, out: DoubleArray) -> Unit) {
      val o = DoubleArray(2)
      for (j in 0 until h / 8 + 2) for (i in 0 until wide) {
        at(i * 8.0, j * 8.0, o)
        val u = (o[0] * 2 - 0.5).toFloat()
        val v = ((90 - o[1]) * 2 - 0.5).toFloat().coerceIn(0f, H - 1.001f)
        val c = floor(u).toInt()
        val r = v.toInt()
        val s = u - c
        val t = v - r
        val p = r * W + (c + W) % W
        val q = r * W + (c + 1) % W
        gain[j * wide + i] = (l.gain[p] * (1 - s) + l.gain[q] * s) * (1 - t) + (l.gain[p + W] * (1 - s) + l.gain[q + W] * s) * t
        colour[j * wide + i] = (l.colour[p] * (1 - s) + l.colour[q] * s) * (1 - t) + (l.colour[p + W] * (1 - s) + l.colour[q + W] * s) * t
      }
    }

    /** Row [y] at elevation [el]: where the photos end. [at]: the sheet's column for each of the tile's. */
    inline fun ends(l: Light, y: Int, el: Float, at: (Int) -> Float) {
      val v = ((90 - el) * 2 - 0.5f).coerceIn(0f, H - 1.001f)
      val r = v.toInt() * W
      val t = v - v.toInt()
      for (x in 0 until w) {
        val u = at(x)
        val i = floor(u).toInt()
        val s = u - i
        val a = r + (i + W) % W
        val b = r + (i + 1) % W
        val k = smooth((l.keep[a] * (1 - s) + l.keep[b] * s) * (1 - t) + (l.keep[a + W] * (1 - s) + l.keep[b + W] * s) * t)
        if (k >= 1) continue
        val q = y * w + x
        some[y] = true
        keep[q] = k
        for (e in 0..2) tone[3 * q + e] = (l.tone[3 * a + e] * (1 - s) + l.tone[3 * b + e] * s) * (1 - t) + (l.tone[3 * (a + W) + e] * (1 - s) + l.tone[3 * (b + W) + e] * s) * t
      }
    }
  }

  /**
   * The last way of a tile: grain, light, colours. [im]: Y Cr Cb with a margin, changed. [k]: how big a pixel of the band is here. [out] gets the inner part from
   * [x0], [y0] on, RGB. In parts of a few rows: so what the many small steps need stays near.
   */
  private fun paint(im: Mat, l: Look, k: Double, x0: Int, y0: Int, out: Mat) = Bag().use { b ->
    val planes = List(3) { e -> b.mat().also { Core.extractChannel(im, it, e) } }
    calm(im, planes, k)
    if (l.some.any { it }) {
      val row = FloatArray(l.w)
      for (y in 0 until l.h) {
        val o = y * l.w
        if (!l.some[y]) continue
        for (e in 0..2) {
          planes[e].get(y, 0, row)
          for (x in row.indices) { val t = l.keep[o + x]; if (t < 1) row[x] = row[x] * t + l.tone[3 * (o + x) + e] * (1 - t) }
          planes[e].put(y, 0, row)
        }
      }
    }
    val y = b.mat()
    Imgproc.blur(planes[0], y, odd(5 * k))
    val w = out.cols()
    val h = out.rows()
    val grids = List(2) { e -> b.add(Mat(l.gain.size / l.wide, l.wide, CvType.CV_32F)).also { it.put(0, 0, if (e == 0) l.gain else l.colour) } }
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    val end = l.end?.let { a -> b.add(Mat(l.h, l.w, CvType.CV_32F)).also { it.put(0, 0, a) } }
    val gain = b.mat()
    val c = b.mat()
    val v = b.mat()
    val high = b.mat()
    val t = b.mat()
    val r = b.mat()
    val u = b.mat()
    val some = b.mat()
    val rgb = List(3) { b.mat() }
    val all = b.mat()
    for (from in 0 until h step STRIP) Bag().use { g ->
      val n = min(STRIP, h - from)
      val part = Rect(x0, y0 + from, w, n)
      way.put(0, 0, 0.125, 0.0, x0 / 8.0, 0.0, 0.125, (y0 + from) / 8.0)
      val how = Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP
      Imgproc.warpAffine(grids[0], gain, way, part.size(), how, Core.BORDER_REPLICATE)
      Imgproc.warpAffine(grids[1], c, way, part.size(), how, Core.BORDER_REPLICATE)
      g.add(planes[0].submat(part)).convertTo(v, -1, 1 / (1 - 0.018), -0.018 / (1 - 0.018))
      Core.max(v, NOTHING, v)
      Core.multiply(v, gain, v)
      // what is too bright comes nearer and nearer to 1
      Core.compare(v, Scalar(0.75), some, Core.CMP_GT)
      if (Core.countNonZero(some) > 0) {
        v.convertTo(high, -1, -4.0, 3.0)
        Core.exp(high, high)
        high.convertTo(high, -1, -0.25, 1.0)
        high.copyTo(v, some)
      }
      g.add(y.submat(part)).copyTo(high)
      smooth(high, 1 / 0.11, 0.0, t)
      high.convertTo(high, -1, 0.55, 0.45)
      Core.multiply(c, high, c)
      if (end != null) {
        val e = g.add(end.submat(part))
        // v x end + 0.13 x (1 - end)
        Core.add(v, Scalar(-0.13), v)
        Core.multiply(v, e, v)
        Core.add(v, Scalar(0.13), v)
        Core.multiply(c, e, c)
      }
      Core.add(g.add(planes[1].submat(part)), Scalar(-0.5), r)
      Core.multiply(r, c, r)
      Core.add(g.add(planes[2].submat(part)), Scalar(-0.5), u)
      Core.multiply(u, c, u)
      Core.scaleAdd(r, 1.403, v, rgb[0])
      Core.scaleAdd(r, -0.714, v, rgb[1])
      Core.scaleAdd(u, -0.344, rgb[1], rgb[1])
      Core.scaleAdd(u, 1.773, v, rgb[2])
      Core.merge(rgb, all)
      all.convertTo(g.add(out.rowRange(from, from + n)), CvType.CV_8U, 255.0)
    }
  }

  /** Less grain where the picture is dark and gets lifted: colour from a wider surrounding, small light steps shrink. [im] stays, [planes] (the same) are changed. */
  private fun calm(im: Mat, planes: List<Mat>, k: Double) = Bag().use { b ->
    val y = planes[0]
    val w = y.cols()
    val h = y.rows()
    val dark = b.mat()
    Imgproc.blur(y, dark, odd(9 * k))
    val not = b.mat()
    // how dark it is: 0 from 0.22 on
    if (Core.minMaxLoc(dark).minVal >= 0.22) return@use
    val less = b.mat()
    fun soft(from: Mat, s: Double): Mat {
      val m = b.mat()
      if (s < 3) Imgproc.GaussianBlur(from, m, Size(0.0, 0.0), s * k) else {
        // the same on a picture half as big
        Imgproc.resize(from, less, Size((w / 2).toDouble(), (h / 2).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
        Imgproc.GaussianBlur(less, less, Size(0.0, 0.0), s * k / 2)
        Imgproc.resize(less, m, from.size(), 0.0, 0.0, Imgproc.INTER_LINEAR)
      }
      return m
    }
    val low = soft(y, 1.6)
    val lower = soft(low, 4.0)
    val wide = soft(im, 5.0)
    val near = List(2) { soft(planes[1 + it], 1.5) }
    val t = b.mat()
    val one = b.mat()
    val two = b.mat()
    val g = b.mat()
    val far = List(3) { b.mat() }
    /** Small steps [d] shrink, big ones stay: d x d^2 / (d^2 + (few x g)^2). [out] += that */
    fun shrink(d: Mat, few: Double, out: Mat) {
      Core.multiply(d, d, one)
      Core.multiply(g, g, two, few * few)
      Core.add(two, one, two)
      Core.add(two, Scalar(1e-9), two)
      Core.divide(one, two, one)
      Imgproc.accumulateProduct(d, one, out)
    }
    for (from in 0 until h step STRIP) Bag().use { a ->
      fun part(m: Mat) = a.add(m.rowRange(from, min(from + STRIP, h)))
      part(dark).copyTo(g)
      smooth(g, 1 / 0.16, -0.375, t)
      less(g, g)
      Core.compare(g, NOTHING, not, Core.CMP_GT)
      if (Core.countNonZero(not) == 0) return@use
      val ys = part(y)
      val wides = part(wide)
      for (e in 0..2) Core.extractChannel(wides, far[e], e)
      // colour from round about where it is the same thing: exp(-(light / 0.03)^2 - (colour / 0.012)^2)
      Core.absdiff(far[1], part(near[0]), one)
      Core.absdiff(far[2], part(near[1]), two)
      Core.add(one, two, one)
      Core.multiply(one, one, t, -1 / (0.012 * 0.012))
      Core.subtract(far[0], ys, one)
      Core.multiply(one, one, two, -1 / (0.03 * 0.03))
      Core.add(t, two, t)
      Core.exp(t, t)
      Core.multiply(t, g, t)
      for (e in 1..2) {
        val c = part(planes[e])
        Core.subtract(far[e], c, one)
        Imgproc.accumulateProduct(one, t, c)
      }
      val lows = part(low)
      val out = far[0]
      part(lower).copyTo(out)
      Core.subtract(lows, out, t)
      Core.subtract(ys, lows, far[1])
      shrink(t, 0.006, out)
      shrink(far[1], 0.008, out)
      out.copyTo(ys, not)
    }
  }

  /** How far one may look. [inside]: of [inside]; [line]: where the level turn alone ends, null = there is a disc. */
  private fun look(inside: FloatArray, line: FloatArray?, plain: Double, ask: IntArray): SphereLook {
    fun el(y: Int) = 90 - (y + 0.5) / 2
    fun tenth(v: Double) = Math.rint(v * 10) / 10
    val top = DoubleArray(W) { x -> el((0 until H).firstOrNull { inside[it * W + x] > 0.2f } ?: 0) }
    val low = line?.let { l -> DoubleArray(W) { x -> max(el((H - 1 downTo 0).firstOrNull { inside[it * W + x] > 0.2f } ?: (H - 1)), l[x] + 1.5) } }
    // every 10 degrees, for a view that shows 25 degrees to each side of there
    fun round(v: DoubleArray, most: Boolean) = DoubleArray(36) { a -> (-50..50).map { v[(20 * a + it + W) % W] }.let { l -> tenth(if (most) l.max() else l.min()) } }
    val up = tenth(top.min())
    val down = tenth(if (low == null) max(-87.0, plain - 101) else low.max())
    val high = tenth(up - down)
    val start = min(60.0, high)
    return SphereLook(low == null, up, down, round(top, false), low?.let { round(it, true) }, high, tenth(up - start / 2), start, plain, ask) // never higher than there are photos
  }

  companion object {
    const val DISC = 2048
    const val EDGE = 66.0
    const val ON = 256

    private const val RAD = PI / 180
    private const val LN2 = 0.6931472f
    private const val PS = SphereCompose.PS
    private const val PW = SphereCompose.PW
    private const val PH = SphereCompose.PH
    private const val SHEET = SphereCompose.SHEET
    /** the sheet of the whole sphere, 2 px a degree */
    private const val W = 720
    private const val H = 360
    /** px a degree of the band: what the grain is told by */
    private const val BAND_PX = 8192 / 360.0
    /** one photo ends and the next begins within so many degrees */
    private const val SOFT = 0.12
    /** photos up to so many degrees apart calm each other */
    private const val NEAR = 80
    /** so many rows of a tile are worked on at a time */
    private const val STRIP = 64
    /** the floor near the feet: so many degrees round straight down are looked at, and a hole that comes nearer than this gets the floor's colour */
    private const val FEET = 34
    private const val HOLE = 20f
    /** over the last so many of them the fill ends, if the hole goes on */
    private const val LAST_FEET = 6f
    /** how far round the hole the floor is looked at; and over how many degrees the photo ends there: on the floor, at a thing */
    private const val RIM_WIDE = 8f
    private const val EDGE_SOFT = 1.2f
    private const val EDGE_HARD = 0.3f
    /** the last degrees of a photo, whose light is not trusted */
    private const val LAST = 3f
    /** below this elevation a place whose photo ends before it is shown by another one that sees it */
    private const val LOW_DOWN = -60f
    /** px of the pieces the grain is learned from */
    private const val GRAIN = 32
    /** px round a tile of the chart: so far the filters of [fused] look */
    private const val RIM = 12

    private val NOTHING = Scalar(0.0)
    private val ONES = Scalar(1.0)
    /** Nothing under 0 or over 1. */
    private fun within(m: Mat) { Core.max(m, NOTHING, m); Core.min(m, ONES, m) }
    /** 1 - [m] */
    private fun less(m: Mat, out: Mat) = m.convertTo(out, -1, -1.0, 1.0)
    /** [smooth] of a whole picture x [by] + [plus]. [t]: gets used up. */
    private fun smooth(m: Mat, by: Double, plus: Double, t: Mat) {
      m.convertTo(m, -1, by, plus)
      within(m)
      m.convertTo(t, -1, -2.0, 3.0)
      Core.multiply(m, m, m)
      Core.multiply(m, t, m)
    }
    private fun smooth(v: Float): Float { val t = if (v > 0) (if (v < 1) v else 1f) else 0f; return t * t * (3 - 2 * t) }

    /** Bearing of a place [x] to the right of and [y] ahead of the middle, 0..360: atan2 with a polynomial, right to a millionth. */
    private fun turn(x: Float, y: Float): Float {
      val a = abs(x)
      val b = abs(y)
      val most = max(a, b)
      if (most == 0f) return 0f
      val t = min(a, b) / most
      val s = t * t
      var v = t * (1 + s * (-0.33333145f + s * (0.19993551f + s * (-0.14208899f + s * (0.10656264f + s * (-0.07528964f + s * (0.04290961f + s * (-0.01616574f + s * 0.00286623f)))))))) * 57.29578f
      if (a > b) v = 90 - v
      if (y < 0) v = 180 - v
      return if (x < 0 && v > 0) 360 - v else v
    }
    private fun middle(a: FloatArray): Float { a.sort(); return (a[(a.size - 1) / 2] + a[a.size / 2]) / 2 }
    private fun odd(v: Double): Size { val n = 2 * Math.round((v - 1) / 2) + 1.0; return Size(n, n) }

    private fun ycc(r: Float, g: Float, b: Float, out: FloatArray, o: Int = 0) {
      val y = 0.299f * r + 0.587f * g + 0.114f * b
      out[o] = y
      out[o + 1] = (r - y) * 0.713f + 0.5f
      out[o + 2] = (b - y) * 0.564f + 0.5f
    }
    /** RGB, 8 bit -> Y Cr Cb, 0..1. */
    private fun ycc(p: ByteArray, i: Int, out: FloatArray, o: Int = 0) =
      ycc((p[i].toInt() and 255) / 255f, (p[i + 1].toInt() and 255) / 255f, (p[i + 2].toInt() and 255) / 255f, out, o)
  }
}

/**
 * Numbers on a square sheet, as even as possible, where neighbours should differ by given steps: conjugate gradients, with an incomplete Cholesky as the helper (some 50
 * rounds for 60,000 places). Three questions with the same weights. [free]: the places that are asked for, none at the sheet's end; all others are 0.
 */
private class Flat(private val m: Int, private val free: IntArray) {
  private val across = DoubleArray(m * m)
  private val down = DoubleArray(m * m)
  private val self = DoubleArray(m * m)
  private val to = Array(3) { DoubleArray(m * m) }
  private val help = DoubleArray(m * m)

  /** x\[a] - x\[its neighbour] should be [step], with weight [w]. [one], [other]: which of the two are asked for. */
  fun pair(a: Int, below: Int, w: Double, step: FloatArray, one: Boolean, other: Boolean) {
    val c = a + if (below == 1) m else 1
    if (one) self[a] += w
    if (other) self[c] += w
    if (one && other) (if (below == 1) down else across)[a] = w
    for (e in 0..2) { if (one) to[e][a] += w * step[e]; if (other) to[e][c] -= w * step[e] }
  }

  fun ready() {
    for (i in free) {
      self[i] += 1e-5
      val a = across[i - 1] * help[i - 1]
      val b = down[i - m] * help[i - m]
      val v = self[i] - a * a - b * b - 0.97 * (across[i - 1] * down[i - 1] * help[i - 1] * help[i - 1] + down[i - m] * across[i - m] * help[i - m] * help[i - m])
      help[i] = 1 / sqrt(if (v > 0.25 * self[i]) v else self[i])
    }
  }

  fun solve(e: Int, check: () -> Unit, rounds: (Int) -> Unit): FloatArray {
    val x = DoubleArray(m * m)
    val r = to[e]
    val z = DoubleArray(m * m)
    val q = DoubleArray(m * m)
    fun helped(): Double {
      for (i in free) z[i] = (r[i] + across[i - 1] * help[i - 1] * z[i - 1] + down[i - m] * help[i - m] * z[i - m]) * help[i]
      var s = 0.0
      for (k in free.indices.reversed()) { val i = free[k]; z[i] = (z[i] + help[i] * (across[i] * z[i + 1] + down[i] * z[i + m])) * help[i]; s += z[i] * r[i] }
      return s
    }
    var most = 0.0
    for (i in free) most += r[i] * r[i]
    var s = helped()
    val p = z.copyOf()
    var n = 0
    while (n < 500 && most > 0) {
      if (n % 16 == 0) check()
      var t = 0.0
      for (i in free) { q[i] = self[i] * p[i] - across[i] * p[i + 1] - across[i - 1] * p[i - 1] - down[i] * p[i + m] - down[i - m] * p[i - m]; t += q[i] * p[i] }
      if (!(t > 0)) break
      val a = s / t
      var left = 0.0
      for (i in free) { x[i] += a * p[i]; r[i] -= a * q[i]; left += r[i] * r[i] }
      n++
      if (left < most * 1e-8) break // a hundred times less takes a quarter more rounds and moves no tone
      val old = s
      s = helped()
      val b = s / old
      for (i in free) p[i] = z[i] + b * p[i]
    }
    rounds(n)
    return FloatArray(m * m) { x[it].toFloat() }
  }
}

/**
 * Where a thing of the phone's picture ([phone]) lies in the new one ([band], its upper edge at [top]): things stand where the photo that is shown saw them. [table] is
 * for every 3 degrees; a find is looked for itself.
 */
private class SphereMoves(private val phone: SphereBand, band: Mat, top: Double, private val crew: Crew, private val check: () -> Unit) : Closeable {
  private val w = (360 * K).toInt()
  private val h = (phone.rgb.rows() / phone.perDeg * K).toInt()
  private val pics = arrayOfNulls<Mat>(3)
  val table: List<FloatArray>

  init {
    try {
      crew.each(2) { e -> pics[e] = if (e == 0) sheet(phone.rgb, phone.top) else sheet(band, top) }
      val step = (3 * K).toInt()
      val rows = (Q until h - Q step step).toList()
      val found = arrayOfNulls<List<FloatArray>>(rows.size)
      crew.each(rows.size) { j ->
        check()
        found[j] = (Q + (1.5 * K).toInt() until w + Q step step).mapNotNull { x ->
          val f = find(x, rows[j]) ?: return@mapNotNull null
          if (f.like > SURE) floatArrayOf(((x - Q) / K).toFloat(), (phone.top - rows[j] / K).toFloat(), f.right, f.up, f.like) else null
        }
      }
      table = found.flatMap { it!! }
    } catch (e: Throwable) { close(); throw e }
  }

  /** A picture of the whole turn on the sheet of the phone's rows, [K] px a degree, local contrast only, a margin of [Q] at both sides. */
  private fun sheet(rgb: Mat, top: Double): Mat = Bag().use { b ->
    val s = rgb.cols() / 360.0
    val wide = b.mat()
    // only the rows that are asked for
    val from = ((top - phone.top) * s - 8).toInt().coerceIn(0, rgb.rows() - 1)
    val to = ((top - phone.top + h / K) * s + 8).toInt().coerceIn(from + 1, rgb.rows())
    val part = b.add(rgb.submat(from, to, 0, rgb.cols()))
    Imgproc.cvtColor(part, wide, Imgproc.COLOR_RGB2GRAY)
    Core.copyMakeBorder(wide, wide, 0, 0, 8, 8, Core.BORDER_WRAP)
    Imgproc.GaussianBlur(wide, wide, Size(0.0, 0.0), 0.35 * s / K)
    val way = b.add(Mat(2, 3, CvType.CV_64F))
    val k = s / K
    way.put(0, 0, k, 0.0, 0.5 * k - 0.5 + 8, 0.0, k, (top - phone.top) * s + 0.5 * k - 0.5 - from)
    val less = b.mat()
    Imgproc.warpAffine(wide, less, way, Size(w.toDouble(), h.toDouble()), Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE)
    check()
    less.convertTo(less, CvType.CV_32F)
    Imgproc.GaussianBlur(less, less, Size(0.0, 0.0), 0.7)
    val even = b.add(SphereDepth.even(less))
    Mat().also { Core.copyMakeBorder(even, it, 0, 0, Q, Q, Core.BORDER_WRAP) }
  }

  /** [like]: how sure, up to 1; [clear]: no other place looks the same. Steps in degrees. */
  private class Step(val right: Float, val up: Float, val like: Float, val clear: Boolean)

  /** Looks for what is round column [x], row [y] of the phone's sheet, or of another one [from] the picture [of]. Null = nothing is drawn there, or nobody saw it. */
  private fun find(x: Int, y: Int, from: Mat = pics[0]!!, of: SphereBand = phone): Step? = Bag().use { b ->
    if (y < HALF || y >= h - HALF) return@use null
    val at = ByteArray(1)
    of.seen.get(((y / K - phone.top + of.top) * of.perDeg).toInt().coerceIn(0, of.seen.rows() - 1), Math.floorMod(((x - Q) / K * of.perDeg).toInt(), of.seen.cols()), at)
    if (at[0].toInt() == 0) return@use null
    val small = b.add(from.submat(y - HALF, y + HALF + 1, x - HALF, x + HALF + 1))
    val t = ByteArray(SIDE * SIDE)
    b.add(small.clone()).get(0, 0, t)
    var one = 0.0
    var two = 0.0
    for (v in t) { val g = (v.toInt() and 255).toDouble(); one += g; two += g * g }
    if (sqrt(max(two / t.size - one / t.size * (one / t.size), 0.0)) < 14) return@use null
    // near the upper and lower end there is less room to look
    val y0 = max(0, y - Q)
    val y1 = min(h, y + Q + 1)
    val large = b.add(pics[1]!!.submat(y0, y1, x - Q, x + Q + 1))
    val m = b.mat()
    Imgproc.matchTemplate(large, small, m, Imgproc.TM_CCOEFF_NORMED)
    val like = FloatArray(m.rows() * m.cols()).also { m.get(0, 0, it) }
    val n = m.cols()
    val up = y - HALF - y0 // the row of no step
    var best = -1
    var most = Float.NEGATIVE_INFINITY
    // along an edge anything fits: rather near than far
    for (q in like.indices) { val v = like[q] - hypot((q % n - REACH).toFloat(), (q / n - up).toFloat()) / K.toFloat() * 0.1f; if (v > most) { most = v; best = q } }
    if (best < 0) return@use null
    val clear = like.indices.none { like[it] > like[best] - 0.02f && hypot((it % n - best % n).toFloat(), (it / n - best / n).toFloat()) > 0.6f * K.toFloat() }
    Step(((best % n - REACH) / K).toFloat(), ((up - best / n) / K).toFloat(), like[best], clear)
  }

  /**
   * The finds where they are now. Where the level turn's picture is shown it says so itself ([SphereBand.finds]): its photo is the one that saw the thing. Below the cut
   * round the room ([cuts]) a photo of the floor lap is shown, and the piece of the level turn's picture that would be there is looked for. Else the same with the
   * phone's: one that isn't found again goes with the nearest place within 3 degrees; none there = blank wall, it stays.
   */
  fun finds(marks: List<SphereMark>, level: SphereBand, cuts: SphereCuts?): List<SphereMoved> = marks.map { m ->
    val own = level.finds[m.id]
    if (own != null) {
      val x = Math.floorMod((own[0] / 360 * (cuts?.rim?.size ?: 1)).toInt(), cuts?.rim?.size ?: 1)
      if (cuts == null || own[1] > cuts.rim[x] + 2 * cuts.soft[x]) return@map SphereMoved(m.id, own[0], own[1], true)
      val from = pics[2] ?: sheet(level.rgb, level.top).also { pics[2] = it }
      find(Math.floorMod((own[0] * K).toInt(), w) + Q, ((phone.top - own[1]) * K).toInt(), from, level)?.takeIf { it.like > SURE }
        ?.let { return@map SphereMoved(m.id, ((own[0] + it.right) % 360 + 360) % 360, own[1] + it.up, it.clear) }
    }
    val f = find(Math.floorMod((m.rel * K).toInt(), w) + Q, ((phone.top - m.elevation) * K).toInt())
    if (f != null && f.like > SURE) return@map moved(m, f.right, f.up, f.clear)
    val near = table.minByOrNull { apart(m, it) }?.takeIf { apart(m, it) <= 3 }
    moved(m, near?.get(2) ?: 0f, near?.get(3) ?: 0f, false)
  }

  private fun apart(m: SphereMark, t: FloatArray) = hypot(PanoMath.wrap(t[0] - m.rel) * cos(Math.toRadians(m.elevation)), t[1] - m.elevation)
  private fun moved(m: SphereMark, right: Float, up: Float, sure: Boolean) = SphereMoved(m.id, ((m.rel + right) % 360 + 360) % 360, m.elevation + up, sure)

  override fun close() { for (k in pics.indices) { pics[k]?.release(); pics[k] = null } }

  private companion object {
    /** px a degree */
    const val K = 11.0
    /** half a piece, how far it is looked for, and both */
    const val HALF = 13
    const val SIDE = 2 * HALF + 1
    const val REACH = 24
    const val Q = HALF + REACH
    /** from here on two pieces are the same */
    const val SURE = 0.75f
  }
}
