package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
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
  /** so far round straight down nobody saw the floor: its even tone */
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

  fun of(ycc: Mat): Mat = Mat().also { ycc.convertTo(it, CvType.CV_16UC3, ONE, ONE * LIFT) }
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
      val off = offsets(f.cuts, signs)
      f.cuts.close()
      done("offsets")
      val c = b.add(Mat(SphereChart.N, SphereChart.N, CvType.CV_16UC3))
      val o = b.add(Mat(SphereChart.N, SphereChart.N, CvType.CV_8UC1))
      chart(f, off, level, c, o)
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
      plain = feet(c, o)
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
    val moved = moves?.use { it.finds(marks) } ?: marks.map { SphereMoved(it.id, it.rel, it.elevation, true) }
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
  private fun offsets(cuts: SphereCuts, signs: MutableMap<String, Double>): Array<FloatArray?> {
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
    return out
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
  private fun chart(f: Floor, off: Array<FloatArray?>, level: SphereBand, out: Mat, on: Mat) {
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
    val spots = Array(many) { k -> spots(f.maps[k], ons[k], f.shelf.glare(k)) }
    // above this only the level turn's picture is shown
    val high = SphereCompose.PT - ((0 until PH).firstOrNull { y -> (0 until PW).any { f.cuts.under[y * PW + it].toInt() != SphereCompose.BAND } } ?: PH) / PS.toDouble() + 1
    val plan = Plan(off, paints, near, spots, high.toFloat())
    // small ones: then little is laid that is not shown
    tiles(SphereChart.N, SphereChart.N, 188, 188) { x0, y0, x1, y1 -> chartTile(f, plan, level, out, on, x0, y0, x1, y1) }
  }

  /** What all tiles of the chart share. [off]: the offsets; [paints]: which photos are shown; [near]: who calms them; [spots]: of [spots]; [high]: no photo above this. */
  private class Plan(val off: Array<FloatArray?>, val paints: BooleanArray, val near: Array<IntArray>, val spots: Array<BooleanArray>, val high: Float)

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
      whose[k] = c
      if (c >= 0 && c < there.size) there[c.toInt()] = true
    }
    val w = x1 - x0
    val h = y1 - y0
    val sum = FloatArray(w * h * 3)
    val part = FloatArray(w * h)
    for (k in there.indices) if (there[k] && plan.paints[k]) {
      check()
      // shown softly past its end
      val own = b.add(Mat(ah, aw, CvType.CV_32FC1))
      val mine = FloatArray(aw * ah) { if (whose[it].toInt() == k) 1f else 0f }
      own.put(0, 0, mine)
      Imgproc.GaussianBlur(own, own, Size(0.0, 0.0), SOFT * SphereChart.PPD)
      own.get(0, 0, mine)
      b.drop(own)
      var px0 = w; var py0 = h; var px1 = 0; var py1 = 0
      for (y in 0 until h) for (x in 0 until w) if (mine[(y + y0 - ay) * aw + x + x0 - ax] > 0) { px0 = min(px0, x); px1 = max(px1, x + 1); py0 = min(py0, y); py1 = max(py1, y + 1) }
      if (px1 <= px0) continue
      val bx = max(0, x0 + px0 - RIM)
      val by = max(0, y0 + py0 - RIM)
      val bw = min(SphereChart.N, x0 + px1 + RIM) - bx
      val bh = min(SphereChart.N, y0 + py1 + RIM) - by
      val (im, ok) = fused(f, plan, k, bx, by, bw, bh) ?: continue
      val add = plan.off[k]
      for (y in py0 until py1) {
        // the offsets' sheet is 8 times smaller
        val v = ((y + y0 + 0.5f) / 8 - 0.5f).coerceIn(0f, SHEET - 1.001f)
        val j = v.toInt()
        val t = v - j
        for (x in px0 until px1) {
          val g = mine[(y + y0 - ay) * aw + x + x0 - ax]
          val q = (y + y0 - by) * bw + x + x0 - bx
          if (g <= 0 || !ok[q]) continue
          var l = im[3 * q]
          var r = im[3 * q + 1]
          var c = im[3 * q + 2]
          if (add != null) {
            val u = ((x + x0 + 0.5f) / 8 - 0.5f).coerceIn(0f, SHEET - 1.001f)
            val i = u.toInt()
            val s = u - i
            val a = 3 * (j * SHEET + i)
            val d = a + 3 * SHEET
            fun at(e: Int) = (add[a + e] * (1 - s) + add[a + 3 + e] * s) * (1 - t) + (add[d + e] * (1 - s) + add[d + 3 + e] * s) * t
            l = (l + 0.03f) * exp(at(0)) - 0.03f
            r += at(1)
            c += at(2)
          }
          if (!(l + r + c).isFinite()) continue
          val o = y * w + x
          sum[3 * o] += l * g; sum[3 * o + 1] += r * g; sum[3 * o + 2] += c * g
          part[o] += g
        }
      }
    }
    // the level turn's picture over it, down to the cut
    val rim = f.cuts.rim
    val soft = f.cuts.soft
    val top = FloatArray(w * h)
    var any = false
    val most = 2 * soft.max()
    val over = rim.max() + most
    val below = rim.min() - max(most, 0.3f)
    for (y in 0 until h) for (x in 0 until w) {
      val q = (y + y0 - ay) * aw + x + x0 - ax
      if (els[q] <= below) continue
      if (els[q] > over) { top[y * w + x] = 1f; any = true; continue }
      val u = rels[q] * PS - 0.5f
      val i = floor(u).toInt()
      val s = u - i
      val i0 = (i + PW) % PW
      val i1 = (i0 + 1) % PW
      val e = rim[i0] * (1 - s) + rim[i1] * s
      val a = if (part[y * w + x] > 0.4f) smooth((els[q] - e) / (4 * (soft[i0] * (1 - s) + soft[i1] * s)) + 0.5f) else if (els[q] > e - 0.3f) 1f else 0f
      top[y * w + x] = a
      if (a > 0) any = true
    }
    val pic = ByteArray(w * h * 3)
    val seen = ByteArray(w * h)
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
      val none = b.mat()
      val got = b.mat()
      Imgproc.remap(level.rgb, got, at, none, Imgproc.INTER_LINEAR, Core.BORDER_WRAP)
      got.get(0, 0, pic)
      Imgproc.remap(level.seen, got, at, none, Imgproc.INTER_NEAREST, Core.BORDER_WRAP)
      got.get(0, 0, seen)
    }
    val row = ShortArray(3 * w)
    val ons = ByteArray(w)
    val c = FloatArray(3)
    for (y in 0 until h) {
      for (x in 0 until w) {
        val o = y * w + x
        val a = if (seen[o].toInt() != 0) top[o] else 0f
        val g = max(part[o], 1e-3f)
        if (a > 0) ycc(pic, 3 * o, c)
        var sane = true
        for (e in 0..2) {
          val v = sum[3 * o + e] / g * (1 - a) + (if (a > 0) c[e] * a else 0f)
          if (!v.isFinite()) sane = false // one such pixel would spread over the whole room
          row[3 * x + e] = if (sane) Fine.of(v) else 0
        }
        ons[x] = if (sane && max(a, part[o]) > 0.4f) 1 else 0
      }
      out.put(y + y0, x0, row)
      on.put(y + y0, x0, ons)
    }
  }

  /**
   * Photo [k] on a part of the chart, calmer where others near it show the very same thing, and without the torch's mirror spot. Y Cr Cb, and where it can be shown at
   * all; null = nowhere.
   */
  private fun fused(f: Floor, plan: Plan, k: Int, x0: Int, y0: Int, w: Int, h: Int): Pair<FloatArray, BooleanArray>? = Bag().use { b ->
    val n = w * h
    val five = b.add(Mat.ones(5, 5, CvType.CV_8U))
    val nine = b.add(Mat.ones(9, 9, CvType.CV_8U))
    val at = b.mat()
    val ok = ByteArray(n)
    if (where(f.maps[k], at, ok, x0, y0, w, h) == 0) return@use null
    val laid = b.mat()
    val im = b.mat()
    val one = b.mat()
    val none = b.mat()
    /** The photo there; also a blur of it, and its fine drawing. */
    fun lay(k: Int, low: Mat, fine: Mat): FloatArray {
      Imgproc.remap(f.shelf.pic(k), laid, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
      Fine.floats(laid, im)
      Imgproc.blur(im, low, Size(9.0, 9.0))
      Core.extractChannel(im, one, 0)
      Imgproc.GaussianBlur(one, fine, Size(0.0, 0.0), 1.2)
      Core.extractChannel(low, one, 0)
      Core.subtract(fine, one, fine)
      return FloatArray(3 * n).also { im.get(0, 0, it) }
    }
    /** 0 at the photo's mirror spot, 1 away from it; null = 1 everywhere here. [at] is used up. */
    fun away(k: Int): FloatArray? {
      val near = plan.spots[k]
      val u = max(0, x0 / 8 - 1)..min(SHEET - 1, (x0 + w) / 8 + 1)
      if ((max(0, y0 / 8 - 1)..min(SHEET - 1, (y0 + h) / 8 + 1)).none { y -> u.any { near[y * SHEET + it] } }) return null
      // a quarter as wide: the middle of its first pixel is 0 too
      at.convertTo(at, -1, 0.25)
      Core.add(at, Scalar.all(0.125 - 0.5), at)
      Imgproc.remap(f.shelf.glare(k), laid, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
      val g = FloatArray(n).also { laid.get(0, 0, it) }
      for (q in g.indices) g[q] = smooth((g[q] - 1.2f) / 6)
      return g
    }
    val round = Size(13.0, 13.0)
    fun around(p: Mat, q: Mat): FloatArray { Core.multiply(p, q, one); Imgproc.blur(one, one, round); return FloatArray(n).also { one.get(0, 0, it) } }

    val low = b.mat()
    val fine = b.mat()
    val sum = lay(k, low, fine)
    val own = away(k)
    val va = around(fine, fine)
    val part = FloatArray(n)
    for (q in 0 until n) {
      if (sum[3 * q] < Fine.NONE) ok[q] = 0
      val g = 0.0005f + (own?.get(q) ?: 1f)
      part[q] = g
      for (e in 0..2) sum[3 * q + e] *= g
    }
    val lower = b.mat()
    val finer = b.mat()
    val oks = b.add(Mat(h, w, CvType.CV_8UC1))
    val there = ByteArray(n)
    val apart = FloatArray(n)
    val all = b.add(Mat(1, 3, CvType.CV_32FC1, Scalar(1.0)))
    for (j in plan.near[k]) {
      check()
      val sees = where(f.maps[j], at, there, x0, y0, w, h)
      if (sees == 0) continue
      var both = false
      for (q in 0 until n) if (there[q].toInt() != 0 && ok[q].toInt() != 0) { both = true; break }
      if (!both) continue
      val c = lay(j, lower, finer)
      val vb = around(finer, finer)
      val ab = around(fine, finer)
      Core.absdiff(lower, low, lower)
      Core.transform(lower, one, all)
      Imgproc.dilate(one, one, five)
      one.get(0, 0, apart)
      if (sees == 1) {
        oks.put(0, 0, there)
        Imgproc.erode(oks, oks, nine)
        oks.get(0, 0, there)
      }
      val off = away(j)
      for (q in 0 until n) {
        if (there[q].toInt() == 0 || c[3 * q] < Fine.NONE) continue
        var same = 0f
        val d = apart[q] / 0.035f
        if (d < 4) {
          // a thin line in both must lie in the same place. A running sum can end a hair under 0
          val p = max(va[q], 0f)
          val r = max(vb[q], 0f)
          val drawn = ((sqrt(max(p, r)) - 0.004f) / 0.004f).coerceIn(0f, 1f)
          same = exp(-d * d)
          if (drawn > 0) same *= 1 - drawn * ((0.8f - ab[q] / sqrt(p * r + 1e-9f)) / 0.3f).coerceIn(0f, 1f)
        }
        // near its own mirror spot whatever the others show is better
        if (own != null) same = max(same, 1 - own[q])
        if (off != null) same *= off[q]
        if (!(same > 0)) continue
        part[q] += same
        sum[3 * q] += c[3 * q] * same
        sum[3 * q + 1] += c[3 * q + 1] * same
        sum[3 * q + 2] += c[3 * q + 2] * same
      }
    }
    for (q in 0 until n) { val g = 1 / part[q]; for (e in 0..2) sum[3 * q + e] *= g }
    sum to BooleanArray(n) { ok[it].toInt() != 0 && part[it] > 0.004f }
  }

  /** Where a part of the chart lies in a photo ([at]), and whether it does ([ok], 0 or not). Gives 0 = nowhere, 2 = everywhere. */
  private fun where(m: SphereMap, at: Mat, ok: ByteArray, x0: Int, y0: Int, w: Int, h: Int): Int = Bag().use { b ->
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
    if (many == r.width * r.height && x0 >= less && y0 >= less && x0 + w <= SphereChart.N - less && y0 + h <= SphereChart.N - less) { ok.fill(1); return@use 2 }
    val f = b.mat()
    val g = b.mat()
    on.convertTo(f, CvType.CV_32F)
    Imgproc.warpAffine(f, g, way, size, how)
    Core.compare(g, Scalar(0.99), g, Core.CMP_GT)
    g.get(0, 0, ok)
    1
  }

  // ---- what nobody saw

  /** Where the chart shows nothing it goes on softly, made four times smaller. */
  private fun close(chart: Mat, on: Mat) {
    val n = SphereChart.SMALL
    val less = SphereChart.LOW
    val v = FloatArray(n * n * 3)
    val part = FloatArray(n * n)
    crew.each(n / 47) { t ->
      check()
      val row = ShortArray(3 * SphereChart.N)
      val ons = ByteArray(SphereChart.N)
      for (j in t * 47 until (t + 1) * 47) {
        for (y in j * less until (j + 1) * less) {
          chart.get(y, 0, row)
          on.get(y, 0, ons)
          for (x in ons.indices) if (ons[x].toInt() != 0) {
            val o = j * n + x / less
            part[o] += 1f
            for (e in 0..2) v[3 * o + e] += Fine.value(row[3 * x + e])
          }
        }
        for (o in j * n until (j + 1) * n) if (part[o] > 0) { for (e in 0..2) v[3 * o + e] /= part[o]; part[o] /= less * less }
      }
    }
    onwards(v, part, n, n, 0.02f)
    crew.each(n / 47) { t ->
      check()
      val row = ShortArray(3 * SphereChart.N)
      val ons = ByteArray(SphereChart.N)
      for (y in t * 47 * less until (t + 1) * 47 * less) {
        on.get(y, 0, ons)
        if (ons.all { it.toInt() != 0 }) continue
        chart.get(y, 0, row)
        val q = ((y + 0.5f) / less - 0.5f).coerceIn(0f, n - 1.001f)
        val j = q.toInt()
        val f = q - j
        for (x in ons.indices) if (ons[x].toInt() == 0) {
          val p = ((x + 0.5f) / less - 0.5f).coerceIn(0f, n - 1.001f)
          val i = p.toInt()
          val g = p - i
          val a = 3 * (j * n + i)
          val b = a + 3 * n
          for (e in 0..2) row[3 * x + e] = Fine.of((v[a + e] * (1 - g) + v[a + 3 + e] * g) * (1 - f) + (v[b + e] * (1 - g) + v[b + 3 + e] * g) * f)
        }
        chart.put(y, 0, row)
      }
    }
  }

  /** Straight down, where nobody saw the floor: its even tone, round, and the picture fades into it evenly. Gives how many degrees it reaches. */
  private fun feet(chart: Mat, on: Mat): Double = Bag().use { b ->
    val half = 30 * SphereChart.PPD
    val n = 2 * half
    val from = SphereChart.N / 2 - half
    val far = { x: Int, y: Int -> hypot(x + 0.5f - half, y + 0.5f - half) / SphereChart.PPD }
    val all = IntArray(29)
    val good = IntArray(29)
    val ons = ByteArray(n)
    for (y in 0 until n) {
      on.get(y + from, from, ons)
      for (x in 0 until n) {
        val r = far(x, y).toInt()
        if (r < 29) { all[r]++; good[r] += ons[x] }
      }
    }
    val r0 = ((28 downTo 0).firstOrNull { good[it] < 0.985 * all[it] } ?: return@use 0.0) + 1
    val less = 8
    val m = n / less
    val v = FloatArray(m * m * 3)
    val part = FloatArray(m * m)
    val row = ShortArray(3 * n)
    for (y in 0 until n) {
      chart.get(y + from, from, row)
      for (x in 0 until 3 * n) v[3 * (y / less * m + x / 3 / less) + x % 3] += Fine.value(row[x]) / (less * less)
    }
    for (o in part.indices) if (hypot((o % m + 0.5f) * less - half, (o / m + 0.5f) * less - half) / SphereChart.PPD > r0 + 1) part[o] = 1f
    onwards(v, part, m, m, 0f)
    val tone = b.add(Mat(m, m, CvType.CV_32FC3))
    tone.put(0, 0, v)
    Imgproc.GaussianBlur(tone, tone, Size(0.0, 0.0), 2.5 * SphereChart.PPD / less)
    val whole = b.mat()
    Imgproc.resize(tone, whole, Size(n.toDouble(), n.toDouble()), 0.0, 0.0, Imgproc.INTER_CUBIC)
    val q = FloatArray(3 * n)
    for (y in 0 until n) {
      chart.get(y + from, from, row)
      whole.get(y, 0, q)
      for (x in 0 until n) {
        val t = smooth((far(x, y) - r0) / 7)
        if (t < 1) for (e in 0..2) row[3 * x + e] = Fine.of(Fine.value(row[3 * x + e]) * t + q[3 * x + e] * (1 - t))
      }
      chart.put(y + from, from, row)
    }
    r0.toDouble()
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
      val row = ByteArray(level.rgb.cols() * 3)
      val sum = IntArray(lw * 3)
      val rows = j * 8 until min(level.rgb.rows(), j * 8 + 8)
      for (y in rows) { level.rgb.get(y, 0, row); for (x in 0 until lw * 8) for (e in 0..2) sum[3 * (x / 8) + e] += row[3 * x + e].toInt() and 255 }
      val k = 1f / (255 * 8 * (rows.last - rows.first + 1))
      val c = FloatArray(3)
      for (x in 0 until lw) { ycc(sum[3 * x] * k, sum[3 * x + 1] * k, sum[3 * x + 2] * k, c); c.copyInto(less, 3 * (j * lw + x)) }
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
    Imgproc.GaussianBlur(sums, sums, Size(0.0, 0.0), 30.0, 30.0, Core.BORDER_REPLICATE)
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
        val im = FloatArray(tw * th * 3)
        val got = BooleanArray(tw * th)
        val row = ByteArray(3 * w)
        val seen = ByteArray(w)
        for (y in 0 until th) if (chart == null || els[y] > -8) {
          level.rgb.get(y + ay, 0, row)
          level.seen.get(y + ay, 0, seen)
          for (x in 0 until tw) { ycc(row, 3 * col[x], im, 3 * (y * tw + x)); got[y * tw + x] = seen[col[x]].toInt() != 0 }
        }
        // from -2 down the chart comes in, below -8 it is all
        val from = els.indexOfFirst { it < -2 }
        if (chart != null && from >= 0) {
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
          val c = FloatArray(n * tw * 3).also { m.get(0, 0, it) }
          Imgproc.remap(on!!, m, at, none, Imgproc.INTER_NEAREST, Core.BORDER_REPLICATE)
          val o = ByteArray(n * tw).also { m.get(0, 0, it) }
          for (y in from until th) {
            val t = smooth((els[y] + 8) / 6)
            for (x in 0 until tw) {
              val q = y * tw + x
              val p = q - from * tw
              for (e in 0..2) im[3 * q + e] = im[3 * q + e] * t + c[3 * p + e] * (1 - t)
              if (t < 0.5f) got[q] = o[p].toInt() != 0
            }
          }
        }
        val sheet = Look(tw, th)
        sheet.gains(light) { x, y, o -> o[0] = (col[0] + x + 0.5) / s; o[1] = level.top - (y + ay + 0.5) / s }
        // only near its upper end (without a disc: any end) something else than the photo is shown
        for (y in 0 until th) if (els[y] > (if (chart == null) -91f else -3f)) sheet.ends(light, y, els[y]) { ((col[it] + 0.5) / s * 2 - 0.5).toFloat() }
        light.line?.let { l ->
          val end = FloatArray(tw * th)
          for (x in 0 until tw) {
            val u = (col[x] + 0.5) / s * 2 - 0.5
            val i = floor(u).toInt()
            val f = (u - i).toFloat()
            val e = l[(i + W) % W] * (1 - f) + l[(i + 1) % W] * f
            for (y in 0 until th) { end[y * tw + x] = smooth((els[y] - e) / 2.5f); if (els[y] < e) got[y * tw + x] = false }
          }
          sheet.end = end
        }
        paint(im, sheet, 1.0, rim, y0 - ay, x1 - x0, y1 - y0) { y, line -> out.put(y + y0, x0, line) }
        // how much of it is a photo, 4 times smaller
        val part = ByteArray((x1 - x0) / 4)
        for (j in 0 until (y1 - y0 + 3) / 4) {
          val rows = 4 * j until min(y1 - y0, 4 * j + 4)
          for (i in part.indices) {
            var n = 0
            for (y in rows) for (x in 4 * i until 4 * i + 4) if (got[(y + y0 - ay) * tw + x + rim]) n++
            part[i] = (n * 255 / (4 * (rows.last - rows.first + 1))).toByte()
          }
          real.put(j + y0 / 4, x0 / 4, part)
        }
      }
    }
  }

  private fun discTiles(chart: Mat, light: Light, who: ByteArray, out: Mat, on: Mat) {
    val k = DISC / 2 / EDGE / BAND_PX
    val rim = 16
    val part = FloatArray(ON * ON)
    out.setTo(Scalar.all(0.0))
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
        val im = FloatArray(tw * th * 3).also { m.get(0, 0, it) }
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
        paint(im, sheet, k, x0 - ax, y0 - ay, x1 - x0, y1 - y0) { y, line -> out.put(y + y0, x0, line) }
      }
    }
    on.put(0, 0, ByteArray(ON * ON) { (min(part[it], 1f) * 255 + 0.5f).toInt().toByte() })
  }

  /** What [Light] says for each pixel of a tile. */
  private class Look(val w: Int, val h: Int) {
    val gain = FloatArray(w * h)
    val colour = FloatArray(w * h)
    /** how much of the photo is shown, and what else */
    val keep = FloatArray(w * h) { 1f }
    val tone = FloatArray(3 * w * h)
    /** without a disc: 0 = below the line where the picture ends */
    var end: FloatArray? = null

    /** [at]: gives bearing and elevation of a place of the tile. The light changes slowly: asked every 8 px. */
    fun gains(l: Light, at: (x: Double, y: Double, out: DoubleArray) -> Unit) {
      val nx = w / 8 + 2
      val ny = h / 8 + 2
      val a = FloatArray(nx * ny)
      val b = FloatArray(nx * ny)
      val o = DoubleArray(2)
      for (j in 0 until ny) for (i in 0 until nx) {
        at(i * 8.0, j * 8.0, o)
        val u = (o[0] * 2 - 0.5).toFloat()
        val v = ((90 - o[1]) * 2 - 0.5).toFloat().coerceIn(0f, H - 1.001f)
        val c = floor(u).toInt()
        val r = v.toInt()
        val s = u - c
        val t = v - r
        val p = r * W + (c + W) % W
        val q = r * W + (c + 1) % W
        a[j * nx + i] = (l.gain[p] * (1 - s) + l.gain[q] * s) * (1 - t) + (l.gain[p + W] * (1 - s) + l.gain[q + W] * s) * t
        b[j * nx + i] = (l.colour[p] * (1 - s) + l.colour[q] * s) * (1 - t) + (l.colour[p + W] * (1 - s) + l.colour[q + W] * s) * t
      }
      for (y in 0 until h) {
        val r = y / 8 * nx
        val t = (y % 8) / 8f
        for (x in 0 until w) {
          val q = r + x / 8
          val s = (x % 8) / 8f
          gain[y * w + x] = (a[q] * (1 - s) + a[q + 1] * s) * (1 - t) + (a[q + nx] * (1 - s) + a[q + nx + 1] * s) * t
          colour[y * w + x] = (b[q] * (1 - s) + b[q + 1] * s) * (1 - t) + (b[q + nx] * (1 - s) + b[q + nx + 1] * s) * t
        }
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
        keep[q] = k
        for (e in 0..2) tone[3 * q + e] = (l.tone[3 * a + e] * (1 - s) + l.tone[3 * b + e] * s) * (1 - t) + (l.tone[3 * (a + W) + e] * (1 - s) + l.tone[3 * (b + W) + e] * s) * t
      }
    }
  }

  /**
   * The last way of a tile: grain, light, colours. [im]: Y Cr Cb with a margin, changed. [k]: how big a pixel of the band is here. [out] gets each row of the inner part
   * from [x0], [y0], [w] x [h], RGB.
   */
  private fun paint(im: FloatArray, l: Look, k: Double, x0: Int, y0: Int, w: Int, h: Int, out: (Int, ByteArray) -> Unit) = Bag().use { b ->
    calm(im, l.w, l.h, k)
    val y = FloatArray(l.w * l.h)
    for (q in y.indices) {
      val t = l.keep[q]
      if (t < 1) for (e in 0..2) im[3 * q + e] = im[3 * q + e] * t + l.tone[3 * q + e] * (1 - t)
      y[q] = im[3 * q]
    }
    val m = b.add(Mat(l.h, l.w, CvType.CV_32FC1))
    m.put(0, 0, y)
    Imgproc.blur(m, m, odd(5 * k))
    m.get(0, 0, y)
    val end = l.end
    val line = ByteArray(3 * w)
    for (j in 0 until h) {
      for (i in 0 until w) {
        val q = (j + y0) * l.w + i + x0
        var v = max((im[3 * q] - 0.018f) / (1 - 0.018f), 0f) * l.gain[q]
        if (v > 0.75f) v = 0.75f + 0.25f * (1 - exp(-(v - 0.75f) / 0.25f))
        var c = l.colour[q] * (0.45f + 0.55f * smooth(y[q] / 0.11f))
        if (end != null) { val t = end[q]; v = v * t + 0.13f * (1 - t); c *= t }
        val r = (im[3 * q + 1] - 0.5f) * c
        val u = (im[3 * q + 2] - 0.5f) * c
        line[3 * i] = byte(v + 1.403f * r)
        line[3 * i + 1] = byte(v - 0.714f * r - 0.344f * u)
        line[3 * i + 2] = byte(v + 1.773f * u)
      }
      out(j, line)
    }
  }

  /** Less grain where the picture is dark and gets lifted: colour from a wider surrounding, small light steps shrink. */
  private fun calm(im: FloatArray, w: Int, h: Int, k: Double) = Bag().use { b ->
    val n = w * h
    val one = b.add(Mat(h, w, CvType.CV_32FC1))
    val y = FloatArray(n) { im[3 * it] }
    one.put(0, 0, y)
    val m = b.mat()
    val dark = FloatArray(n)
    Imgproc.blur(one, m, odd(9 * k))
    m.get(0, 0, dark)
    var any = false
    for (q in 0 until n) { val d = 1 - smooth((dark[q] - 0.06f) / 0.16f); dark[q] = d; if (d > 0) any = true }
    if (!any) return@use
    val less = b.mat()
    fun soft(from: Mat, s: Double): FloatArray {
      if (s < 3) Imgproc.GaussianBlur(from, m, Size(0.0, 0.0), s * k) else {
        // the same on a picture half as big
        Imgproc.resize(from, less, Size((w / 2).toDouble(), (h / 2).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
        Imgproc.GaussianBlur(less, less, Size(0.0, 0.0), s * k / 2)
        Imgproc.resize(less, m, from.size(), 0.0, 0.0, Imgproc.INTER_LINEAR)
      }
      return FloatArray(n * from.channels()).also { m.get(0, 0, it) }
    }
    val low = soft(one, 1.6)
    one.put(0, 0, low)
    val lower = soft(one, 4.0)
    val all = b.add(Mat(h, w, CvType.CV_32FC3))
    all.put(0, 0, im)
    val wide = soft(all, 5.0)
    val colours = b.add(Mat(h, w, CvType.CV_32FC2))
    val two = FloatArray(2 * n)
    for (q in 0 until n) { two[2 * q] = im[3 * q + 1]; two[2 * q + 1] = im[3 * q + 2] }
    colours.put(0, 0, two)
    val near = soft(colours, 1.5)
    for (q in 0 until n) {
      val g = dark[q]
      if (g <= 0) continue
      val d = y[q] - low[q]
      val a = (wide[3 * q] - y[q]) / 0.03f
      val c = (abs(wide[3 * q + 1] - near[2 * q]) + abs(wide[3 * q + 2] - near[2 * q + 1])) / 0.012f
      val s = a * a + c * c
      if (s < 16) { val t = g * exp(-s); for (e in 1..2) im[3 * q + e] = im[3 * q + e] * (1 - t) + wide[3 * q + e] * t }
      val u = low[q] - lower[q]
      val p = 0.006f * g
      val r = 0.008f * g
      im[3 * q] = lower[q] + u * (u * u / (u * u + p * p + 1e-9f)) + d * (d * d / (d * d + r * r + 1e-9f))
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
    /** px round a tile of the chart: so far the filters of [fused] look */
    private const val RIM = 12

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
    private fun byte(v: Float): Byte = (v.coerceIn(0f, 1f) * 255 + 0.5f).toInt().toByte()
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
      if (left < most * 1e-10) break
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
  private val pics = arrayOfNulls<Mat>(2)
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

  /** Looks for what is round column [x], row [y] of the phone's sheet. Null = nothing is drawn there, or nobody saw it. */
  private fun find(x: Int, y: Int): Step? = Bag().use { b ->
    val s = phone.perDeg
    if (y < HALF || y >= h - HALF) return@use null
    val at = ByteArray(1)
    phone.seen.get(min((y / K * s).toInt(), phone.seen.rows() - 1), Math.floorMod(((x - Q) / K * s).toInt(), phone.seen.cols()), at)
    if (at[0].toInt() == 0) return@use null
    val small = b.add(pics[0]!!.submat(y - HALF, y + HALF + 1, x - HALF, x + HALF + 1))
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

  /** The finds where they are now. One that isn't found again goes with the nearest place within 3 degrees; none there = blank wall, it stays. */
  fun finds(marks: List<SphereMark>): List<SphereMoved> = marks.map { m ->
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
