package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import org.opencv.video.DISOpticalFlow
import java.io.Closeable
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** Which photo shows what, and what the painter needs besides. The Mats belong to who asked. */
internal class SphereCuts(
  /**
   * On the polar sheet ([SphereCompose.PW] x [SphereCompose.PH], row by row; column = bearing x 4, row = (-4 - elevation) x 4): the photo of the floor lap
   * (0..) that is shown there, [SphereCompose.BAND] = the level turn's picture, -1 = nobody saw it. Above the sheet: the band.
   */
  val who: ByteArray,
  /** The same, but the photos go on 3 degrees above the cut round the room, and never -1: what lies under the band's soft end. */
  val under: ByteArray,
  /** For each column of the sheet: the elevation at which the band ends, and over how many degrees it does (final.py: smooth((el - rim) / (4 soft) + 0.5)). */
  val rim: FloatArray, val soft: FloatArray,
  /** For each photo of the floor lap: whether it may be used. The others are left out everywhere, their map shows nothing. */
  val used: BooleanArray,
  /**
   * For the offsets, [SphereCompose.SHEET] x [SphereCompose.SHEET], 2 px a degree, CV_32FC4: Y Cr Cb, each times the part of the place that is seen, and that part.
   * One for each photo of the floor lap and, last, the band.
   */
  val low: List<Mat>,
  /** numbers that say how well it went, for the log */
  val signs: Map<String, Double>,
) : Closeable {
  override fun close() { low.forEach { it.release() } }
}

/**
 * Which photo shows which place: few whole pieces, and cuts where nobody sees them. Then the photos are moved a little so that they meet the band,
 * and the cut between band and photos goes round the room.
 *
 * The same as compose.py of the laptop program, step by step. No Android in here. Photos are counted from the first of the floor lap.
 *
 * [s]: the solve. [sensed]: the photos of the floor lap as the sensors had them (SphereIn.cams from [SphereSolved.level] on).
 * [lit]: a photo of the floor lap with its light put right (SphereLight.correct). It is asked ONCE for each photo that can be trusted, from several threads, and let go
 * of here: whoever wants to paint with it later keeps a copy inside of this function.
 */
internal class SphereCompose(
  private val s: SphereSolved, private val sensed: List<SphereCam>, private val lit: (Int) -> SphereLit,
  private val crew: Crew, private val say: (String) -> Unit, private val check: () -> Unit,
) {
  private val w = s.lens.w
  private val h = s.lens.h
  private val many = s.floor
  private val signs = LinkedHashMap<String, Double>()
  private var since = 0L

  /** How long the parts took, for the log. */
  private fun took(part: String) {
    val now = System.nanoTime()
    signs["ms $part"] = (now - since) / 1_000_000 * 1.0
    since = now
  }

  /**
   * [maps]: of SphereAlign, in px of the whole photo (as SphereLight.solve has them). They are CHANGED here: moved a little where they meet the band; a photo that is not
   * used shows nothing any more. They stay with the caller. [fits]: of SphereAlign too, one for each photo.
   * [band], [seen]: SphereChart.band(level turn, SphereChart.N / 2), RGB and 0 or 1; stay with the caller too.
   * Null = no floor photos to be trusted: the level turn alone. Throws what [check] throws.
   */
  fun run(maps: List<SphereMap>, fits: Array<SphereFit>, band: Mat, seen: Mat): SphereCuts? {
    require(maps.size == many && fits.size == many && band.cols() == HALF && seen.cols() == HALF) { "not one chart" }
    since = System.nanoTime()
    val good = trusted(fits)
    signs["trusted"] = good.count { it }.toDouble()
    if (good.count { it } < LEAST) return null
    for (k in 0 until many) if (!good[k]) maps[k].on.setTo(NOTHING)
    val low = arrayOfNulls<Mat>(many + 1)
    val photos = arrayOfNulls<Mat>(many)
    val sheets = arrayOfNulls<Mat>(many)
    var kept = false
    try {
      Bag().use { b ->
        val polar = b.add(polarMap())
        val strip = b.add(stripMap())
        val level = level(band, seen, polar, strip)
        low[many] = level.low
        check()

        // each photo made small and laid on the sheet
        val drawn = arrayOfNulls<ShortArray>(many)
        val mid = DoubleArray(many)
        crew.each(many) { k ->
          check()
          if (good[k]) {
            val p = lit(k).use { small(it) }
            photos[k] = p
            lay(p, maps[k]).use { l ->
              val sheet = sheet(l, polar)
              sheets[k] = sheet
              drawn[k] = drawing(l, sheet, polar)
              mid[k] = l.mid
            }
          }
        }
        took("lay")
        val dull = dull(drawn)
        blurred(good, dull, drawn, maps)
        drawn.fill(null)
        val use = (0 until many).filter { good[it] }
        signs["used"] = use.size.toDouble()

        took("dull")

        // a photo that stays 0.25 to 0.75 degrees off the band should not meet it
        val away = DoubleArray(many) { ((fits[it].band - 2) / 4).coerceIn(0.0, 1.0) }
        val ring = ring(use.sortedBy { mid[it] }, mid, sheets, level, dull, away) ?: return null

        took("ring")

        // the photos are moved a little where they meet the band, all together: so they still fit each other
        val shown = whoever(ring, sheets, false).who
        for (k in 0 until many) { sheets[k]?.release(); sheets[k] = null } // they are made again after it, and the flow in there needs 200 MB
        for ((turn, most) in doubleArrayOf(1.6, 0.7).withIndex()) {
          check()
          val y = FloatArray(JW * JH)
          val on = BooleanArray(JW * JH)
          val some = (0 until many).filter { k -> photos[k] != null && shown.any { it.toInt() == k } }
          crew.each(some.size) { e ->
            check()
            val k = some[e]
            lay(photos[k]!!, maps[k]).use { onStrip(it, k, shown, strip, y, on) }
          }
          Bag().use { g ->
            val field = g.add(pull(level.y, level.on, y, on, most, turn))
            push(maps, good, field)
          }
        }
        took("join")
        crew.each(many) { k ->
          check()
          low[k] = if (good[k]) lay(photos[k]!!, maps[k]).use { l -> sheets[k] = sheet(l, polar); offsetSheet(l) } else Mat.zeros(SHEET, SHEET, CvType.CV_32FC4)
          photos[k]?.release()
          photos[k] = null
        }
        took("lay again")
        val all = whoever(ring, sheets, true)
        for (k in 0 until many) { sheets[k]?.release(); sheets[k] = null }
        check()
        val cuts = round(all, level, good, low.map { it!! })
        took("round")
        kept = true
        return cuts
      }
    } finally {
      for (m in photos) m?.release()
      for (m in sheets) m?.release()
      if (!kept) for (m in low) m?.release()
    }
  }

  /** Photos whose place is known: found again often enough by the solve, not far from where the sensors had them, and fitting their neighbours in the end. */
  private fun trusted(fits: Array<SphereFit>) = BooleanArray(many) { k ->
    val miss = s.cam.indices.filter { s.cam[it] == s.level + k }.map { s.miss[it].toFloat() }.toFloatArray()
    val a = s.cams[s.level + k].rows
    val b = sensed[k].rows
    var same = 0.0
    for (i in 0 until 9) same += a[i] * b[i]
    val turn = acos(((same - 1) / 2).coerceIn(-1.0, 1.0)) / RAD
    miss.size >= 8 && middle(miss, miss.size) < 4 && turn < 15 && fits[k].miss < 6 && fits[k].many >= 25
  }

  // --- the pictures everything is laid on ---

  /** The polar sheet's places on the half chart. */
  private fun polarMap() = around(PW, PH) { x, y -> way(x, y, PS, PT) }

  /** The same for the strip round the join. */
  private fun stripMap() = around(JW, JH) { x, y -> way(x, y, JP, JT) }

  private val at = ThreadLocal.withInitial { FloatArray(2) }
  private fun way(x: Int, y: Int, per: Int, top: Double): FloatArray {
    val rel = (x + 0.5) / per * RAD
    val r = (90 + top - (y + 0.5) / per) * SphereChart.PPD * HALF / SphereChart.N
    val o = at.get()!!
    o[0] = (HALF / 2.0 + r * sin(rel) - 0.5).toFloat()
    o[1] = (HALF / 2.0 - r * cos(rel) - 0.5).toFloat()
    return o
  }

  private inline fun around(wide: Int, high: Int, job: (Int, Int) -> FloatArray): Mat {
    val m = Mat(high, wide, CvType.CV_32FC2)
    val row = FloatArray(2 * wide)
    for (y in 0 until high) {
      for (x in 0 until wide) { val p = job(x, y); row[2 * x] = p[0]; row[2 * x + 1] = p[1] }
      m.put(y, 0, row)
    }
    return m
  }

  /** The level turn's picture: on the polar sheet ([shown] = Y^0.6, Cr, Cb), on the strip (only Y), and for the offsets. */
  private class Level(val shown: FloatArray, val seen: BooleanArray, val y: FloatArray, val on: BooleanArray, val low: Mat)

  private fun level(band: Mat, seen: Mat, polar: Mat, strip: Mat): Level = Bag().use { b ->
    val ycc = b.add(SphereLight.ycc(band))
    val none = b.mat()
    val t = b.mat()
    Imgproc.remap(ycc, t, polar, none, Imgproc.INTER_LINEAR)
    val shown = FloatArray(3 * PW * PH).also { t.get(0, 0, it) }
    for (i in 0 until PW * PH) shown[3 * i] = bright(shown[3 * i])
    Imgproc.remap(seen, t, polar, none, Imgproc.INTER_NEAREST)
    val three = b.add(Mat.ones(3, 3, CvType.CV_8U))
    val less = b.mat()
    Imgproc.erode(t, less, three, Point(-1.0, -1.0), 1, Core.BORDER_REPLICATE)
    val on = yes(less)

    val y = b.mat()
    Core.extractChannel(ycc, y, 0)
    val ys = b.mat()
    Imgproc.remap(y, ys, strip, none, Imgproc.INTER_LINEAR)
    Imgproc.remap(seen, t, strip, none, Imgproc.INTER_NEAREST)
    val low = FloatArray(4 * SHEET * SHEET)
    val row = FloatArray(3 * HALF)
    val ok = ByteArray(HALF)
    for (j in 0 until HALF) {
      ycc.get(j, 0, row)
      seen.get(j, 0, ok)
      for (i in 0 until HALF) if (ok[i].toInt() != 0) {
        val o = 4 * (j / LESS * SHEET + i / LESS)
        for (e in 0..2) low[o + e] += row[3 * i + e] * SHARE
        low[o + 3] += SHARE
      }
    }
    Level(shown, on, floats(ys), yes(t), mat(low, SHEET, SHEET, 4))
  }

  /** A photo half as big, 16 bit: Y Cr Cb times [FINE], and the degrees from the mirrored torch times [DEGREE]. Less than 0 there = not seen. */
  private fun small(p: SphereLit): Mat = Bag().use { b ->
    val size = Size(w / 2.0, h / 2.0)
    val a = b.mat()
    val g = b.mat()
    Imgproc.resize(p.ycc, a, size, 0.0, 0.0, Imgproc.INTER_AREA)
    Imgproc.resize(p.glare, g, size, 0.0, 0.0, Imgproc.INTER_AREA)
    val row = FloatArray(3 * (w / 2))
    val glare = FloatArray(w / 2)
    val to = ShortArray(4 * (w / 2))
    val out = Mat(h / 2, w / 2, CvType.CV_16SC4)
    for (y in 0 until h / 2) {
      a.get(y, 0, row)
      g.get(y, 0, glare)
      for (x in glare.indices) {
        val fine = (row[3 * x] + row[3 * x + 1] + row[3 * x + 2] + glare[x]).isFinite()
        for (e in 0..2) to[4 * x + e] = if (fine) short(row[3 * x + e] * FINE) else 0
        to[4 * x + 3] = if (fine) short(glare[x] * DEGREE) else Short.MIN_VALUE
      }
      out.put(y, 0, to)
    }
    out
  }

  /**
   * A photo on its part of the half chart, from [x0], [y0] on ([wide] x [high]): as [small] has it. [on]: where it shows something. [fill]: what it would have further out.
   * [mid]: the bearing of its middle.
   */
  private class Laid(val pic: Mat, val on: Mat, val x0: Int, val y0: Int, val wide: Int, val high: Int, val fill: Scalar, val mid: Double) : Closeable {
    override fun close() { pic.release(); on.release() }
  }

  private fun lay(photo: Mat, map: SphereMap): Laid = Bag().use { b ->
    val n = SphereChart.SMALL
    // only the part of the chart where it lies, with room for the blurs: a third of the work and of the memory
    var x0 = n
    var y0 = n
    var x1 = -1
    var y1 = -1
    val line = ByteArray(n)
    for (y in 0 until n) {
      map.on.get(y, 0, line)
      for (x in 0 until n) if (line[x].toInt() != 0) { x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = y }
    }
    if (x1 < 0) { x0 = n / 2; x1 = x0; y0 = x0; y1 = x0 }
    x0 = max(0, x0 * 2 - ROOM) / LESS * LESS
    y0 = max(0, y0 * 2 - ROOM) / LESS * LESS
    val wide = (min(HALF, x1 * 2 + 2 + ROOM) - x0 + LESS - 1) / LESS * LESS
    val high = (min(HALF, y1 * 2 + 2 + ROOM) - y0 + LESS - 1) / LESS * LESS

    val move = b.add(Mat(2, 3, CvType.CV_64F))
    move.put(0, 0, 0.5, 0.0, (x0 + 0.5) / 2 - 0.5, 0.0, 0.5, (y0 + 0.5) / 2 - 0.5)
    val size = Size(wide.toDouble(), high.toDouble())
    val how = Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP
    val at = b.mat()
    Imgproc.warpAffine(map.at, at, move, size, how, Core.BORDER_REPLICATE)
    val f = b.mat()
    val sure = b.mat()
    map.on.convertTo(f, CvType.CV_32F)
    Imgproc.warpAffine(f, sure, move, size, how)
    val on = b.add(Mat(high, wide, CvType.CV_8UC1))
    val xy = FloatArray(2 * wide)
    val part = FloatArray(wide)
    val ok = ByteArray(wide)
    var best = Double.MAX_VALUE
    var mid = 0.0
    for (y in 0 until high) {
      at.get(y, 0, xy)
      sure.get(y, 0, part)
      for (x in 0 until wide) {
        val u = xy[2 * x]
        val v = xy[2 * x + 1]
        val yes = part[x] > 0.99f && u > 6 && u < w - 7 && v > 6 && v < h - 7
        ok[x] = if (yes) 1 else 0
        if (yes) {
          val d = hypot(u - w / 2.0, v - h * 0.45)
          if (d < best) { best = d; mid = atan2(x0 + x - HALF / 2.0, HALF / 2.0 - y0 - y) / RAD }
        }
      }
      on.put(y, 0, ok)
    }
    at.convertTo(at, -1, 0.5, -0.25) // the photo is half as big
    val none = b.mat()
    val pic = b.mat()
    Imgproc.remap(photo, pic, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    val corner = ShortArray(4)
    photo.get(0, 0, corner)
    val fill = Scalar(DoubleArray(4) { corner[it].toDouble() })
    Laid(b.keep(pic), b.keep(on), x0, y0, wide, high, fill, if (mid < 0) mid + 360 else mid)
  }

  /** The places of [to] in the part of the chart that [l] is. */
  private fun Bag.inside(to: Mat, l: Laid): Mat = mat().also { Core.subtract(to, Scalar(l.x0.toDouble(), l.y0.toDouble()), it) }

  /** On the polar sheet, 16 bit: Y^0.6 (as bright as it is shown in the end), Cr, Cb, all a little soft, times [FINE]; degrees from the mirrored torch times [DEGREE], -1 = not seen. */
  private fun sheet(l: Laid, polar: Mat): Mat = Bag().use { b ->
    val at = b.inside(polar, l)
    val none = b.mat()
    val f = b.mat()
    val t = b.mat()
    val on = b.mat()
    l.pic.convertTo(f, CvType.CV_32F)
    Imgproc.remap(f, t, at, none, Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, l.fill)
    Imgproc.remap(l.on, on, at, none, Imgproc.INTER_NEAREST)
    Imgproc.GaussianBlur(t, f, Size(0.0, 0.0), 1.0)
    val out = Mat(PH, PW, CvType.CV_16SC4)
    val row = FloatArray(4 * PW)
    val sharp = FloatArray(4 * PW)
    val ok = ByteArray(PW)
    val to = ShortArray(4 * PW)
    var last = 0f
    var lastBright = 0f
    for (y in 0 until PH) {
      f.get(y, 0, row)
      t.get(y, 0, sharp)
      on.get(y, 0, ok)
      for (x in 0 until PW) {
        val v = row[4 * x]
        if (v != last) { last = v; lastBright = bright(v / FINE) * FINE }
        to[4 * x] = short(lastBright)
        to[4 * x + 1] = short(row[4 * x + 1])
        to[4 * x + 2] = short(row[4 * x + 2])
        val g = sharp[4 * x + 3]
        to[4 * x + 3] = if (ok[x].toInt() != 0 && g >= 0) short(g) else -1
      }
      out.put(y, 0, to)
    }
    out
  }

  /** How much fine drawing there is, on the polar sheet, times [DRAW]; -1 = not seen. From the half chart: moving the phone wipes out just that. */
  private fun drawing(l: Laid, sheet: Mat, polar: Mat): ShortArray = Bag().use { b ->
    val y = b.mat()
    Core.extractChannel(l.pic, y, 0)
    val from = ShortArray(l.wide * l.high).also { y.get(0, 0, it) }
    val a = FloatArray(from.size) { bright(from[it] / FINE) }
    val f = b.add(mat(a, l.wide, l.high))
    val dx = b.mat()
    val dy = b.mat()
    Imgproc.Sobel(f, dx, CvType.CV_32F, 1, 0)
    Imgproc.Sobel(f, dy, CvType.CV_32F, 0, 1)
    Core.multiply(dx, dx, dx)
    Core.multiply(dy, dy, dy)
    Core.add(dx, dy, dx)
    Imgproc.blur(dx, dy, Size(21.0, 21.0))
    val none = b.mat()
    val out = b.mat()
    Imgproc.remap(dy, out, b.inside(polar, l), none, Imgproc.INTER_LINEAR)
    val e = floats(out)
    val row = ShortArray(4 * PW)
    val to = ShortArray(PW * PH)
    for (j in 0 until PH) {
      sheet.get(j, 0, row)
      for (i in 0 until PW) to[j * PW + i] = if (row[4 * i + 3] < 0) -1 else short(sqrt(max(e[j * PW + i], 0f)) * DRAW)
    }
    to
  }

  /** The photo made small for the offsets: see [SphereCuts.low]. */
  private fun offsetSheet(l: Laid): Mat {
    val low = FloatArray(4 * SHEET * SHEET)
    val row = ShortArray(4 * l.wide)
    val ok = ByteArray(l.wide)
    for (j in 0 until l.high) {
      l.pic.get(j, 0, row)
      l.on.get(j, 0, ok)
      for (i in 0 until l.wide) if (ok[i].toInt() != 0 && row[4 * i + 3] >= 0) {
        val o = 4 * ((l.y0 + j) / LESS * SHEET + (l.x0 + i) / LESS)
        for (e in 0..2) low[o + e] += row[4 * i + e] / FINE * SHARE
        low[o + 3] += SHARE
      }
    }
    return mat(low, SHEET, SHEET, 4)
  }

  // --- which photos may be used ---

  /** 0..1 for each photo: how much less drawing it shows than the others of the same places. It was moved while it was taken. */
  private fun dull(drawn: Array<ShortArray?>): DoubleArray {
    val ratios = DoubleArray(many)
    crew.each(many) { k ->
      val a = drawn[k]
      val ratio = FloatArray(PW * PH)
      val all = ArrayList<Float>()
      if (a != null) for (j in 0 until many) {
        check()
        val b = drawn[j]
        if (j == k || b == null) continue
        var n = 0
        for (i in a.indices) {
          val u = a[i].toInt()
          val v = b[i].toInt()
          if (u >= 0 && v >= 0 && max(u, v) > 0.25f * DRAW) ratio[n++] = u / max(v.toFloat(), 1e-3f * DRAW)
        }
        if (n > 300) all.add(middle(ratio, n).toFloat())
      }
      val r = if (all.isEmpty()) 1.0 else middle(all.toFloatArray(), all.size)
      ratios[k] = r
    }
    say("sphere: drawing " + ratios.joinToString(" ") { "%.2f".format(it) })
    return DoubleArray(many) { ((0.8 - ratios[it]) / 0.25).coerceIn(0.0, 1.0) }
  }

  /** Blurred photos are left out if the others see all that they see. */
  private fun blurred(good: BooleanArray, dull: DoubleArray, drawn: Array<ShortArray?>, maps: List<SphereMap>) {
    val use = good.copyOf()
    for (k in 0 until many) {
      val a = drawn[k]
      if (dull[k] <= 0.8 || a == null) continue
      var all = 0
      var too = 0
      for (i in a.indices) if (a[i] >= 0) {
        all++
        for (j in 0 until many) if (j != k && use[j] && drawn[j]!![i] >= 0) { too++; break }
      }
      if (too > 0.97 * all && good.count { it } > LEAST) {
        good[k] = false
        maps[k].on.setTo(NOTHING)
        say("sphere: blurred, left out ${s.cams[s.level + k].name}")
      }
    }
  }

  // --- the cuts between the photos ---

  /**
   * What a cut costs at each place of two pictures (Y^0.6, Cr, Cb): how different the two are, more where there is an edge or a thing. [things], [k]: how dear
   * the surroundings of a thing are, and how wide they are. [unlike] is wanted too, and shares the work.
   */
  private fun differ(a: FloatArray, b: FloatArray, wide: Int, high: Int, things: Float, k: Int): FloatArray = Bag().use { g ->
    val n = wide * high
    val d = FloatArray(n) {
      val i = 3 * it
      abs(a[i] - b[i]) + 0.8f * 1.5f * (abs(a[i + 1] - b[i + 1]) + abs(a[i + 2] - b[i + 2]))
    }
    val dm = g.add(mat(d, wide, high))
    Imgproc.blur(dm, dm, Size(5.0, 5.0))
    dm.get(0, 0, d)
    val ea = edges(g, FloatArray(n) { a[3 * it] }, wide, high)
    val eb = edges(g, FloatArray(n) { b[3 * it] }, wide, high)
    val most = FloatArray(n) { max(ea[it], eb[it]) }
    val m = g.add(mat(most, wide, high))
    Imgproc.blur(m, m, Size(k.toDouble(), k.toDouble()))
    val round = floats(m)
    FloatArray(n) {
      val v = max(d[it] - 0.012f, 0f)
      0.002f + v + 25 * v * v + 0.2f * min(ea[it], eb[it]) + 0.5f * most[it] + things * max(round[it] - 0.012f, 0f)
    }
  }

  private fun edges(g: Bag, y: FloatArray, wide: Int, high: Int): FloatArray {
    val m = g.add(mat(y, wide, high))
    val e = g.mat()
    Imgproc.Sobel(m, e, CvType.CV_32F, 1, 0, 3, 0.25)
    val dx = floats(e)
    Imgproc.Sobel(m, e, CvType.CV_32F, 0, 1, 3, 0.25)
    e.get(0, 0, y)
    for (i in y.indices) y[i] = sqrt(y[i] * y[i] + dx[i] * dx[i])
    return y
  }

  /** 0..1.4: a pattern is there and the two don't show it in the same place. Cut there, and a thing comes twice, or half. [a], [b]: Y^0.6 */
  private fun unlike(a: FloatArray, b: FloatArray, wide: Int, high: Int, k: Int): FloatArray = Bag().use { g ->
    val size = Size(k.toDouble(), k.toDouble())
    val m = g.add(Mat(high, wide, CvType.CV_32F))
    fun box(v: FloatArray): FloatArray { m.put(0, 0, v); Imgproc.blur(m, m, size); m.get(0, 0, v); return v }
    val aa = box(FloatArray(a.size) { a[it] * a[it] })
    val bb = box(FloatArray(a.size) { b[it] * b[it] })
    val ab = box(FloatArray(a.size) { a[it] * b[it] })
    val ma = box(a.copyOf())
    val mb = box(b.copyOf())
    for (i in ab.indices) {
      val va = max(aa[i] - ma[i] * ma[i], 0f)
      val vb = max(bb[i] - mb[i] * mb[i], 0f)
      val like = (ab[i] - ma[i] * mb[i]) / sqrt(max(va * vb, 1e-7f))
      ab[i] = ((sqrt(max(va, vb)) - 0.012f) / 0.02f).coerceIn(0f, 1f) * ((0.9f - like) / 0.5f).coerceIn(0f, 1.4f)
    }
    ab
  }

  /** The cheapest way down the rows of [cost], at most [step] of the row aside: its columns, and the price. */
  private fun cheapest(cost: FloatArray, wide: Int, high: Int, step: IntArray): Pair<IntArray, Double> {
    val a = cost.copyOf()
    val from = ByteArray(wide * high)
    for (y in 1 until high) {
      val up = (y - 1) * wide
      val o = y * wide
      for (x in 0 until wide) {
        var best = a[up + x]
        var arg = 0
        for (q in 1..step[y]) {
          if (x >= q) { val v = a[up + x - q] + ASIDE[q]; if (v < best) { best = v; arg = -q } }
          if (x + q < wide) { val v = a[up + x + q] + ASIDE[q]; if (v < best) { best = v; arg = q } }
        }
        a[o + x] += best
        from[o + x] = arg.toByte()
      }
    }
    val end = (high - 1) * wide
    var c = 0
    for (x in 1 until wide) if (a[end + x] < a[end + c]) c = x
    val price = a[end + c].toDouble()
    val out = IntArray(high)
    for (y in high - 1 downTo 0) { out[y] = c; c += from[y * wide + c] }
    return out to price
  }

  /** The cut between two photos: [col] = its first column on the sheet, [wide] columns further it ends; [way] = the last column of the first photo, in each row. */
  private class Cut(val col: Int, val wide: Int, val way: IntArray, val price: Double)

  /**
   * Which photos, and where one ends and the next begins: the photo of each place of the sheet. [order]: those that may be used, by their bearing [mid].
   * Null = no closed ring.
   */
  private fun ring(order: List<Int>, mid: DoubleArray, sheets: Array<Mat?>, level: Level, dull: DoubleArray, away: DoubleArray): ByteArray? {
    val m = order.size
    val over = DoubleArray(PH) { 90 + PT - (it + 0.5) / PS } // degrees from straight down
    val arc = FloatArray(PH) { max(sin(over[it] * RAD), 0.02).toFloat() }
    val step = IntArray(PH) { min(ceil(1 / max(sin(over[it] * RAD), 0.02)), 14.0).toInt() }
    val feet = FloatArray(PH) { ((over[it] - 16) / 6).coerceIn(0.0, 1.0).toFloat() } // near the feet all are laid over each other anyway
    val near = FloatArray(PH) { exp(-0.5 * sq((over[it] - 90 + 36) / 5)).toFloat() } // round the join a photo should show what the band shows

    Bag().use { b ->
      // what it costs to show a place of a photo at all
      val bright = FloatArray(PW * PH) { level.shown[3 * it] }
      val bad = Array(m) { b.add(Mat(PH, PW, CvType.CV_32F)) }
      crew.each(m) { e ->
        check()
        val k = order[e]
        val sheet = ShortArray(4 * PW * PH).also { sheets[k]!!.get(0, 0, it) }
        val cost = unlike(bright, FloatArray(PW * PH) { sheet[4 * it] / FINE }, PW, PH, 9)
        for (y in 0 until PH) {
          val each = (0.5 * dull[k] + 1.5 * near[y] * away[k]).toFloat()
          for (x in 0 until PW) {
            val i = y * PW + x
            val g = sheet[4 * i + 3]
            val t = if (g < 0) 1f else min(1.5f * exp(-0.5f * (g / DEGREE / 3.5f) * (g / DEGREE / 3.5f)), 1f) // near the mirrored torch it is dear
            cost[i] = t * feet[y] + (if (g >= 0 && level.seen[i]) JOIN * near[y] * cost[i] else 0f) + each
          }
        }
        bad[e].put(0, 0, cost)
      }

      val cuts = arrayOfNulls<Cut>(3 * m)
      crew.each(3 * m) { e ->
        check()
        val a = e / 3
        val c = (a + 1 + e % 3) % m
        val i = order[a]
        val j = order[c]
        val from = (mid[i] * PS).toInt()
        val wide = (((mid[j] - mid[i]) % 360 + 360) % 360 * PS).toInt()
        if (wide <= 85 * PS && wide >= 4) {
          val cost = between(sheets[i]!!, sheets[j]!!, bad[a], bad[c], from, wide, arc, feet)
          val (way, price) = cheapest(cost, wide, PH, step)
          cuts[e] = Cut(from, wide, way, price)
        }
      }

      // the cheapest ring of photos
      var best: IntArray? = null
      var bestPrice = Double.MAX_VALUE
      for (first in 0 until min(3, m)) {
        val price = DoubleArray(m + 1) { Double.MAX_VALUE }
        val before = IntArray(m + 1)
        price[0] = 0.0
        for (a in 0 until m) if (price[a] < Double.MAX_VALUE) for (q in 1..3) {
          val c = cuts[3 * ((first + a) % m) + q - 1] ?: continue
          if (a + q > m) continue
          val v = price[a] + c.price + 0.3
          if (v < price[a + q]) { price[a + q] = v; before[a + q] = a }
        }
        if (price[m] < bestPrice) {
          bestPrice = price[m]
          val way = ArrayList<Int>()
          var a = m
          while (a > 0) { way.add(first + a); a = before[a] }
          way.add(first)
          best = way.reversed().toIntArray()
        }
      }
      if (best == null) return null

      val lab = ByteArray(PW * PH) { -1 }
      for (e in 0 until best.size - 1) {
        val a = best[e] % m
        val c = cuts[3 * a + best[e + 1] - best[e] - 1]!!
        val one = order[a].toByte()
        val next = order[best[e + 1] % m].toByte()
        for (y in 0 until PH) for (x in 0 until c.wide) lab[y * PW + (c.col + x) % PW] = if (x <= c.way[y]) one else next
      }
      // columns lost between two windows by rounding
      for (x in 0 until PW) if (lab[x] < 0) for (y in 0 until PH) lab[y * PW + x] = lab[y * PW + (x + PW - 1) % PW]
      signs["photos"] = best.size - 1.0
      signs["ring"] = bestPrice
      say("sphere: ring of ${best.dropLast(1).joinToString(" ") { order[it % m].toString() }}, costs %.1f".format(bestPrice))
      return lab
    }
  }

  /** What a cut costs at each place between the middles of two photos: [wide] columns from [from] on. */
  private fun between(first: Mat, second: Mat, badA: Mat, badB: Mat, from: Int, wide: Int, arc: FloatArray, feet: FloatArray): FloatArray = Bag().use { g ->
    val n = wide * PH
    val a = FloatArray(3 * n)
    val b = FloatArray(3 * n)
    val oa = BooleanArray(n)
    val ob = BooleanArray(n)
    val both = ByteArray(n)
    val u = FloatArray(n)
    val row = ShortArray(4 * PW)
    val cost = FloatArray(PW)
    fun read(m: Mat, y: Int, to: FloatArray, on: BooleanArray) {
      m.get(y, 0, row)
      for (x in 0 until wide) {
        val i = 4 * ((from + x) % PW)
        val o = y * wide + x
        for (e in 0..2) to[3 * o + e] = row[i + e] / FINE
        on[o] = row[i + 3] >= 0
      }
    }
    for (y in 0 until PH) {
      read(first, y, a, oa)
      read(second, y, b, ob)
      val o = y * wide
      var none = 0
      for (i in o until o + wide) { if (oa[i] && ob[i]) both[i] = 1; if (!oa[i] && !ob[i]) none++ }
      // left of the cut the first is shown, right of it the second
      var sum = 0f
      badA.get(y, 0, cost)
      for (x in 0 until wide) { if (oa[o + x] || ob[o + x]) sum += cost[(from + x) % PW]; u[o + x] = sum }
      sum = 0f
      badB.get(y, 0, cost)
      for (x in wide - 1 downTo 0) {
        if (oa[o + x] || ob[o + x]) sum += cost[(from + x) % PW]
        u[o + x] = none * feet[y] * 0.5f + 0.5f * (u[o + x] + sum) * arc[y]
      }
    }
    val inner = g.add(Mat(PH, wide, CvType.CV_8UC1))
    inner.put(0, 0, both)
    val five = g.add(Mat.ones(5, 5, CvType.CV_8U))
    Imgproc.erode(inner, inner, five)
    val well = ByteArray(n).also { inner.get(0, 0, it) }
    val d = differ(a, b, wide, PH, 2f, 9)
    val un = unlike(FloatArray(n) { a[3 * it] }, FloatArray(n) { b[3 * it] }, wide, PH, 9)
    for (y in 0 until PH) {
      val low = PT - (y + 0.5) / PS < -28 // above that the band shows it anyway
      for (i in y * wide until (y + 1) * wide) {
        var c = if (well[i].toInt() != 0) d[i] else if (!oa[i] && !ob[i]) 0.02f else 0.12f
        if (both[i].toInt() != 0) c += WEIGHT * un[i]
        c *= 0.3f + arc[y]
        d[i] = if (low) c + 0.15f * u[i] else c * 0.02f
      }
    }
    d
  }

  /** [who] shows each place now; [shown]: the picture that makes, Y^0.6 Cr Cb; [on]: where it shows anything. */
  private class All(val who: ByteArray, val shown: FloatArray, val on: BooleanArray)

  /** Below the feet and at the photos' lower ends: whoever sees it furthest from its mirrored torch. [picture]: that is wanted too. */
  private fun whoever(lab: ByteArray, sheets: Array<Mat?>, picture: Boolean): All {
    val who = lab.copyOf()
    val shown = FloatArray(if (picture) 3 * PW * PH else 0)
    val on = BooleanArray(PW * PH)
    val rows = Array(many) { if (sheets[it] == null) null else ShortArray(4 * PW) }
    for (y in 0 until PH) {
      for (k in 0 until many) rows[k]?.let { sheets[k]!!.get(y, 0, it) }
      for (x in 0 until PW) {
        val i = y * PW + x
        val e = 4 * x
        if ((rows.getOrNull(lab[i].toInt())?.get(e + 3) ?: -1) < 0) {
          var most = 0
          for (k in 0 until many) { val g = (rows[k] ?: continue)[e + 3].toInt(); if (g > most) { most = g; who[i] = k.toByte() } }
        }
        val r = rows.getOrNull(who[i].toInt()) ?: continue
        on[i] = r[e + 3] >= 0
        if (picture) for (q in 0..2) shown[3 * i + q] = r[e + q] / FINE
      }
    }
    return All(who, shown, on)
  }

  // --- the small shift at the join ---

  /** The strip as the chosen photos show it: where photo [k] is shown, its Y goes into [to]. */
  private fun onStrip(l: Laid, k: Int, who: ByteArray, strip: Mat, to: FloatArray, on: BooleanArray) = Bag().use { b ->
    val at = b.inside(strip, l)
    val none = b.mat()
    val y = b.mat()
    val ys = b.mat()
    val ok = b.mat()
    Core.extractChannel(l.pic, y, 0)
    y.convertTo(y, CvType.CV_32F, 1.0 / FINE)
    Imgproc.remap(y, ys, at, none, Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, Scalar.all(l.fill.`val`[0] / FINE))
    Imgproc.remap(l.on, ok, at, none, Imgproc.INTER_NEAREST)
    val row = FloatArray(JW)
    val yes = ByteArray(JW)
    val per = JP / PS
    val down = ((PT - JT) * PS).toInt()
    for (j in 0 until JH) {
      ys.get(j, 0, row)
      ok.get(j, 0, yes)
      val o = (down + j / per) * PW
      for (i in 0 until JW) if (who[o + i / per].toInt() == k) {
        to[j * JW + i] = row[i]
        on[j * JW + i] = yes[i].toInt() != 0
      }
    }
  }

  /** A wide blur, on a smaller picture; goes on round the room. */
  private fun wide(a: Mat, s: Double): Mat = Bag().use { b ->
    val p = (3 * s).toInt() / 8 * 8 + 8
    val q = b.mat()
    Core.copyMakeBorder(a, q, 0, 0, p, p, Core.BORDER_WRAP)
    val k = max(1, (s / 3).toInt())
    if (k > 1) {
      val less = b.mat()
      Imgproc.resize(q, less, Size((q.cols() / k).toDouble(), (q.rows() / k).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
      Imgproc.GaussianBlur(less, less, Size(0.0, 0.0), s / k)
      Imgproc.resize(less, q, q.size(), 0.0, 0.0, Imgproc.INTER_LINEAR)
    } else Imgproc.GaussianBlur(q, q, Size(0.0, 0.0), s)
    b.add(q.colRange(p, p + a.cols())).clone()
  }

  /** The same contrast everywhere on the strip, around 128. [ok]: 1 where both pictures show something, [much]: how much of it is near. */
  private fun calm(y: FloatArray, ok: Mat, much: Mat): Mat = Bag().use { b ->
    val t = b.mat()
    val f = b.add(mat(FloatArray(y.size) { bright(y[it]) * 255 }, JW, JH))
    Core.copyMakeBorder(f, t, 0, 0, SIDE, SIDE, Core.BORDER_WRAP)
    Imgproc.GaussianBlur(t, t, Size(0.0, 0.0), 0.7)
    val m = b.mat()
    fun soft() { Imgproc.GaussianBlur(m, m, Size(0.0, 0.0), 12.0); Core.divide(m, much, m) }
    Core.multiply(t, ok, m)
    soft()
    Core.subtract(t, m, t)
    Core.multiply(t, ok, t)
    Core.multiply(t, t, m)
    soft()
    val d = floats(t)
    val v = floats(m)
    for (i in d.indices) d[i] = (d[i] / (sqrt(max(v[i], 0f)) + 3)).coerceIn(-3f, 3f) * 40 + 128
    mat(d, t.cols(), t.rows())
  }

  private fun cut8(a: FloatArray, wide: Int, high: Int) = Mat(high, wide, CvType.CV_8UC1).also { it.put(0, 0, ByteArray(a.size) { i -> a[i].toInt().toByte() }) }

  /**
   * How far the photos ([b], where [ob]) lie from the band ([a], where [oa]) on the strip, smooth: b(x + step) = a(x), in px of the strip. Follows only what is
   * surely the same, at most [most] degrees.
   */
  private fun pull(a: FloatArray, oa: BooleanArray, b: FloatArray, ob: BooleanArray, most: Double, turn: Int): Mat = Bag().use { g ->
    val wide = JW + 2 * SIDE
    val n = wide * JH
    val ok = g.mat()
    g.add(mat(FloatArray(JW * JH) { if (oa[it] && ob[it]) 1f else 0f }, JW, JH)).let { Core.copyMakeBorder(it, ok, 0, 0, SIDE, SIDE, Core.BORDER_WRAP) }
    val much = g.mat()
    Imgproc.GaussianBlur(ok, much, Size(0.0, 0.0), 12.0)
    Core.max(much, Scalar.all(1e-3), much)
    val calm = arrayOfNulls<Mat>(2)
    try { crew.each(2) { calm[it] = calm(if (it == 0) a else b, ok, much) } } finally { for (m in calm) m?.let { g.add(it) } }
    val ma = calm[0]!!
    val mb = calm[1]!!
    g.drop(much)
    check()

    val flow = g.mat()
    val dis = DISOpticalFlow.create(DISOpticalFlow.PRESET_MEDIUM)
    dis.finestScale = 0
    dis.calc(g.add(cut8(floats(ma), wide, JH)), g.add(cut8(floats(mb), wide, JH)), flow)
    dis.collectGarbage()
    java.lang.ref.Reference.reachabilityFence(dis) // not freed as garbage while it still works
    check()
    val f = floats(flow)
    val to = FloatArray(2 * n) { f[it] + if (it % 2 == 0) it / 2 % wide else it / 2 / wide }
    flow.put(0, 0, to)
    val none = g.mat()
    val moved = g.mat()
    Imgproc.remap(mb, moved, flow, none, Imgproc.INTER_LINEAR)
    val there = g.mat()
    Imgproc.remap(ok, there, flow, none, Imgproc.INTER_LINEAR)
    Core.multiply(there, ok, there)
    val nine = g.add(Mat.ones(9, 9, CvType.CV_8U))
    Imgproc.erode(there, there, nine)

    // does it look alike there?
    val t = g.mat()
    fun box(p: Mat, q: Mat?): FloatArray {
      if (q == null) Imgproc.blur(p, t, Size(13.0, 13.0)) else { Core.multiply(p, q, t); Imgproc.blur(t, t, Size(13.0, 13.0)) }
      return floats(t)
    }
    val sure = box(ma, moved)
    run {
      val aa = box(ma, ma)
      val bb = box(moved, moved)
      val sa = box(ma, null)
      val sb = box(moved, null)
      val o = floats(there)
      for (i in 0 until n) {
        val like = (sure[i] - sa[i] * sb[i]) / sqrt(max((aa[i] - sa[i] * sa[i]) * (bb[i] - sb[i] * sb[i]), 1f))
        sure[i] = if (o[i] > 0.9f && like.isFinite()) ((like - 0.75f) / 0.2f).coerceIn(0f, 1f) else 0f
      }
    }
    Imgproc.Sobel(ma, t, CvType.CV_32F, 1, 0, 3, 1 / 8.0)
    val gx = floats(t)
    Imgproc.Sobel(ma, t, CvType.CV_32F, 0, 1, 3, 1 / 8.0)
    val gy = floats(t)

    // the last row both show, for each column
    val end = IntArray(JW) { x -> var y = JH - 1; while (y > 0 && !(oa[y * JW + x] && ob[y * JW + x])) y--; y }
    val reach = (most * JP).toFloat()
    val out = FloatArray(2 * JW * JH)
    crew.each(2) { e ->
      check()
      val own = if (e == 0) gx else gy
      val other = if (e == 0) gy else gx
      val c = FloatArray(n)
      val v = FloatArray(n)
      for (i in 0 until n) if (sure[i] > 0) {
        val s1 = f[2 * i + e]
        val s2 = f[2 * i + 1 - e]
        val q = own[i]
        val near = hypot(s1, s2) < reach
        // a line that is too far off along itself: only the way across it counts
        val across = if (near) s1 else s1 + s2 * other[i] * q / max(q * q, 1f)
        if (!near && !(abs(q) > 2 * abs(other[i]) && abs(across) < reach && abs(s2) < 4 * JP)) continue
        // a line says nothing about the way along it: each way has its own weight
        c[i] = sure[i] * min(q * q / 900, 1f)
        v[i] = c[i] * across
      }
      // up and down only slowly from left to right: a level bar stays straight
      val u = e + 1.0
      Bag().use { b2 ->
        val cm = b2.add(mat(c, wide, JH))
        val vm = b2.add(mat(v, wide, JH))
        for (m in arrayOf(cm, vm)) Imgproc.blur(m, m, Size(1.0, (5 * JP or 1).toDouble()), Point(-1.0, -1.0), Core.BORDER_CONSTANT)
        val sum = b2.add(Mat.zeros(JH, wide, CvType.CV_32F))
        val all = b2.add(Mat(JH, wide, CvType.CV_32F, Scalar(0.0004)))
        for ((far, weight) in arrayOf(3 * u * JP to 1.0, 7 * u * JP to 0.1, 14.0 * JP to 0.02)) {
          val p = b2.add(wide(cm, far))
          Core.scaleAdd(p, weight, all, all)
          b2.drop(p)
          val q = b2.add(wide(vm, far))
          Core.scaleAdd(q, weight, sum, sum)
          b2.drop(q)
        }
        Core.divide(sum, all, sum)
        val field = floats(sum)
        // below the band it fades out evenly over FADE degrees: a straight edge that is moved stays as good as straight
        val last = IntArray(JW) { max(end[it] - (1.5 * JP).toInt(), 0) }
        val edge = FloatArray(32 * JW) { field[last[it % JW] * wide + SIDE + it % JW] }
        val soft = b2.add(wide(b2.add(mat(edge, JW, 32)), 2.5 * u * JP))
        val under = FloatArray(JW).also { soft.get(16, 0, it) }
        for (y in 0 until JH) for (x in 0 until JW) {
          val i = y * JW + x
          out[2 * i + e] = if (y <= last[x]) field[y * wide + SIDE + x] else under[x] * (1 - (y - last[x]) / (FADE * JP).toFloat()).coerceIn(0f, 1f)
        }
      }
    }
    // for the log: how many degrees the surely found places move
    val steps = Floats()
    for (y in 0 until JH) for (x in 0 until JW) {
      val i = y * wide + SIDE + x
      val o = 2 * (y * JW + x)
      if (sure[i] > 0.5f && hypot(f[2 * i], f[2 * i + 1]) < reach) steps.add(hypot(out[o], out[o + 1]) / JP)
    }
    if (steps.n > 0) {
      val all = steps.all()
      all.sort()
      signs["join$turn"] = all[all.size / 2].toDouble()
      signs["join${turn}_90"] = all[all.size * 9 / 10].toDouble()
    }
    mat(out, JW, JH, 2)
  }

  /** All maps are moved by the strip's [field]. */
  private fun push(maps: List<SphereMap>, good: BooleanArray, field: Mat) = Bag().use { b ->
    val n = SphereChart.SMALL
    val round = b.mat()
    Core.copyMakeBorder(field, round, 0, 0, 4, 4, Core.BORDER_WRAP)
    val xy = FloatArray(2 * n * n)
    SphereChart.each(n, 0, 0, n, n) { k, rel, el ->
      xy[2 * k] = (if (rel < 0) rel + 360 else rel) * JP - 0.5f + 4
      xy[2 * k + 1] = (JT.toFloat() - el) * JP - 0.5f
    }
    val at = b.add(mat(xy, n, n, 2))
    val none = b.mat()
    val f = b.mat()
    Imgproc.remap(round, f, at, none, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    f.get(0, 0, xy)
    SphereChart.each(n, 0, 0, n, n) { k, rel, el ->
      val far = ((el - JB.toFloat()) / 5).coerceIn(0f, 1f)
      val r = (rel + xy[2 * k] * far / JP) * RAD
      val d = (90 + (el - xy[2 * k + 1] * far / JP)) * SphereChart.PPD / SphereChart.LOW
      xy[2 * k] = (n / 2.0 + d * sin(r) - 0.5).toFloat()
      xy[2 * k + 1] = (n / 2.0 - d * cos(r) - 0.5).toFloat()
    }
    at.put(0, 0, xy)
    crew.each(maps.size) { k ->
      check()
      if (good[k]) Bag().use { g ->
        val to = g.mat()
        val nothing = g.mat()
        Imgproc.remap(maps[k].at, to, at, nothing, Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
        to.copyTo(maps[k].at)
        val on = g.mat()
        maps[k].on.convertTo(on, CvType.CV_32F)
        Imgproc.remap(on, to, at, nothing, Imgproc.INTER_LINEAR)
        Core.compare(to, Scalar(0.99), on, Core.CMP_GT)
        Core.min(on, Scalar(1.0), on)
        on.copyTo(maps[k].on)
      }
    }
  }

  // --- the cut round the room ---

  /** Down to where the band is shown. It is the calmer picture: low rather than high. */
  private fun round(all: All, level: Level, good: BooleanArray, low: List<Mat>): SphereCuts {
    val n = PW * PH
    val ya = FloatArray(n) { level.shown[3 * it] }
    val yb = FloatArray(n) { all.shown[3 * it] }
    val un = unlike(ya, yb, PW, PH, 5)
    val c = differ(level.shown, all.shown, PW, PH, 0.6f, 5)
    val both = BooleanArray(n) { level.seen[it] && all.on[it] }
    for (i in 0 until n) c[i] = if (both[i]) c[i] + WEIGHT * un[i] else 0.3f
    for (x in 0 until PW) {
      var above = 0f
      for (y in 0 until PH) {
        val i = y * PW + x
        val el = PT - (y + 0.5) / PS
        if (!level.seen[i]) above += 2
        c[i] += (0.1 * above + (if (el > -20) 0.1 else 0.0) + max(0.0, el + 46) * LOWER + min(0.01 * sq(max(0.0, el + 29)), 1.5)).toFloat()
      }
      var below = 0f
      var other = 0f // what the two show differently below the cut: then rather the panorama shows that thing whole
      for (y in PH - 1 downTo 0) {
        val i = y * PW + x
        if (!all.on[i]) below += 2
        c[i] += 0.1f * below + WHOLE * other
        if (both[i]) other += un[i]
      }
    }
    check()
    // three times round, and the middle one counts: so it closes
    val side = FloatArray(3 * PW * PH) { c[it % PH * PW + it / PH % PW] }
    val way = cheapest(side, PH, 3 * PW, IntArray(3 * PW) { 3 }).first
    val end = IntArray(PW) { way[PW + it] }
    val soft = thin(ya, yb, both, end)

    val rim = FloatArray(PW) { (PT - end[it] / PS.toDouble()).toFloat() }
    val under = ByteArray(n)
    val who = ByteArray(n)
    for (y in 0 until PH) for (x in 0 until PW) {
      val i = y * PW + x
      under[i] = if (y >= end[x] - 3 * PS) all.who[i] else BAND.toByte()
      who[i] = if (y < end[x]) BAND.toByte() else if (all.on[i]) all.who[i] else -1
    }
    val lows = rim.sortedArray()
    signs["rimLow"] = lows[0].toDouble(); signs["rim"] = lows[PW / 2].toDouble(); signs["rimHigh"] = lows[PW - 1].toDouble()
    return SphereCuts(who, under, rim, FloatArray(PW) { SOFT + soft[it] }, good, low, signs)
  }

  /** Where a thin bright thing begins at the cut (light through a slit), it comes in over some 2 degrees instead of beginning with an edge: 0..1 for each column. */
  private fun thin(ya: FloatArray, yb: FloatArray, both: BooleanArray, end: IntArray): FloatArray = Bag().use { b ->
    fun line(v: FloatArray): FloatArray {
      val m = b.add(mat(FloatArray(v.size) { if (both[it]) v[it] else 0f }, PW, PH))
      Imgproc.blur(m, m, Size(1.0, 5.0))
      val t = floats(m)
      return FloatArray(3 * PW) { t[end[it % PW] * PW + it % PW] }
    }
    val nine = b.add(Mat.ones(1, 9, CvType.CV_8U))
    fun hat(v: FloatArray): FloatArray {
      val m = b.add(mat(v, 3 * PW, 1))
      val o = b.mat()
      Imgproc.morphologyEx(m, o, Imgproc.MORPH_OPEN, nine)
      val t = floats(o)
      return FloatArray(PW) { v[PW + it] - t[PW + it] }
    }
    val band = line(ya)
    val photo = line(yb)
    val more = hat(FloatArray(3 * PW) { max(photo[it] - band[it], 0f) })
    val ha = hat(band)
    val hb = hat(photo)
    val on = FloatArray(PW) {
      val x = PW + it
      if (abs(2 * (band[x + 1] - band[x - 1])) > 0.1f) 0f else ((min(more[it], max(hb[it] - ha[it], 0f)) - 0.01f) / 0.01f).coerceIn(0f, 1f)
    }
    val m = b.add(mat(FloatArray(3 * PW) { on[it % PW] }, 3 * PW, 1))
    val five = b.add(Mat.ones(1, 5, CvType.CV_8U))
    val o = b.mat()
    Imgproc.dilate(m, o, five)
    Imgproc.GaussianBlur(o, o, Size(0.0, 0.0), 1.2)
    val t = floats(o)
    FloatArray(PW) { t[PW + it] }
  }

  /** Numbers of which nobody knows how many there will be. */
  private class Floats {
    private var a = FloatArray(4096)
    var n = 0
      private set
    fun add(v: Float) { if (n == a.size) a = a.copyOf(2 * n); a[n++] = v }
    fun all() = a.copyOf(n)
  }

  companion object {
    /** the polar sheet: px a degree, size, elevation of its upper edge */
    const val PS = 4
    const val PW = 360 * PS
    const val PH = 344
    const val PT = -4.0
    const val SHEET = SphereChart.N / 8
    const val BAND = 99

    private const val RAD = PI / 180
    private const val HALF = SphereChart.N / 2
    /** the half chart is so many times bigger than the sheet for the offsets, and what one of its pixels counts there */
    private const val LESS = HALF / SHEET
    private const val SHARE = 1f / (LESS * LESS)
    /** px of the half chart round a photo that the blurs need */
    private const val ROOM = 48
    /** the strip round the join: px a degree, elevations, size; and how far below the band the shift fades out */
    private const val JP = 8
    private const val JT = -14.0
    private const val JB = -62.0
    private const val JW = 360 * JP
    private const val JH = 384
    private const val SIDE = 64
    private const val FADE = 18
    /** what 1 is in 16 bit: brightness and colour, degrees, drawing */
    private const val FINE = 8192f
    private const val DEGREE = 128f
    private const val DRAW = 2048f
    /** fewer photos are no floor */
    private const val LEAST = 6
    /** prices: patterns that lie elsewhere, a thing that is cut, height, not fitting the band */
    private const val WEIGHT = 0.8f
    private const val WHOLE = 0.1f
    private const val LOWER = 0.01
    private const val JOIN = 4f
    /** degrees over which the band ends */
    private const val SOFT = 0.12f
    private val NOTHING = Scalar.all(0.0)
    private val ASIDE = FloatArray(15) { (0.02 * it).toFloat() }

    private fun sq(v: Double) = v * v
    /** as bright as it is shown in the end */
    private fun bright(y: Float) = if (y > 0) y.toDouble().pow(0.6).toFloat() else 0f
    private fun short(v: Float) = Math.round(v).coerceIn(-32767, 32767).toShort()
    private fun mat(a: FloatArray, wide: Int, high: Int, c: Int = 1) = Mat(high, wide, CvType.CV_32FC(c)).also { it.put(0, 0, a) }
    private fun floats(m: Mat) = FloatArray(m.rows() * m.cols() * m.channels()).also { m.get(0, 0, it) }
    private fun yes(m: Mat): BooleanArray { val b = ByteArray(m.rows() * m.cols()).also { m.get(0, 0, it) }; return BooleanArray(b.size) { b[it].toInt() != 0 } }

    /** The middle of the first [n] numbers; their order changes. */
    internal fun middle(a: FloatArray, n: Int): Double {
      if (n == 0) return Double.NaN
      val k = n / 2
      var lo = 0
      var hi = n - 1
      while (lo < hi) {
        val p = a[(lo + hi) ushr 1]
        var i = lo
        var j = hi
        while (i <= j) {
          while (a[i] < p) i++
          while (a[j] > p) j--
          if (i <= j) { val t = a[i]; a[i] = a[j]; a[j] = t; i++; j-- }
        }
        if (k <= j) hi = j else if (k >= i) lo = i else break
      }
      if (n % 2 == 1) return a[k].toDouble()
      var under = a[0]
      for (i in 1 until k) if (a[i] > under) under = a[i]
      return (under + a[k]) / 2.0
    }
  }
}
