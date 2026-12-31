package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfPoint
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** What the level turn's picture is made again from. */
internal class SphereTurn(
  val lens: SphereLens,
  /** the photos of the turn with where they stood as the band's own solve left them (metres), in any order */
  val cams: List<SphereCam>,
  /** a photo of [cams], RGB, 8 bit, upright and WHOLE size. Whoever asks lets go of it. From several threads; each photo at most twice */
  val view: (Int) -> Mat,
  /** the phone's own picture of the turn */
  val band: StoredBand,
  /** how far things are in the frame of [band], millimetres (16 bit), row by row, [mmW] x [mmH]; 0 = not measured. As RoomDepth. Null = the phone has none */
  val mm: ShortArray?, val mmW: Int, val mmH: Int,
  /** what [SphereMark.sights] calls each of [cams] */
  val ids: List<Int> = emptyList(),
  /** the finds on [band], the best first: each of the first few is shown whole, by one photo that saw it well */
  val marks: List<SphereMark> = emptyList(),
)

/**
 * Step 0 of the view from inside, level.py: the level turn again, out of about 12 whole photos. The best finds decide with: each is shown whole, by one photo that saw it
 * well, and the cuts go round it ([keep]). Where it is then is known from that very photo ([shown]). The phone's panorama says where things are and how
 * bright; the drawing comes from few photos, each bent only softly, cut where nobody sees it. No straight thing gets a wave, nothing is shown twice.
 *
 * [run] gives the picture all later steps take as "the band": as wide as the phone's, [TOP] to [BOTTOM] degrees, [SphereBand.seen] already
 * a little narrower (as chart.py's whole_band has it). If it can't be made: the phone's own ([phone]), and [made] says false.
 */
internal class SphereLevel(private val turn: SphereTurn, private val crew: Crew, private val say: (String) -> Unit, private val check: () -> Unit) {
  /** Is what [run] gave the new picture? */
  var made = false
    private set

  private val lens = turn.lens
  /** the photos by bearing; then only those that were picked */
  private var shots = turn.cams.mapIndexed { k, c -> Shot(k, c, (c.bear() + 360) % 360) }.sortedBy { it.mid }
  /** how far things are, metres, 2 values a degree, from [TOP] down */
  private var far = FloatArray(0)
  /** the panorama on this file's frame, [PP] a degree: grey with the same contrast everywhere, and where it was photographed (0 or 1) */
  private var pano = Mat()
  private var panoOn = Mat()
  /** px a degree of the result */
  private val s = turn.band.w / 360.0
  private val finds = turn.marks.map { Find(it) }

  /** A find: [at] = the px that show it, by [Shot.k]. */
  private class Find(val mark: SphereMark) {
    val at = HashMap<Int, DoubleArray>()
    /** the photo that has to show it whole. Null = whichever does */
    var by: Shot? = null
  }

  /** what [check] threw: that goes through, everything else means the phone's own picture */
  @Volatile private var stop: Throwable? = null
  private fun ask() = try { check() } catch (e: Throwable) { stop = e; throw e }

  /** Throws only what [check] throws, or when memory ends. The caller closes it. */
  fun run(): SphereBand {
    try {
      return make().also { made = true }
    } catch (e: Exception) {
      stop?.let { throw it }
      if (e is InterruptedException) throw e
      say("level turn: the phone's own picture stays, ${e.message?.take(120) ?: e.javaClass.simpleName}")
    } finally {
      pano.release()
      panoOn.release()
      for (p in shots) p.close()
    }
    return phone(turn.band)
  }

  /** One photo. [mid]: its bearing, 0 to 360. */
  private class Shot(val k: Int, val cam: SphereCam, val mid: Double) {
    /** grey, half size */
    var half: Mat? = null
    /** RGB, a quarter of the size, a little soft */
    var quarter: Mat? = null
    /** how well drawn it is */
    var fine = 0.0
    /** first column of its window on the sheet for the cuts */
    val x0 = Math.rint((mid - HALF) * CS).toInt()
    /** the soft warp, degrees to the right and down for each node */
    var warp = DoubleArray(MW * MH * 2)
    var lay = Lay()
    /** its light against the panorama's, before that is made calm */
    var cells = Cells()
    fun close() { half?.release(); quarter?.release(); half = null; quarter = null }
  }

  /** A photo on its window of the sheet for the cuts: Y Cr Cb with the panorama's light, where it shows something, what a cut costs more near its ends, and its [light] (gain of Y, steps of Cr and Cb). */
  private class Lay(val c: FloatArray = FloatArray(0), val on: ByteArray = ByteArray(0), val end: FloatArray = FloatArray(0), val light: FloatArray = FloatArray(0))

  /** A photo's window in cells of a degree: ln of the panorama's Y over its own, how far its Cr and Cb are off, and how much of the cell says so. */
  private class Cells(val d: FloatArray = FloatArray(0), val w: FloatArray = FloatArray(0))

  private fun make(): SphereBand {
    val t0 = System.nanoTime()
    fun tell(what: String) = say("level $what, ${(System.nanoTime() - t0) / 1_000_000} ms")
    far = far(turn.mm ?: error("no distances"))
    if (shots.size < 4) error("${shots.size} photos")
    val sheet = sheets()
    ask()
    known()
    shots = pick()
    tell("photos ${shots.joinToString(" ") { it.cam.name }}")
    warps(shots, 0)
    warps(shots, 1)
    tell("warps")
    crew.each(shots.size) { ask(); lay(shots[it], sheet) }
    val usual = usual()
    crew.each(shots.size) { ask(); lit(shots[it], usual) }
    val ring = ring(cuts())
    val lab = labels(ring)
    if (ring.size > 2) {
      // where two of them meet they are drawn together once more, then laid again
      val some = ring.map { shots[it.a] }
      warps(some, 2, ring.map { c -> IntArray(WH) { HALF * PP + PP / CS * c.path[min(it / (PP / CS), CH - 1)] } })
      crew.each(some.size) { ask(); lay(some[it], sheet); lit(some[it], usual) } // the others lie where they lay
    }
    for (p in shots) p.close()
    meet(ring)
    repair(lab)
    val shown = shown(lab)
    tell("cuts")
    val out = paint(lab)
    try {
      holes(out.seen)
      Bag().use { b ->
        // its rim is soft
        val wide = b.mat()
        Core.copyMakeBorder(out.seen, wide, 1, 1, 0, 0, Core.BORDER_CONSTANT, Scalar(0.0))
        Imgproc.erode(wide, wide, b.add(Mat.ones(5, 5, CvType.CV_8U)), Point(-1.0, -1.0), 1, Core.BORDER_REPLICATE)
        b.add(wide.rowRange(1, wide.rows() - 1)).copyTo(out.seen)
      }
      out.finds = shown
    } catch (e: Throwable) {
      out.close()
      throw e
    }
    tell("done")
    return out
  }

  // ---- what the phone knows ----

  /** Distances, very smooth: one sheet for all photos, or a straight thing gets a wave. */
  private fun far(mm: ShortArray): FloatArray = Bag().use { b ->
    val w = turn.mmW
    val h = turn.mmH
    val d = FloatArray(w * h) { (mm[it].toInt() and 0xFFFF) / 1000f }
    val known = d.filter { it > 0.1f }
    if (known.isEmpty()) error("no distances")
    val usual = (1 / PanoMath.median(DoubleArray(known.size) { known[it].toDouble() })).toFloat()
    val p = w / 4
    fun wide(v: (Float) -> Float): Mat {
      val m = b.add(Mat(h, w, CvType.CV_32F))
      m.put(0, 0, FloatArray(w * h) { v(d[it]) })
      return b.mat().also { Core.copyMakeBorder(m, it, 0, 0, p, p, Core.BORDER_WRAP) }
    }
    val near = wide { if (it > 0.1f) 1 / it else usual }
    val on = wide { if (it > 0.1f) 1.001f else 0.001f }
    Imgproc.medianBlur(near, near, 5)
    Core.multiply(near, on, near)
    val soft = 5.0 * w / 360
    for (m in listOf(near, on)) Imgproc.GaussianBlur(m, m, Size(0.0, 0.0), soft, soft, Core.BORDER_REPLICATE)
    Core.divide(on, near, near)
    val q = floats(near)
    val wq = w + 2 * p
    val high = turn.band.h / s
    FloatArray(FW * FH) { k ->
      val rel = (k % FW + 0.5) / 2
      val el = TOP - (k / FW + 0.5) / 2
      between(q, wq, h, rel * w / 360 - 0.5 + p, (turn.band.top - el) * h / high - 0.5)
    }
  }

  /** The panorama for the light and the cuts, [CS] a degree: Y Cr Cb, and where it was photographed. */
  private class Sheet(val c: FloatArray, val on: ByteArray)

  /** Fills [pano] and [panoOn] too. */
  private fun sheets(): Sheet = Bag().use { b ->
    val pic = b.add(turn.band.picture())
    val seen = b.add(SphereChart.seenIn(pic))
    Imgproc.GaussianBlur(pic, pic, Size(0.0, 0.0), 0.35 * s / PP)
    val top = turn.band.top
    val at = b.add(Mat(WH, WIDE, CvType.CV_32FC2))
    val row = FloatArray(WIDE * 2)
    for (y in 0 until WH) {
      for (x in 0 until WIDE) {
        row[2 * x] = ((x + 0.5) / PP * s - 0.5).toFloat()
        row[2 * x + 1] = ((top - TOP + (y + 0.5) / PP) * s - 0.5).toFloat()
      }
      at.put(y, 0, row)
    }
    val none = b.mat()
    val small = b.mat()
    Imgproc.remap(pic, small, at, none, Imgproc.INTER_LINEAR)
    Imgproc.remap(seen, panoOn, at, none, Imgproc.INTER_NEAREST)
    b.drop(pic); b.drop(seen); b.drop(at)
    for (y in 0 until WH) {
      val el = TOP - (y + 0.5) / PP
      if (el > top - 0.3 || el < top - turn.band.h / s + 0.3) b.add(panoOn.row(y)).fill(Scalar(0.0))
    }
    val grey = b.mat()
    Imgproc.cvtColor(small, grey, Imgproc.COLOR_RGB2GRAY)
    grey.convertTo(grey, CvType.CV_32F)
    Imgproc.GaussianBlur(grey, grey, Size(0.0, 0.0), 0.5)
    even(grey)
    grey.copyTo(pano)
    val less = b.mat()
    Imgproc.resize(small, less, Size(CW.toDouble(), CH.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
    val all = bytes(panoOn)
    val q = PP / CS
    Sheet(floats(colours(less, b)), ByteArray(CW * CH) { all[(it / CW * q + q / 2) * WIDE + it % CW * q + q / 2] })
  }

  // ---- which photos ----

  /** One photo about every [STEP] degrees, the best drawn of those near. */
  private fun pick(): List<Shot> {
    val n = Math.rint(360 / STEP).toInt()
    val places = List(n) { k ->
      val a = shots[0].mid + k * 360.0 / n
      val near = shots.sortedBy { abs(PanoMath.wrap(it.mid - a)) }.take(3)
      a to near.filter { abs(PanoMath.wrap(it.mid - a)) < 6 }.ifEmpty { near.take(1) }
    }
    // for each of the best finds the two photos that have it nearest to their middle, and two more in case both are blurred
    val best = finds.take(FINDS).map { f -> f to shots.filter { p -> (f.at[p.k] ?: return@filter false).let { aside(it) < 0.75 } }.sortedBy { aside(f.at[it.k]!!) }.take(4) }
    val asked = (places.flatMap { it.second } + best.flatMap { it.second }).distinct()
    crew.each(asked.size) { ask(); read(asked[it]) }
    val out = places.map { (a, near) -> near.maxBy { it.fine * (1 - 0.03 * abs(PanoMath.wrap(it.mid - a))) } }.distinct().toMutableList()
    val must = ArrayList<Shot>()
    for ((f, near) in best) {
      // one that shows another find may show this one too
      for (p in must) if (p.k !in f.at) seek(f, p)
      val p = must.filter { p -> f.at[p.k]?.let { aside(it) < 0.5 } == true }.minByOrNull { aside(f.at[it.k]!!) } ?: near.maxByOrNull { it.fine * (1 - 0.5 * aside(f.at[it.k]!!)) * if (near.indexOf(it) < 2) 1.0 else 0.6 } ?: continue
      f.by = p
      if (p !in must) must.add(p)
    }
    for (p in must) if (p !in out) {
      // instead of the nearest one, if that leaves no gap
      out.add(p)
      val q = out.filter { it !in must }.minByOrNull { abs(PanoMath.wrap(it.mid - p.mid)) } ?: continue
      val rest = (out - q).map { PanoMath.wrap(it.mid - q.mid) }
      if (abs(PanoMath.wrap(q.mid - p.mid)) < 10 && (rest.filter { it > 0 }.minOrNull() ?: 99.0) - (rest.filter { it <= 0 }.maxOrNull() ?: -99.0) < 27) out.remove(q)
    }
    for (p in shots) if (p !in out) p.close()
    if (must.isNotEmpty()) say("level finds: " + finds.mapNotNull { f -> f.by?.let { "${f.mark.id} by ${it.cam.name} (${"%.2f".format(aside(f.at[it.k]!!))} aside)" } }.joinToString())
    return out.sortedBy { it.mid }
  }

  /** How far from the photo's middle, 1 = at its side. */
  private fun aside(at: DoubleArray) = abs(at[0] + 0.5 - lens.w / 2.0) / (lens.w / 2.0)

  /** Photo [p] may well show a find that the detector did not see there: it is looked for, as another photo has it. */
  private fun seek(f: Find, p: Shot) {
    val from = shots.filter { it.k in f.at }.minByOrNull { abs(PanoMath.wrap(it.mid - p.mid)) } ?: return
    val xy = f.at[from.k]!!
    val a = spot(from, xy) ?: return
    val right = PanoMath.wrap(from.mid + a[0] - p.mid)
    if (abs(right) > HALF) return
    val o = DoubleArray(3)
    pixel(p, right, a[1], o)
    if (o[2] < 0.05 || aside(o) > 0.5) return
    Bag().use { b ->
      fun grey(k: Int) = b.mat().also { Imgproc.cvtColor(b.add(turn.view(k)), it, Imgproc.COLOR_RGB2GRAY) }
      RoomPlace.find(listOf(RoomPlace.Seen(grey(from.k), xy[0], xy[1])), grey(p.k), o[0] - 0.5, o[1] - 0.5)?.let { if (within(it)) f.at[p.k] = it }
    }
  }

  /** Does photo [p] have at [xy] what may be this find? A near thing stands some degrees elsewhere in each photo, but not on the other side of the room. */
  private fun same(m: SphereMark, p: Shot, xy: DoubleArray): Boolean {
    val a = spot(p, xy) ?: return false
    return abs(PanoMath.wrap(p.mid + a[0] - m.rel)) < 25 && abs(a[1] - m.elevation) < 15
  }

  private fun within(at: DoubleArray) = at[0] > EDGE && at[1] > EDGE && at[0] < lens.w - EDGE && at[1] < lens.h - EDGE

  /** Where the photos have the finds: from who found them, else the panorama's piece is looked for in the two nearest photos. */
  private fun known() {
    val by = turn.ids.withIndex().associate { it.value to it.index }
    for (f in finds) for ((view, xy) in f.mark.sights) shots.find { it.k == by[view] }?.let { if (within(xy) && same(f.mark, it, xy)) f.at[it.k] = xy }
    val open = finds.take(FINDS).filter { it.at.isEmpty() }
    if (open.isEmpty()) return
    Bag().use { b ->
      val all = b.add(turn.band.picture())
      val ppd = lens.f * RAD // px a degree in the middle of a photo
      crew.each(open.size) { n ->
        ask()
        val f = open[n]
        Bag().use { g ->
          // the panorama as a photo that looks straight at it
          val at = g.add(Mat(PIECE, PIECE, CvType.CV_32FC2))
          val m = FloatArray(2 * PIECE * PIECE) { k ->
            val x = (k / 2 % PIECE - PIECE / 2) / ppd / cos(f.mark.elevation * RAD)
            val y = (k / 2 / PIECE - PIECE / 2) / ppd
            (if (k % 2 == 0) ((f.mark.rel + x) * s - 0.5) else ((turn.band.top - f.mark.elevation + y) * s - 0.5)).toFloat()
          }
          at.put(0, 0, m)
          val piece = g.mat()
          Imgproc.remap(all, piece, at, g.mat(), Imgproc.INTER_LINEAR, Core.BORDER_WRAP)
          Imgproc.cvtColor(piece, piece, Imgproc.COLOR_RGB2GRAY)
          val o = DoubleArray(3)
          for (p in shots.sortedBy { abs(PanoMath.wrap(it.mid - f.mark.rel)) }.take(2)) {
            pixel(p, PanoMath.wrap(f.mark.rel - p.mid), f.mark.elevation, o)
            if (o[2] < 0.05) continue
            val grey = g.mat()
            Imgproc.cvtColor(g.add(turn.view(p.k)), grey, Imgproc.COLOR_RGB2GRAY)
            RoomPlace.find(listOf(RoomPlace.Seen(piece, PIECE / 2.0, PIECE / 2.0)), grey, o[0] - 0.5, o[1] - 0.5)?.let { if (within(it)) f.at[p.k] = it }
          }
        }
      }
    }
  }

  private fun read(p: Shot) = Bag().use { b ->
    val rgb = b.add(turn.view(p.k))
    require(rgb.cols() == lens.w && rgb.rows() == lens.h) { "photo ${rgb.cols()} x ${rgb.rows()}" }
    val g = b.mat()
    Imgproc.cvtColor(rgb, g, Imgproc.COLOR_RGB2GRAY)
    val half = b.mat()
    Imgproc.resize(g, half, Size(lens.w / 2.0, lens.h / 2.0), 0.0, 0.0, Imgproc.INTER_AREA)
    val f = b.mat()
    half.convertTo(f, CvType.CV_32F)
    Imgproc.GaussianBlur(f, f, Size(0.0, 0.0), 1.0)
    Imgproc.Laplacian(f, f, CvType.CV_32F)
    p.fine = spread(f, b) / (spread(half, b) + 10)
    val quarter = b.mat()
    Imgproc.resize(rgb, quarter, Size(lens.w / 4.0, lens.h / 4.0), 0.0, 0.0, Imgproc.INTER_AREA)
    Imgproc.GaussianBlur(quarter, quarter, Size(0.0, 0.0), 0.5)
    p.half = b.keep(half)
    p.quarter = b.keep(quarter)
  }

  private fun spread(m: Mat, b: Bag): Double {
    val mean = b.add(MatOfDouble())
    val sd = b.add(MatOfDouble())
    Core.meanStdDev(m, mean, sd)
    return sd.get(0, 0)[0]
  }

  // ---- where a photo lies ----

  /**
   * Which place of photo [p] (x, y; the first pixel's middle = 0) shows each pixel of a piece of the sphere [w] x [h], [ppd] px a degree. [left]: where it
   * begins, degrees from the photo's bearing; [up]: elevation of its upper edge. With the soft warp there is so far.
   */
  private fun where(p: Shot, left: Double, up: Double, w: Int, h: Int, ppd: Double, out: FloatArray = FloatArray(w * h * 2)): FloatArray {
    // every 4th pixel is worked out, one more on each side
    val gw = w / 4 + 4
    val gh = h / 4 + 4
    val g = FloatArray(gw * gh * 2)
    val o = DoubleArray(3)
    for (j in 0 until gh) for (i in 0 until gw) {
      pixel(p, left + ((i - 1) * 4 + 0.5) / ppd, up - ((j - 1) * 4 + 0.5) / ppd, o)
      val k = 2 * (j * gw + i)
      if (o[2] < 0.05) { g[k] = -9999f; g[k + 1] = -9999f } else { // behind it
        g[k] = o[0].toFloat(); g[k + 1] = o[1].toFloat()
      }
    }
    val row = FloatArray(gw * 2)
    for (y in 0 until h) {
      val j = (y / 4 + 1) * gw * 2
      val v = (y % 4) / 4f
      for (i in row.indices) row[i] = g[j + i] * (1 - v) + g[j + gw * 2 + i] * v
      var k = y * w * 2
      for (x in 0 until w) {
        val i = (x / 4 + 1) * 2
        val u = (x and 3) / 4f
        out[k++] = row[i] * (1 - u) + row[i + 2] * u - 0.5f
        out[k++] = row[i + 1] * (1 - u) + row[i + 3] * u - 0.5f
      }
    }
    return out
  }

  /** Which place of photo [p] shows the sphere at [right] degrees from the photo's bearing, elevation [high]: x, y (the first pixel's middle = 0.5), and how far along its axis. */
  private fun pixel(p: Shot, right: Double, high: Double, o: DoubleArray) {
    val u = ((right + HALF) / MD).coerceIn(0.0, MW - 1.0)
    val v = ((TOP - high) / MD).coerceIn(0.0, MH - 1.0)
    val ci = min(u.toInt(), MW - 2)
    val cj = min(v.toInt(), MH - 2)
    val fu = u - ci
    val fv = v - cj
    val n = 2 * (cj * MW + ci)
    val d = p.warp
    val rel = p.mid + right + (d[n] * (1 - fu) + d[n + 2] * fu) * (1 - fv) + (d[n + 2 * MW] * (1 - fu) + d[n + 2 * MW + 2] * fu) * fv
    val el = high - (d[n + 1] * (1 - fu) + d[n + 3] * fu) * (1 - fv) - (d[n + 2 * MW + 1] * (1 - fu) + d[n + 2 * MW + 3] * fu) * fv
    val r = between(far, FW, FH, (rel - 360 * floor(rel / 360)) * 2 - 0.5, (TOP - el) * 2 - 0.5)
    val a = rel * RAD
    val e = el * RAD
    val at = p.cam.at
    lens.pixel(p.cam, cos(e) * sin(a) * r - at[0], cos(e) * cos(a) * r - at[1], sin(e) * r - at[2], o)
    if (o[2] >= 0.05) lens.bent(o[0], o[1], o)
  }

  /** The other way round: where on the sphere photo [p] shows its place [xy] (as [SphereMark.sights]), degrees from its bearing, and the elevation. Null = nowhere. */
  private fun spot(p: Shot, xy: DoubleArray): DoubleArray? {
    val o = DoubleArray(3)
    val q = DoubleArray(3)
    var x = Math.toDegrees(kotlin.math.atan((xy[0] + 0.5 - lens.w / 2.0) / lens.f))
    var y = Math.toDegrees(kotlin.math.asin(p.cam.rows[8].coerceIn(-1.0, 1.0))) - Math.toDegrees(kotlin.math.atan((xy[1] + 0.5 - lens.h / 2.0) / lens.f))
    repeat(20) {
      pixel(p, x, y, o)
      if (o[2] < 0.05) return null
      val ex = xy[0] + 0.5 - o[0]
      val ey = xy[1] + 0.5 - o[1]
      if (hypot(ex, ey) < 0.05) return doubleArrayOf(x, y)
      pixel(p, x + STEPS, y, q)
      val xx = (q[0] - o[0]) / STEPS
      val yx = (q[1] - o[1]) / STEPS
      pixel(p, x, y + STEPS, q)
      val xy1 = (q[0] - o[0]) / STEPS
      val yy = (q[1] - o[1]) / STEPS
      val det = xx * yy - xy1 * yx
      if (!(abs(det) > 1)) return null
      x += ((ex * yy - ey * xy1) / det).coerceIn(-8.0, 8.0)
      y += ((ey * xx - ex * yx) / det).coerceIn(-8.0, 8.0)
      if (abs(x) > HALF || y > TOP || y < BOTTOM) return null
    }
    return null
  }

  /** Where the new picture shows the finds: a photo's own place for it, if that photo is shown there. */
  private fun shown(lab: ByteArray): Map<Int, DoubleArray> {
    val out = LinkedHashMap<Int, DoubleArray>()
    for (f in finds) {
      var best = Double.MAX_VALUE
      for ((i, p) in shots.withIndex()) {
        val xy = f.at[p.k] ?: continue
        val a = spot(p, xy) ?: continue
        val x = Math.floorMod(floor((p.mid + a[0]) * CS).toInt(), CW)
        val y = ((TOP - a[1]) * CS).toInt().coerceIn(0, CH - 1)
        val v = if (p === f.by) -1.0 else aside(xy)
        if (lab[y * CW + x].toInt() == i && v < best) { best = v; out[f.mark.id] = doubleArrayOf((p.mid + a[0] + 360) % 360, a[1]) }
      }
    }
    say("level finds shown: ${out.keys} of ${finds.map { it.mark.id }}")
    return out
  }

  /** Is each of the first [n] places more than [edge] px inside of the photo? 0 or 1 in [on]. Says whether any is. */
  private fun inside(m: FloatArray, edge: Int, n: Int, on: ByteArray): Boolean {
    val r = lens.w - 1f - edge
    val b = lens.h - 1f - edge
    var any = false
    for (k in 0 until n) {
      val x = m[2 * k]
      val y = m[2 * k + 1]
      if (x > edge && x < r && y > edge && y < b) { on[k] = 1; any = true } else on[k] = 0
    }
    return any
  }
  private fun inside(m: FloatArray, edge: Int) = ByteArray(m.size / 2).also { inside(m, edge, it.size, it) }

  // ---- the soft warps ----

  /** A photo on its window, [PP] a degree, grey with the same contrast everywhere, and where it shows something. */
  private class Look(val g: Mat, val on: Mat)

  /**
   * The soft warp of all photos of [some] together; one [round]. In round 2 [meet] says for each of them where in its window the cut to the next one
   * runs, for each row: there the two have to fit best.
   */
  private fun warps(some: List<Shot>, round: Int, meet: List<IntArray>? = null) = Bag().use { b ->
    val n = some.size
    val reach = REACH[round]
    val looks = Array(n) { Look(b.mat(), b.mat()) }
    crew.each(n) { k -> ask(); look(some[k], looks[k]) }
    val jobs = ArrayList<() -> SphereSoft.Same?>()
    for (i in 0 until n) {
      jobs.add { // seen at P in the panorama, at P + d in the photo: the warp there is d
        Bag().use { g ->
          val x = Math.rint((some[i].mid - HALF) * PP).toInt()
          val f = find(window(pano, x, g), window(panoOn, x, g), looks[i].g, looks[i].on, reach, 260, 13)
          if (f.n == 0) null else same(f, i, -1, 0, 1.0)
        }
      }
      for (t in 1..3) {
        val j = (i + t) % n
        val dx = Math.rint(PanoMath.wrap(some[j].mid - some[i].mid) * PP).toInt()
        if (j == i || dx < 0) continue
        if (t == 1 && meet != null) jobs.add { // 4 degrees to each side of the cut
          Bag().use { g ->
            val on = g.mat()
            looks[i].on.copyTo(on)
            strip(on, meet[i], 4 * PP)
            val f = find(shifted(looks[i].g, dx, g), shifted(on, dx, g), looks[j].g, looks[j].on, reach, 220, 9)
            if (f.n == 0) null else same(f, i, j, dx, 12.0)
          }
        }
        if (t < 3 && dx < WW - 60) jobs.add {
          Bag().use { g ->
            val a = looks[i]
            val c = looks[j]
            val f = find(g.add(a.g.colRange(dx, WW)), g.add(a.on.colRange(dx, WW)), g.add(c.g.colRange(0, WW - dx)), g.add(c.on.colRange(0, WW - dx)), reach, 160, 13)
            if (f.n == 0) null else same(f, i, j, dx, 1.0)
          }
        }
      }
    }
    val got = arrayOfNulls<SphereSoft.Same>(jobs.size)
    crew.each(jobs.size) { ask(); got[it] = jobs[it]() }
    val all = got.filterNotNull()
    if (all.isEmpty()) error("nothing in common")
    val soft = SphereSoft(n, MW, MH, 0.1, crew)
    val start = Array(n) { k -> DoubleArray(MW * MH * 2) { some[k].warp[it] * PP } }
    val x = soft.solve(all, STIFF, 1e-3, SOFT[round], start = start, check = ::ask)
    for (k in 0 until n) some[k].warp = DoubleArray(MW * MH * 2) { some[k].warp[it] + x[k][it] / PP }
    val e = soft.misses(all, x)
    val told = all.indices.groupBy { if (all[it].minus < 0) "panorama" else if (all[it].weight > 1) "cuts" else "photos" }
    say(told.entries.joinToString(", ", "level round $round: ", ", ${soft.steps} steps") { (name, which) ->
      val v = which.flatMap { e[it].asList() }.toDoubleArray()
      "$name ${v.size} deg 50% ${"%.2f".format(PanoMath.median(v) / PP)} 80% ${"%.2f".format(PanoMath.share(v, 0.8) / PP)}"
    })
  }

  private fun look(p: Shot, to: Look) = Bag().use { b ->
    val m = where(p, -HALF.toDouble(), TOP, WW, WH, PP.toDouble())
    to.on.create(WH, WW, CvType.CV_8UC1)
    to.on.put(0, 0, inside(m, 6))
    for (k in m.indices) m[k] = m[k] / 2 - 0.25f
    val at = b.add(Mat(WH, WW, CvType.CV_32FC2))
    at.put(0, 0, m)
    val g = b.mat()
    Imgproc.remap(p.half!!, g, at, b.mat(), Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    Imgproc.GaussianBlur(g, g, Size(0.0, 0.0), 0.7)
    even(g)
    g.copyTo(to.g)
  }

  /** The same contrast everywhere; 8 bit. */
  private fun even(g: Mat) = Bag().use { b ->
    g.convertTo(g, CvType.CV_32F)
    val m = b.mat()
    val d = b.mat()
    wideBlur(g, m, 14.0)
    Core.subtract(g, m, g)
    Core.multiply(g, g, d)
    wideBlur(d, d, 14.0)
    Core.max(d, Scalar(0.0), d)
    Core.sqrt(d, d)
    Core.add(d, Scalar(4.0), d)
    Core.divide(g, d, g, 40.0)
    g.convertTo(g, CvType.CV_8U, 1.0, 128 - 0.4999) // cut off, not rounded
  }

  /** [WW] columns of a panorama from column [x] on. */
  private fun window(m: Mat, x: Int, b: Bag): Mat {
    val a = Math.floorMod(x, m.cols())
    val n = min(WW, m.cols() - a)
    if (n == WW) return b.add(m.colRange(a, a + WW))
    val out = b.add(Mat(m.rows(), WW, m.type()))
    b.add(m.colRange(a, a + n)).copyTo(b.add(out.colRange(0, n)))
    b.add(m.colRange(0, WW - n)).copyTo(b.add(out.colRange(n, WW)))
    return out
  }

  /** Moved [dx] to the left, nothing on the right. */
  private fun shifted(m: Mat, dx: Int, b: Bag): Mat {
    val out = b.add(Mat.zeros(m.size(), m.type()))
    if (dx < WW) b.add(m.colRange(dx, WW)).copyTo(b.add(out.colRange(0, WW - dx)))
    return out
  }

  /** Only what is less than [reach] from column [path] of each row. */
  private fun strip(m: Mat, path: IntArray, reach: Int) {
    val a = bytes(m)
    for (y in 0 until WH) for (x in 0 until WW) if (abs(x - path[y]) >= reach) a[y * WW + x] = 0
    m.put(0, 0, a)
  }

  /** Corners: the place, how far it moved, and how sure that is each way (xx, xy, yy). */
  private class Found(most: Int) {
    var n = 0
    val at = DoubleArray(2 * most)
    val d = DoubleArray(2 * most)
    val sure = DoubleArray(3 * most)
  }

  /** From corners to what the warps must do: that of photo [j] at the middle minus that of [i], [dx] px further right in its window; or that of [i] alone. */
  private fun same(f: Found, i: Int, j: Int, dx: Int, weight: Double): SphereSoft.Same {
    val out = SphereSoft.Same(if (j < 0) i else j, if (j < 0) -1 else i, f.n, weight)
    for (k in 0 until f.n) {
      val move = if (j < 0) 0.0 else 0.5
      val x = f.at[2 * k] + move * f.d[2 * k]
      val y = f.at[2 * k + 1] + move * f.d[2 * k + 1]
      val cell = PP * MD.toDouble()
      out.put(k, x / cell, y / cell, (x + dx) / cell, y / cell, f.d[2 * k], f.d[2 * k + 1], f.sure[3 * k], f.sure[3 * k + 1], f.sure[3 * k + 2], MW, MH)
    }
    return out
  }

  /** Corners of [a] found again in [b], at most [reach] px away. [half]: of the piece that is compared. [onA], [onB]: 0 or 1. */
  private fun find(a: Mat, onA: Mat, b: Mat, onB: Mat, reach: Int, many: Int, half: Int): Found = Bag().use { g ->
    val w = a.cols()
    val h = a.rows()
    val both = g.mat()
    Core.bitwise_and(onA, onB, both)
    val side = 2 * half + 1
    Imgproc.erode(both, both, g.add(Mat.ones(side, side, CvType.CV_8U)), Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(0.0))
    if (Core.countNonZero(both) < 200) return Found(0)
    val corners = g.add(MatOfPoint())
    Imgproc.goodFeaturesToTrack(a, corners, many, 0.01, 9.0, both, 7)
    if (corners.rows() == 0) return Found(0)
    val p = IntArray(corners.rows() * 2).also { corners.get(0, 0, it) }
    val out = Found(p.size / 2)
    val r = half + reach
    val n = 2 * reach + 1
    val c = FloatArray(n * n)
    val piece = ByteArray(side * side)
    val res = g.mat()
    for (e in 0 until p.size / 2) {
      val x = p[2 * e]
      val y = p[2 * e + 1]
      if (x < r || y < r || x + r >= w || y + r >= h) continue
      val t = a.submat(y - half, y + half + 1, x - half, x + half + 1)
      val s = b.submat(y - r, y + r + 1, x - r, x + r + 1)
      try {
        t.get(0, 0, piece)
        var sum = 0L
        var sq = 0L
        for (q in piece) { val v = q.toInt() and 0xFF; sum += v; sq += v * v }
        val mean = sum.toDouble() / piece.size
        if (sq.toDouble() / piece.size - mean * mean < 81) continue // nothing drawn
        Imgproc.matchTemplate(s, t, res, Imgproc.TM_CCOEFF_NORMED)
      } finally {
        t.release(); s.release()
      }
      res.get(0, 0, c)
      var top = 0
      for (k in 1 until c.size) if (c[k] > c[top]) top = k
      val v = c[top]
      val mx = top % n
      val my = top / n
      if (!(v >= 0.7f) || mx == 0 || my == 0 || mx == n - 1 || my == n - 1) continue
      // the shape of the peak: sharp across a line, flat along it
      val xx = 2.0 * c[top] - c[top - 1] - c[top + 1]
      val yy = 2.0 * c[top] - c[top - n] - c[top + n]
      val xy = -(c[top - n - 1].toDouble() + c[top + n + 1] - c[top - n + 1] - c[top + n - 1]) / 4
      val mid = (xx + yy) / 2
      val d = hypot((xx - yy) / 2, xy)
      if (mid + d < 0.006) continue
      if (mid - d > 0.004 && twice(c, n, mx, my) > 0.93f * v) continue // the same pattern twice
      val gx = (c[top + 1] - c[top - 1]) / 2.0
      val gy = (c[top + n] - c[top - n]) / 2.0
      val det = (xx + 2e-3) * (yy + 2e-3) - xy * xy
      val sx = (((yy + 2e-3) * gx - xy * gy) / det).coerceIn(-0.7, 0.7)
      val sy = (((xx + 2e-3) * gy - xy * gx) / det).coerceIn(-0.7, 0.7)
      if (sx.isNaN() || sy.isNaN()) continue
      val strong = share(mid + d)
      val weak = share(mid - d)
      val i = out.n++
      out.at[2 * i] = x + 0.5; out.at[2 * i + 1] = y + 0.5
      out.d[2 * i] = mx - reach + sx; out.d[2 * i + 1] = my - reach + sy
      // both ways as a matrix again, with the shares instead of the curvatures
      val k = if (d > 1e-12) (strong - weak) / (2 * d) else 0.0
      val same = (strong + weak) / 2
      out.sure[3 * i] = same + k * (xx - yy) / 2
      out.sure[3 * i + 1] = k * xy
      out.sure[3 * i + 2] = same - k * (xx - yy) / 2
    }
    out
  }

  private fun share(e: Double) = (e / 0.02).coerceIn(0.0, 1.0).let { if (it < 0.12) 0.0 else it }

  /** The best answer that isn't next to the peak. */
  private fun twice(c: FloatArray, n: Int, mx: Int, my: Int): Float {
    var most = -1f
    for (y in 0 until n) {
      val d = abs(y - my)
      val r = if (d < ROUND.size) ROUND[d] else -1
      for (x in 0 until n) if (abs(x - mx) > r) most = max(most, c[y * n + x])
    }
    return most
  }

  // ---- the sheet for the cuts ----

  /** Photo [p] on its window as it is, and what its light is against the panorama's. */
  private fun lay(p: Shot, sheet: Sheet) = Bag().use { b ->
    val m = where(p, p.x0.toDouble() / CS - p.mid, TOP, CWW, CH, CS.toDouble())
    val on = inside(m, 5)
    val end = FloatArray(on.size) { k ->
      val u = max(abs(m[2 * k] - lens.w / 2f) / (lens.w / 2f) - 0.5f, 0f)
      0.02f * u * u
    }
    for (k in m.indices) m[k] = (m[k] + 0.5f) / 4 - 0.5f
    val at = b.add(Mat(CH, CWW, CvType.CV_32FC2))
    at.put(0, 0, m)
    val laid = b.mat()
    Imgproc.remap(colours(p.quarter!!, b), laid, at, b.mat(), Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    val c = floats(laid)
    val their = FloatArray(c.size)
    val theirOn = ByteArray(on.size)
    for (y in 0 until CH) for (x in 0 until CWW) {
      val k = y * CWW + x
      val q = y * CW + Math.floorMod(p.x0 + x, CW)
      theirOn[k] = sheet.on[q]
      for (e in 0..2) their[3 * k + e] = sheet.c[3 * q + e]
    }
    p.cells = cells(laid, on, their, theirOn)
    p.lay = Lay(c, on, end)
  }

  /** How a photo's light and colour differ from the panorama's, degree by degree. */
  private fun cells(mine: Mat, on: ByteArray, their: FloatArray, theirOn: ByteArray): Cells = Bag().use { b ->
    val n = on.size
    val wide = Size(0.0, 0.0)
    val a = b.mat()
    Imgproc.GaussianBlur(mine, a, wide, 0.5 * CS)
    val fa = floats(a)
    val t = b.add(Mat(CH, CWW, CvType.CV_32FC3))
    t.put(0, 0, their)
    Imgproc.GaussianBlur(t, t, wide, 0.5 * CS)
    val fb = floats(t)
    // not at edges: there a small shift would count as light
    val ga = slope(FloatArray(n) { ln(max(fa[3 * it], 0f) + 0.02f) }, CWW, CH, 1 / 8.0)
    val gb = slope(FloatArray(n) { ln(max(fb[3 * it], 0f) + 0.02f) }, CWW, CH, 1 / 8.0)
    val both = b.add(Mat(CH, CWW, CvType.CV_8UC1))
    both.put(0, 0, ByteArray(n) { if (on[it].toInt() != 0 && theirOn[it].toInt() != 0) 1 else 0 })
    Imgproc.erode(both, both, b.add(Mat.ones(5, 5, CvType.CV_8U)), Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(0.0))
    val use = bytes(both)
    val d = FloatArray(3 * GW * GH)
    val w = FloatArray(GW * GH)
    val sum = FloatArray(6)
    for (q in w.indices) {
      sum.fill(0f)
      for (y in 0 until CS) for (x in 0 until CS) {
        val k = (q / GW * CS + y) * CWW + q % GW * CS + x
        if (use[k].toInt() == 0) continue
        val g = (ga[k] + gb[k]) / 0.15f
        val v = exp(-g * g)
        w[q] += v
        for (e in 0..2) { sum[e] += v * fa[3 * k + e]; sum[3 + e] += v * fb[3 * k + e] }
      }
      if (w[q] < 0.5f) { w[q] = 0f; continue }
      for (e in 0..5) sum[e] /= w[q]
      val l = ln((max(sum[3], 0f) + 0.02f) / (max(sum[0], 0f) + 0.02f))
      d[3 * q] = l
      for (e in 1..2) d[3 * q + e] = sum[3 + e] - 0.5f - (sum[e] - 0.5f) * strong(sum[0], exp(l.coerceIn(-0.6f, 0.6f)))
      w[q] /= CS * CS
    }
    Cells(d, w)
  }

  /**
   * What each place of a photo needs in most photos: lens and torch are the same in all of them, and they move together. A thing that stands elsewhere in the
   * panorama (it is near, and the phone moved) does so in few. [own]: what each photo needs besides, one light and colour for all of it, by [Shot.k].
   */
  private class Usual(val shape: FloatArray, val own: Map<Int, FloatArray>)

  private fun usual(): Usual {
    val own = shots.associate { p -> p.k to own(p.cells, null) }
    val shape = FloatArray(3 * GW * GH)
    val w = FloatArray(GW * GH)
    val v = DoubleArray(shots.size)
    val by = shots.map { it.cells to own[it.k]!! }
    for (q in w.indices) for (e in 0..2) {
      var n = 0
      for ((c, o) in by) if (c.w[q] > 0.3f && off(c.d, q, o) < FAR_COLOUR) v[n++] = (c.d[3 * q + e] - o[e]).toDouble()
      if (n >= 4) { shape[3 * q + e] = PanoMath.median(v.copyOf(n)).toFloat(); w[q] = 1f }
    }
    val soft = soft(shape, w, listOf(3.0 to 1f, 8.0 to 0.05f), 0.01f)
    return Usual(soft, shots.associate { p -> p.k to own(p.cells, soft) })
  }

  /** How far the colour of a cell is from what the photo needs. */
  private fun off(d: FloatArray, q: Int, o: FloatArray) = abs(d[3 * q + 1] - o[1]) + abs(d[3 * q + 2] - o[2])

  /** One light and colour for the whole photo; that of the most cells, so that things in other places don't matter. */
  private fun own(c: Cells, shape: FloatArray?): FloatArray {
    val some = c.w.indices.filter { c.w[it] > 0.3f }
    if (some.isEmpty()) return FloatArray(3)
    fun value(q: Int, e: Int) = (c.d[3 * q + e] - (shape?.get(3 * q + e) ?: 0f)).toDouble()
    val o = FloatArray(3) { e -> PanoMath.median(DoubleArray(some.size) { value(some[it], e) }).toFloat() }
    val like = some.filter { q -> abs(value(q, 1) - o[1]) + abs(value(q, 2) - o[2]) < FAR_COLOUR }
    if (like.size > some.size / 5) o[0] = PanoMath.median(DoubleArray(like.size) { value(like[it], 0) }).toFloat()
    return o
  }

  /** Averages of ever wider surroundings, 0 where nobody knows anything. [w] is used as it is. */
  private fun soft(d: FloatArray, w: FloatArray, blurs: List<Pair<Double, Float>>, least: Float): FloatArray = Bag().use { b ->
    val m = b.add(Mat(GH, GW, CvType.CV_32FC4))
    m.put(0, 0, FloatArray(4 * w.size) { if (it % 4 == 3) w[it / 4] else w[it / 4] * d[it / 4 * 3 + it % 4] })
    val sum = FloatArray(4 * w.size)
    val t = b.mat()
    for ((s, v) in blurs) { Imgproc.GaussianBlur(m, t, Size(0.0, 0.0), s, s, Core.BORDER_CONSTANT); val f = floats(t); for (k in sum.indices) sum[k] += v * f[k] }
    FloatArray(3 * w.size) { k -> sum[k / 3 * 4 + k % 3] / (sum[k / 3 * 4 + 3] + least) }
  }

  /**
   * Gives a photo the panorama's light and colour, only the slow part (3 degrees and more). What differs so much that it must be another thing says nothing, and what
   * lies among such places neither: there the photo keeps what is [usual] at that place of a photo.
   */
  private fun lit(p: Shot, usual: Usual) {
    val c = p.cells
    val own = usual.own[p.k] ?: own(c, usual.shape)
    val r = FloatArray(c.d.size) { c.d[it] - own[it % 3] - usual.shape[it] }
    var o = FloatArray(r.size)
    val v = FloatArray(c.w.size)
    for (turn in 0..1) {
      for (q in v.indices) {
        val y = (r[3 * q] - o[3 * q]) / 0.2f
        val z = (abs(r[3 * q + 1] - o[3 * q + 1]) + abs(r[3 * q + 2] - o[3 * q + 2])) / 0.015f
        val g = 1 + y * y + z * z
        v[q] = c.w[q] / (g * g)
      }
      // how much of what lies round about is the same thing
      val near = soft(FloatArray(3 * v.size) { if (c.w[it / 3] > 0) v[it / 3] / c.w[it / 3] else 0f }, c.w, listOf(2.0 to 1f), 0.02f)
      for (q in v.indices) v[q] *= ((near[3 * q] - 0.3f) / 0.3f).coerceIn(0f, 1f)
      o = soft(r, v, WIDER, 0.02f)
      for (k in o.indices) o[k] = if (k % 3 == 0) o[k].coerceIn(-0.35f, 0.35f) else o[k].coerceIn(-0.012f, 0.012f)
    }
    Bag().use { b ->
      val m = b.add(Mat(GH, GW, CvType.CV_32FC3))
      m.put(0, 0, FloatArray(o.size) { o[it] + own[it % 3] + usual.shape[it] })
      Imgproc.resize(m, m, Size(CWW.toDouble(), CH.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR)
      val light = floats(m)
      val a = p.lay
      for (k in 0 until CWW * CH) {
        light[3 * k] = exp(light[3 * k])
        put(a.c, 3 * k, light[3 * k], light[3 * k + 1], light[3 * k + 2])
      }
      p.lay = Lay(a.c, a.on, a.end, light)
    }
  }

  /** More light is more colour too; but in the dark that is only the noise. [y]: how bright it is in the photo. */
  private fun strong(y: Float, gain: Float) = 1 + (gain - 1) * ((y - 0.06f) / 0.14f).coerceIn(0f, 1f)

  /** One pixel (Y Cr Cb from [k] on) in another light. */
  private fun put(c: FloatArray, k: Int, gain: Float, cr: Float, cb: Float) {
    val g = strong(c[k], gain)
    c[k] = (c[k] + 0.02f) * gain - 0.02f
    c[k + 1] = (c[k + 1] - 0.5f) * g + 0.5f + cr
    c[k + 2] = (c[k + 2] - 0.5f) * g + 0.5f + cb
  }

  /** Two photos that meet at a cut get the same light there, each half of what is missing; it fades out over [FADE] degrees. Only where both show the same thing. */
  private fun meet(ring: List<Cut>) = Bag().use { g ->
    repeat(2) {
      for (c in ring) {
        val a = shots[c.a].lay
        val b = shots[c.b].lay
        val xa = HALF * CS
        val xb = HALF * CS - c.wide
        val sum = FloatArray(4 * CH)
        for (y in 0 until CH) for (x in c.path[y] - 3..c.path[y] + 4) {
          if (xa + x !in 0 until CWW || xb + x !in 0 until CWW) continue
          val p = y * CWW + xa + x
          val q = y * CWW + xb + x
          if (a.on[p].toInt() == 0 || b.on[q].toInt() == 0) continue
          val l = ln((max(b.c[3 * q], 0f) + 0.02f) / (max(a.c[3 * p], 0f) + 0.02f))
          val u = b.c[3 * q + 1] - a.c[3 * p + 1]
          val v = b.c[3 * q + 2] - a.c[3 * p + 2]
          val e = 1 + l * l / 0.0625f + (abs(u) + abs(v)).let { it * it / 0.0009f }
          val w = 1 / (e * e)
          sum[4 * y] += w * l; sum[4 * y + 1] += w * u; sum[4 * y + 2] += w * v; sum[4 * y + 3] += w
        }
        val m = g.add(Mat(CH, 1, CvType.CV_32FC4))
        m.put(0, 0, sum)
        Imgproc.GaussianBlur(m, m, Size(1.0, 0.0), 0.1, 2.0 * CS, Core.BORDER_CONSTANT)
        m.get(0, 0, sum)
        g.drop(m)
        for (y in 0 until CH) {
          val w = 0.5f / (sum[4 * y + 3] + 0.3f)
          for (side in 0..1) {
            val to = if (side == 0) a else b
            val sign = if (side == 0) w else -w
            val at = (if (side == 0) xa else xb) + c.path[y]
            for (n in -CS..FADE * CS) {
              val x = if (side == 0) at - n else at + 1 + n
              if (x !in 0 until CWW) continue
              val t = (1 - n / (FADE * CS).toFloat()).coerceIn(0f, 1f)
              val f = sign * t * t * (3 - 2 * t)
              val k = 3 * (y * CWW + x)
              val gain = exp(f * sum[4 * y])
              val cr = f * sum[4 * y + 1]
              val cb = f * sum[4 * y + 2]
              put(to.c, k, gain, cr, cb)
              to.light[k] *= gain
              to.light[k + 1] += cr
              to.light[k + 2] += cb
            }
          }
        }
      }
    }
  }

  /** A cut between photo [a] and photo [b] of [shots]: its column in each row, counted from the bearing of a. */
  private class Cut(val a: Int, val b: Int, val cost: Float, val path: IntArray, val wide: Int)

  /** By a and by how many photos further b is (1 or 2, minus 1). */
  private fun cuts(): Array<Array<Cut?>> {
    val m = shots.size
    val out = Array(m) { arrayOfNulls<Cut>(2) }
    crew.each(2 * m) { n ->
      ask()
      val a = n / 2
      val b = (a + n % 2 + 1) % m
      val w = Math.floorMod(Math.rint(PanoMath.wrap(shots[b].mid - shots[a].mid) * CS).toInt(), CW)
      if (a != b && w >= 4 && w <= 50 * CS) out[a][n % 2] = cut(a, b, w)
    }
    return out
  }

  private fun cut(a: Int, b: Int, wide: Int): Cut {
    val la = shots[a].lay
    val lb = shots[b].lay
    // the piece of each window that lies between the two bearings; a photo that has to show a find may be shown beyond the other's
    val left = if (finds.any { it.by === shots[b] }) FURTHER * CS else 0
    val w = left + wide + if (finds.any { it.by === shots[a] }) FURTHER * CS else 0
    val xa = HALF * CS - left
    val xb = HALF * CS - left - wide
    val ca = FloatArray(3 * w * CH)
    val cb = FloatArray(3 * w * CH)
    val on = ByteArray(w * CH) // 1 = a sees it, 2 = b does
    val cost = FloatArray(w * CH)
    for (y in 0 until CH) for (x in 0 until w) {
      val k = y * w + x
      if (xa + x in 0 until CWW) {
        val q = y * CWW + xa + x
        for (e in 0..2) ca[3 * k + e] = la.c[3 * q + e]
        on[k] = la.on[q]
        cost[k] += la.end[q]
      }
      if (xb + x in 0 until CWW) {
        val q = y * CWW + xb + x
        for (e in 0..2) cb[3 * k + e] = lb.c[3 * q + e]
        if (lb.on[q].toInt() != 0) on[k] = (on[k] + 2).toByte()
        cost[k] += lb.end[q]
      }
    }
    val price = price(ca, cb, w)
    // a photo that is left out between them: where only that one sees anything it would be a strip of its own, in its own light
    val out = shots[(a + 1) % shots.size].takeIf { it !== shots[b] }
    val from = shots[a].x0 + xa
    for (y in 0 until CH) {
      // where only one of the two sees anything it should be that one
      var sum = 0
      for (x in 0 until w) {
        val k = y * w + x
        if (on[k].toInt() == 2) sum++
        cost[k] += (when (on[k].toInt()) { 3 -> price[k]; 0 -> if (out != null && sees(out, from + x, y)) 0.3f else 0.02f; else -> 0.15f }) + 0.1f * sum
      }
      sum = 0
      for (x in w - 1 downTo 0) {
        val k = y * w + x
        if (on[k].toInt() == 1) sum++
        cost[k] += 0.1f * sum
      }
    }
    val more = keep(a, b, cost, w, left, wide)
    val c = down(a, b, cost, w)
    for (y in c.path.indices) c.path[y] -= left
    return Cut(a, b, c.cost + more, c.path, wide)
  }

  /**
   * Keeps the cut away from the finds: the thing shall be seen whole and once. One that a photo has to show ([Find.by]) lies on that photo's side of the cut, wherever
   * the two photos have it; for the others it is enough that the cut runs beside it. Gives what it costs that such a photo is left out between these two.
   */
  private fun keep(a: Int, b: Int, cost: FloatArray, w: Int, left: Int, wide: Int): Float {
    var more = 0f
    val m = shots.size
    for (f in finds) {
      val by = f.by
      if (by != null) for (k in 1 until Math.floorMod(b - a, m)) if (shots[(a + k) % m] === by) more += SKIPPED
      val pa = f.at[shots[a].k]?.let { spot(shots[a], it) }
      val pb = f.at[shots[b].k]?.let { spot(shots[b], it) }?.also { it[0] += wide / CS.toDouble() }
      // both have it, or the one has it and the other hides it
      val all = listOfNotNull(pa, pb)
      if (all.isEmpty()) continue
      val low = all.minOf { it[0] }
      val high = all.maxOf { it[0] }
      val side = if (by === shots[a]) 1 else if (by === shots[b]) -1 else 0
      if (side == 0 && high - low > 12) continue // one of them was something else
      val up = all.maxOf { it[1] }
      val down = all.minOf { it[1] }
      for (y in 0 until CH) {
        val el = TOP - (y + 0.5) / CS
        val dy = if (el > up) el - up else if (el < down) down - el else 0.0
        if (dy >= WIDE_ROUND) continue
        val near = sqrt(max(CLOSE_ROUND * CLOSE_ROUND - dy * dy, 0.0))
        val rather = sqrt(WIDE_ROUND * WIDE_ROUND - dy * dy)
        for (x in 0 until w) {
          val at = (x + 1.0 - left) / CS
          // so far is the cut on the right side of it, degrees
          val far = if (side > 0) at - high else if (side < 0) low - at else max(at - high, low - at)
          cost[y * w + x] += if (side == 0) (if (far < BESIDE && dy < BESIDE) 0.5f else 0f) else if (far < near) 4f else if (far < rather) 0.15f else 0f
        }
      }
    }
    return more
  }

  /** What a cut costs: how different the two are, and more where anything is drawn at all. */
  private fun price(a: FloatArray, b: FloatArray, w: Int): FloatArray = Bag().use { g ->
    val n = w * CH
    val ya = FloatArray(n) { max(a[3 * it], 0f).pow(0.6f) }
    val yb = FloatArray(n) { max(b[3 * it], 0f).pow(0.6f) }
    val d = FloatArray(n) { abs(ya[it] - yb[it]) + 1.5f * (abs(a[3 * it + 1] - b[3 * it + 1]) + abs(a[3 * it + 2] - b[3 * it + 2])) }
    val sa = slope(ya, w, CH, 0.25)
    val sb = slope(yb, w, CH, 0.25)
    val m = FloatArray(n) { max(sa[it], sb[it]) }
    fun box(v: FloatArray, side: Int): FloatArray {
      val t = g.add(Mat(CH, w, CvType.CV_32F))
      t.put(0, 0, v)
      Imgproc.blur(t, t, Size(side.toDouble(), side.toDouble()))
      return floats(t).also { g.drop(t) }
    }
    val far = box(d, 5)
    val much = box(m, 9)
    val ma = box(ya, 9)
    val mb = box(yb, 9)
    val aa = box(FloatArray(n) { ya[it] * ya[it] }, 9)
    val bb = box(FloatArray(n) { yb[it] * yb[it] }, 9)
    val ab = box(FloatArray(n) { ya[it] * yb[it] }, 9)
    FloatArray(n) { k ->
      val va = max(aa[k] - ma[k] * ma[k], 0f)
      val vb = max(bb[k] - mb[k] * mb[k], 0f)
      val like = (ab[k] - ma[k] * mb[k]) / sqrt(max(va * vb, 1e-7f))
      val s = sqrt(max(va, vb))
      val q = max(far[k] - 0.012f, 0f)
      0.002f + q + 25 * q * q + 0.6f * m[k] + 2 * max(much[k] - 0.012f, 0f) +
        0.8f * ((s - 0.012f) / 0.02f).coerceIn(0f, 1f) * ((0.9f - like) / 0.5f).coerceIn(0f, 1.4f)
    }
  }

  /** The cheapest way down, at most 3 columns aside a row. */
  private fun down(a: Int, b: Int, cost: FloatArray, w: Int): Cut {
    val from = ByteArray(w * CH)
    for (y in 1 until CH) for (x in 0 until w) {
      val up = (y - 1) * w + x
      var best = cost[up]
      var way = 0
      for (q in 1..3) {
        if (x - q >= 0) { val v = cost[up - q] + 0.01f * q; if (v < best) { best = v; way = -q } }
        if (x + q < w) { val v = cost[up + q] + 0.01f * q; if (v < best) { best = v; way = q } }
      }
      cost[y * w + x] += best
      from[y * w + x] = way.toByte()
    }
    val last = (CH - 1) * w
    var c = 0
    for (x in 1 until w) if (cost[last + x] < cost[last + c]) c = x
    val all = cost[last + c]
    val path = IntArray(CH)
    for (y in CH - 1 downTo 0) { path[y] = c; c += from[y * w + c] }
    return Cut(a, b, all, path, w)
  }

  /** The cheapest way round the room, from photo to photo: the cuts along it. */
  private fun ring(cuts: Array<Array<Cut?>>): List<Cut> {
    val m = shots.size
    var best = Double.MAX_VALUE
    var ring: List<Cut>? = null
    for (first in 0..1) {
      val cost = DoubleArray(m + 1) { if (it == 0) 0.0 else Double.MAX_VALUE }
      val by = arrayOfNulls<Cut>(m + 1)
      for (a in 0 until m) {
        if (cost[a] == Double.MAX_VALUE) continue
        for (t in 1..2) {
          val c = cuts[(first + a) % m][t - 1] ?: continue
          if (a + t > m) continue
          val v = cost[a] + c.cost + 0.3
          if (v < cost[a + t]) { cost[a + t] = v; by[a + t] = c }
        }
      }
      if (cost[m] >= best) continue
      best = cost[m]
      val way = ArrayList<Cut>()
      var a = m
      while (a > 0) { val c = by[a]!!; way.add(0, c); a -= if ((c.a + 1) % m == c.b) 1 else 2 }
      ring = way
    }
    if (ring == null) error("no ring")
    say("level ring of ${ring.size}: ${ring.joinToString(" ") { "${shots[it.a].cam.name} ${"%.1f".format(it.cost)}" }}")
    return ring
  }

  /** Which photo of [shots] shows each place of the sheet for the cuts; -1 = none. */
  private fun labels(ring: List<Cut>): ByteArray {
    val lab = ByteArray(CW * CH) { -1 }
    for ((n, c) in ring.withIndex()) {
      // from this cut to the next one it is photo b
      val next = ring[(n + 1) % ring.size].path
      val from = shots[c.a].x0 + HALF * CS
      for (y in 0 until CH) for (x in c.path[y] + 1..c.wide + next[y]) lab[y * CW + Math.floorMod(x + from, CW)] = c.b.toByte()
    }
    // the bearings are rounded: a column may be left out
    for (x in 0 until CW) if ((0 until CH).any { lab[it * CW + x] < 0 }) for (y in 0 until CH) lab[y * CW + x] = lab[y * CW + (x + CW - 1) % CW]
    return lab
  }

  /** Where the photo that should be shown sees nothing: the one that sees it nearest to its middle. */
  private fun repair(lab: ByteArray) {
    for (y in 0 until CH) for (x in 0 until CW) {
      val k = y * CW + x
      val now = lab[k].toInt()
      if (now >= 0 && sees(shots[now], x, y)) continue
      var best = -0.5f
      var who = -1
      for ((i, p) in shots.withIndex()) if (sees(p, x, y)) {
        val v = 1 - abs((Math.floorMod(x - p.x0, CW) + 0.5f) / CWW * 2 - 1)
        if (v > best) { best = v; who = i }
      }
      lab[k] = who.toByte()
    }
  }

  private fun sees(p: Shot, x: Int, y: Int): Boolean {
    val u = Math.floorMod(x - p.x0, CW)
    return u < CWW && p.lay.on[y * CWW + u].toInt() != 0
  }

  // ---- painting ----

  /** The photo itself, a little calmer where its neighbours show the very same. In tiles, for the memory. */
  private fun paint(lab: ByteArray): SphereBand {
    val w = turn.band.w
    val h = ((TOP - BOTTOM) * s).toInt()
    val out = SphereBand(Mat(h, w, CvType.CV_8UC3), Mat(h, w, CvType.CV_8UC1), TOP)
    val photos = arrayOfNulls<Mat>(shots.size)
    val locks = Array(shots.size) { Any() }
    fun photo(k: Int) = synchronized(locks[k]) { photos[k] ?: turn.view(shots[k].k).also { photos[k] = it } }
    val across = (w + TILE - 1) / TILE
    val down = (h + TILE - 1) / TILE
    val free = ConcurrentLinkedQueue<Desk>()
    try {
      crew.each(across * down) { n ->
        ask()
        val x = n / down * TILE
        val y = n % down * TILE
        val desk = free.poll() ?: Desk()
        Tile(desk, x, y, min(w, x + TILE), min(h, y + TILE)).paint(lab, ::photo, out)
        free.add(desk)
      }
    } catch (e: Throwable) {
      out.close()
      throw e
    } finally {
      for (p in photos) p?.release()
    }
    return out
  }

  /** What a tile is worked out on. Used again for the next one: new arrays each time would be gigabytes. */
  private class Desk {
    private val most = (TILE + 2 * RIM) * (TILE + 2 * RIM)
    val sum = FloatArray(3 * TILE * TILE)
    val wt = FloatArray(TILE * TILE)
    val own = FloatArray(most)
    val at = FloatArray(2 * most)
    val on = ByteArray(most)
    /** the photo that is shown, and the one next to it: Y Cr Cb, that softly, what is finer in Y, and how much of that there is */
    val a = Side(most)
    val b = Side(most)
    val all = FloatArray(3 * most)
    val many = FloatArray(most)
    val both = FloatArray(most)
    val far = FloatArray(most)

    class Side(most: Int) {
      val c = FloatArray(3 * most)
      val low = FloatArray(3 * most)
      val fine = FloatArray(most)
      val much = FloatArray(most)
      val on = ByteArray(most)
    }
  }

  /** One tile of the result, from [x0], [y0] to before [x1], [y1]. */
  private inner class Tile(private val desk: Desk, private val x0: Int, private val y0: Int, private val x1: Int, private val y1: Int) {
    private val high = ((TOP - BOTTOM) * s).toInt()
    private val wide = x1 - x0
    private val r = CS / s
    // the part of it that is worked on, with [RIM] px more all round for the blurs
    private var left = 0
    private var top = 0
    private var w = 0
    private var h = 0
    private var n = 0

    fun paint(lab: ByteArray, photo: (Int) -> Mat, out: SphereBand) {
      desk.sum.fill(0f)
      desk.wt.fill(0f)
      for (k in shots.indices) {
        if (!part(lab, k)) continue
        own(lab, k)
        if (!piece(k, photo, desk.a)) continue
        fused(k, photo)
        for (y in max(y0, top) until min(y1, top + h)) for (x in max(x0, left) until min(x1, left + w)) {
          val i = (y - top) * w + x - left
          val v = desk.own[i] * desk.a.on[i]
          if (!(v > 0)) continue
          val o = (y - y0) * wide + x - x0
          for (e in 0..2) desk.sum[3 * o + e] += desk.all[3 * i + e] * v
          desk.wt[o] += v
        }
      }
      val rgb = ByteArray(3 * wide)
      val seen = ByteArray(wide)
      for (y in y0 until y1) {
        for (o in 0 until wide) {
          val i = (y - y0) * wide + o
          val g = max(desk.wt[i], 1e-3f)
          val l = desk.sum[3 * i] / g
          val cr = desk.sum[3 * i + 1] / g
          var cb = desk.sum[3 * i + 2] / g
          // a value that is not a number: not seen
          if (!(desk.wt[i] > 0.3f && abs(l) < 1e6f && abs(cr) < 1e6f && abs(cb) < 1e6f)) { seen[o] = 0; rgb.fill(0, 3 * o, 3 * o + 3); continue }
          seen[o] = 1
          cb -= DARK * min((l - 0.02f) / 0.03f, (0.18f - l) / 0.06f).coerceIn(0f, 1f) // this camera loses about one step of yellow in the dark
          val yy = l.coerceIn(0f, 1f)
          val u = cr.coerceIn(0f, 1f) - 0.5f
          val v = cb.coerceIn(0f, 1f) - 0.5f
          rgb[3 * o] = byte(yy + 1.403f * u)
          rgb[3 * o + 1] = byte(yy - 0.714f * u - 0.344f * v)
          rgb[3 * o + 2] = byte(yy + 1.773f * v)
        }
        out.rgb.put(y, x0, rgb)
        out.seen.put(y, x0, seen)
      }
    }

    private fun byte(v: Float) = (v.coerceIn(0f, 1f) * 255 + 0.5f).toInt().toByte()

    /** Only the part of the tile where photo [k] is shown is worked on. False = nowhere. */
    private fun part(lab: ByteArray, k: Int): Boolean {
      var ax = Int.MAX_VALUE; var ay = Int.MAX_VALUE; var ex = Int.MIN_VALUE; var ey = Int.MIN_VALUE
      for (y in floor((y0 - RIM) * r - 1).toInt()..((y1 + RIM) * r + 1).toInt()) for (x in floor((x0 - RIM) * r - 1).toInt()..((x1 + RIM) * r + 1).toInt())
        if (lab[y.coerceIn(0, CH - 1) * CW + Math.floorMod(x, CW)].toInt() == k) { ax = min(ax, x); ex = max(ex, x); ay = min(ay, y); ey = max(ey, y) }
      if (ex < ax) return false
      // with its soft edge, then the rim
      left = max(x0, floor((ax - 1) / r).toInt() - RIM) - RIM
      top = max(0, max(y0, floor((ay - 1) / r).toInt() - RIM) - RIM)
      w = min(x1, ((ex + 2) / r).toInt() + RIM) + RIM - left
      h = min(high, min(y1, ((ey + 2) / r).toInt() + RIM) + RIM) - top
      n = w * h
      return w > 2 * RIM && h > RIM
    }

    /** How much of photo [k] is shown: 1, and a soft edge. */
    private fun own(lab: ByteArray, k: Int) {
      val o = desk.own
      // for each column the two of the sheet it lies between, and how far
      val c0 = IntArray(w) { Math.floorMod(floor((left + it + 0.5) * r - 0.5).toInt(), CW) }
      val f = FloatArray(w) { ((left + it + 0.5) * r - 0.5).let { u -> u - floor(u) }.toFloat() }
      for (y in 0 until h) {
        val v = ((top + y + 0.5) * r - 0.5).coerceIn(0.0, CH - 1.0).toFloat()
        val j = min(v.toInt(), CH - 2)
        val fv = v - j
        for (x in 0 until w) {
          val a = c0[x]
          val b = if (a + 1 == CW) 0 else a + 1
          var g = 0f
          if (lab[j * CW + a].toInt() == k) g += (1 - f[x]) * (1 - fv)
          if (lab[j * CW + b].toInt() == k) g += f[x] * (1 - fv)
          if (lab[(j + 1) * CW + a].toInt() == k) g += (1 - f[x]) * fv
          if (lab[(j + 1) * CW + b].toInt() == k) g += f[x] * fv
          o[y * w + x] = if (g >= 0.5f) 1f else 0f
        }
      }
      with(o, 1) { Imgproc.GaussianBlur(it, it, Size(0.0, 0.0), 0.15 * s) }
    }

    /** Photo [k] in here, light put right, and where it shows something. False = nowhere. */
    private fun piece(k: Int, photo: (Int) -> Mat, to: Desk.Side): Boolean {
      val p = shots[k]
      val off = PanoMath.wrap(left / s - p.mid)
      val m = where(p, off, TOP - top / s, w, h, s, out = desk.at)
      if (!inside(m, 0, n, to.on)) return false
      // only the part of the photo that is needed is made floats
      var ax = lens.w; var ay = lens.h; var ex = 0; var ey = 0
      for (i in 0 until n) {
        val x = m[2 * i].coerceIn(0f, lens.w - 1f).toInt()
        val y = m[2 * i + 1].coerceIn(0f, lens.h - 1f).toInt()
        if (x < ax) ax = x
        if (x > ex) ex = x
        if (y < ay) ay = y
        if (y > ey) ey = y
      }
      ex = min(ex + 2, lens.w); ey = min(ey + 2, lens.h)
      ax = max(ax - 1, 0); ay = max(ay - 1, 0)
      for (i in 0 until n) { m[2 * i] -= ax; m[2 * i + 1] -= ay }
      val c = to.c
      Bag().use { b ->
        val some = colours(b.add(photo(k).submat(Rect(ax, ay, ex - ax, ey - ay))), b)
        val at = b.add(Mat(h, w, CvType.CV_32FC2))
        at.put(0, 0, m)
        val laid = b.mat()
        Imgproc.remap(some, laid, at, b.mat(), Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
        laid.get(0, 0, c)
        Imgproc.blur(laid, laid, Size(9.0, 9.0))
        laid.get(0, 0, to.low)
      }
      // its light, from the sheet for the cuts
      val g = p.lay.light
      val begin = (off + p.mid) * CS - p.x0
      val c0 = IntArray(w)
      val f = FloatArray(w) { x -> val u = (begin + (x + 0.5) * r - 0.5).coerceIn(0.0, CWW - 1.0); c0[x] = min(u.toInt(), CWW - 2); (u - c0[x]).toFloat() }
      for (y in 0 until h) {
        val v = ((top + y + 0.5) * r - 0.5).coerceIn(0.0, CH - 1.0).toFloat()
        val j = min(v.toInt(), CH - 2)
        val fv = v - j
        for (x in 0 until w) {
          val i = 3 * (y * w + x)
          val q = 3 * (j * CWW + c0[x])
          val d = q + 3 * CWW
          val g00 = (1 - f[x]) * (1 - fv)
          val g01 = f[x] * (1 - fv)
          val g10 = (1 - f[x]) * fv
          val g11 = f[x] * fv
          val gain = g[q] * g00 + g[q + 3] * g01 + g[d] * g10 + g[d + 3] * g11
          c[i] = (c[i] + 0.02f) * gain - 0.02f
          // as [put], but the noise of the colour gets no stronger with the light
          val more = strong(to.low[i], gain) - 1
          for (e in 1..2) {
            val soft = to.low[i + e]
            val fine = c[i + e] - soft
            c[i + e] += more * (soft - 0.5f + fine * ((abs(fine) - 0.008f) / 0.016f).coerceIn(0f, 1f)) + g[q + e] * g00 + g[q + 3 + e] * g01 + g[d + e] * g10 + g[d + 3 + e] * g11
          }
        }
      }
      return true
    }

    /** Photo [k], and where the photos next to it show the very same the average of them. */
    private fun fused(k: Int, photo: (Int) -> Mat) {
      val a = desk.a
      val b = desk.b
      val sum = desk.all
      val many = desk.many
      a.c.copyInto(sum, 0, 0, 3 * n)
      many.fill(1f, 0, n)
      parts(a)
      val m = shots.size
      for (j in intArrayOf((k + m - 1) % m, (k + 1) % m)) {
        if (!piece(j, photo, b)) continue
        parts(b)
        for (i in 0 until n) {
          desk.both[i] = a.fine[i] * b.fine[i]
          desk.far[i] = abs(b.low[3 * i] - a.low[3 * i]) + abs(b.low[3 * i + 1] - a.low[3 * i + 1]) + abs(b.low[3 * i + 2] - a.low[3 * i + 2])
        }
        with(desk.both, 1) { Imgproc.blur(it, it, BOX) }
        Bag().use { g ->
          with(desk.far, 1) { Imgproc.dilate(it, it, g.add(Mat.ones(5, 5, CvType.CV_8U))) }
          val ok = g.add(Mat(h, w, CvType.CV_8UC1))
          ok.put(0, 0, b.on)
          Imgproc.erode(ok, ok, g.add(Mat.ones(9, 9, CvType.CV_8U)))
          ok.get(0, 0, desk.on)
        }
        val less = b.low
        for (i in 0 until n) {
          val q = desk.far[i] / 0.03f
          val va = max(a.much[i], 0f)
          val vb = max(b.much[i], 0f)
          val like = desk.both[i] / sqrt(va * vb + 1e-9f) // a thin line in both must lie in the same place
          val drawn = ((sqrt(max(va, vb)) - 0.003f) / 0.003f).coerceIn(0f, 1f)
          val g = if (desk.on[i].toInt() == 0 || !(desk.far[i] < 0.12f)) 0f else exp(-q * q) * (1 - drawn * ((0.9f - like) / 0.2f).coerceIn(0f, 1f))
          desk.far[i] = if (g > 0.001f) g else 0f // incl. not a number
          desk.both[i] = desk.far[i]
          for (z in 0..2) less[3 * i + z] = if (desk.far[i] > 0) (a.c[3 * i + z] - b.c[3 * i + z]) * desk.far[i] else 0f
        }
        // its light is a little another one, and where it ends that would be a line on the wall: only what is finer than [SLOW] is taken from it, and that calms the noise
        with(less, 3) { Imgproc.blur(it, it, SLOW) }
        with(desk.both, 1) { Imgproc.blur(it, it, SLOW) }
        for (i in 0 until n) {
          val g = desk.far[i]
          if (!(g > 0)) continue
          val all = 1 / (desk.both[i] + 1e-5f)
          for (z in 0..2) sum[3 * i + z] += (b.c[3 * i + z] + less[3 * i + z] * all) * g
          many[i] += g
        }
      }
      for (i in 0 until n) for (z in 0..2) sum[3 * i + z] /= many[i]
    }

    /** The soft picture, what is finer in its brightness, and how much of that there is round about. */
    private fun parts(p: Desk.Side) {
      Bag().use { b ->
        val m = b.add(Mat(h, w, CvType.CV_32FC3))
        m.put(0, 0, p.c)
        val one = b.mat()
        Core.extractChannel(m, one, 0)
        Imgproc.blur(m, m, Size(9.0, 9.0))
        Imgproc.GaussianBlur(one, one, Size(0.0, 0.0), 1.3)
        m.get(0, 0, p.low)
        one.get(0, 0, p.fine)
      }
      for (i in 0 until n) { p.fine[i] -= p.low[3 * i]; p.much[i] = p.fine[i] * p.fine[i] }
      with(p.much, 1) { Imgproc.blur(it, it, BOX) }
    }

    /** Lets OpenCV work on an array. */
    private inline fun with(v: FloatArray, c: Int, job: (Mat) -> Unit) {
      val m = Mat(h, w, CvType.CV_32FC(c))
      try { m.put(0, 0, v); job(m); m.get(0, 0, v) } finally { m.release() }
    }
  }

  /** More than 6 degrees of a column gone that the phone's picture has: something went wrong, then rather that one. */
  private fun holes(seen: Mat) = Bag().use { b ->
    val size = Size(360.0, (WH / PP).toDouble())
    fun share(m: Mat): FloatArray {
      val t = b.mat()
      m.convertTo(t, CvType.CV_8U, 255.0)
      Imgproc.resize(t, t, size, 0.0, 0.0, Imgproc.INTER_AREA)
      t.convertTo(t, CvType.CV_32F, 1 / 255.0)
      return floats(t).also { b.drop(t) }
    }
    val had = share(panoOn)
    val has = share(seen)
    val most = (0 until 360).maxOf { x -> (0 until WH / PP).count { had[it * 360 + x] > 0.99f && has[it * 360 + x] <= 0.5f } }
    say("level: at most $most degrees of a column lost against the phone's picture")
    if (most > 6) error("a hole of $most degrees")
  }

  companion object {
    const val TOP = 26.0
    const val BOTTOM = -47.0

    private const val RAD = PI / 180
    /** px a degree for finding and cutting */
    private const val PP = 8
    /** a photo's window: degrees to each side of its bearing */
    private const val HALF = 32
    /** the soft warp: a node every so many degrees */
    private const val MD = 4
    /** the sheet for the cuts: px a degree */
    private const val CS = 4
    /** one photo about every so many degrees */
    private const val STEP = 17.0
    private const val STIFF = 1.2
    private const val WW = 2 * HALF * PP
    private const val WH = 73 * PP
    private const val WIDE = 360 * PP
    private const val MW = 2 * HALF / MD + 1
    private const val MH = 20
    private const val CW = 360 * CS
    private const val CH = 73 * CS
    private const val CWW = 2 * HALF * CS
    /** cells of a degree, for the light */
    private const val GW = 2 * HALF
    private const val GH = 73
    private const val FW = 720
    private const val FH = 146
    /** how far corners are looked for in each round, px */
    private val REACH = intArrayOf(26, 9, 7)
    /** px beside it from which on a corner counts less, step by step */
    private val SOFT = arrayOf(doubleArrayOf(40.0, 20.0, 10.0, 5.0, 3.0), doubleArrayOf(8.0, 4.0, 2.5, 2.0), doubleArrayOf(4.0, 3.0, 2.0))
    /** a filled circle of 7 px as OpenCV draws it: half its width, from the middle row on */
    private val ROUND = intArrayOf(7, 6, 6, 6, 5, 4, 3, 0)
    /** the light: blurs in degrees, and how much each counts */
    private val WIDER = listOf(3.0 to 1f, 8.0 to 0.05f, 25.0 to 0.003f)
    private const val DARK = 1f / 255
    /** Cr and Cb together so far off: another thing */
    private const val FAR_COLOUR = 0.025f
    /** degrees beside a cut in which the light of the two photos comes together */
    private const val FADE = 12
    /** so many finds, the best first, get a photo that shows them whole */
    private const val FINDS = 6
    /** a cut never comes so near to one of these, degrees; and rather not so near */
    private const val CLOSE_ROUND = 2.5
    private const val WIDE_ROUND = 5.0
    /** ... and to the other finds */
    private const val BESIDE = 2.5
    /** so many degrees beyond the next photo's bearing may a photo be shown for the sake of a find */
    private const val FURTHER = 12
    /** what it costs to leave out the photo that has to show a find: more than any cut */
    private const val SKIPPED = 300f
    /** nearer to a photo's edge a thing is not whole, px */
    private const val EDGE = 6
    /** a piece of the panorama that is looked for in a photo, px */
    private const val PIECE = 161
    /** degrees, for the slope of a warp */
    private const val STEPS = 0.1
    /** what is painted at once, px */
    private const val TILE = 384
    /** as far as the blurs reach, px: 14 the soft edge, 11 the comparison with the neighbours */
    private const val RIM = 16
    private val BOX = Size(13.0, 13.0)
    /** px: what is wider than this is light, not noise */
    private val SLOW = Size(33.0, 33.0)

    /** The picture as the phone stored it: when the new one can't be made. final.py's marks look things up in it too. */
    fun phone(b: StoredBand): SphereBand {
      val pic = b.picture()
      try {
        return SphereBand(pic, SphereChart.seenIn(pic), b.top)
      } catch (e: Throwable) {
        pic.release()
        throw e
      }
    }

    private fun floats(m: Mat) = FloatArray(m.rows() * m.cols() * m.channels()).also { m.get(0, 0, it) }
    private fun bytes(m: Mat) = ByteArray(m.rows() * m.cols()).also { m.get(0, 0, it) }

    /** RGB, 8 bit -> Y Cr Cb, 0..1. Stays with [b]. */
    private fun colours(rgb: Mat, b: Bag): Mat {
      val f = b.mat()
      rgb.convertTo(f, CvType.CV_32F, 1 / 255.0)
      Imgproc.cvtColor(f, f, Imgproc.COLOR_RGB2YCrCb)
      return f
    }

    /** How steep it is at each place. */
    private fun slope(v: FloatArray, w: Int, h: Int, scale: Double): FloatArray = Bag().use { b ->
      val m = b.add(Mat(h, w, CvType.CV_32F))
      m.put(0, 0, v)
      val d = b.mat()
      Imgproc.Sobel(m, d, CvType.CV_32F, 1, 0, 3, scale)
      val x = floats(d)
      Imgproc.Sobel(m, d, CvType.CV_32F, 0, 1, 3, scale)
      val y = floats(d)
      for (k in x.indices) x[k] = sqrt(x[k] * x[k] + y[k] * y[k])
      x
    }

    /** Between four values, the edge goes on outside. */
    private fun between(v: FloatArray, w: Int, h: Int, x: Double, y: Double): Float {
      val u = x.coerceIn(0.0, w - 1.0)
      val r = y.coerceIn(0.0, h - 1.0)
      val i = min(u.toInt(), w - 2)
      val j = min(r.toInt(), h - 2)
      val a = (u - i).toFloat()
      val b = (r - j).toFloat()
      val k = j * w + i
      return (v[k] * (1 - a) + v[k + 1] * a) * (1 - b) + (v[k + w] * (1 - a) + v[k + w + 1] * a) * b
    }
  }
}

/**
 * Soft warps of several photos, solved together (level.py's warps; align.py's joint is the same sum): each photo has a mesh of [mw] x [mh] nodes that
 * move right and down, as smoothly as possible. [first] = weight of the first differences; second ones count 1, mixed ones 1.4.
 *
 * All together that is up to 14,000 unknowns. Each photo alone is a narrow matrix that is solved at once; conjugate gradients with that as the helper
 * bring them together in a few dozen steps.
 */
internal class SphereSoft(private val photos: Int, private val mw: Int, private val mh: Int, private val first: Double, private val crew: Crew? = null) {
  /** Places where the warp of photo [plus] minus that of photo [minus] (-1 = none) was measured. */
  class Same(val plus: Int, val minus: Int, val n: Int, val weight: Double) {
    /** the upper left node and the shares of the four nodes, for each of the two */
    val node = IntArray(2 * n)
    val part = DoubleArray(8 * n)
    val d = DoubleArray(2 * n)
    /** how sure each way: xx, xy, yy */
    val sure = DoubleArray(3 * n)

    /** Number [k]: at node place ([px], [py]) of [plus] and ([mx], [my]) of [minus] it is ([dx], [dy]). */
    fun put(k: Int, px: Double, py: Double, mx: Double, my: Double, dx: Double, dy: Double, xx: Double, xy: Double, yy: Double, mw: Int, mh: Int) {
      for (e in 0..1) {
        val x = (if (e == 0) px else mx).coerceIn(0.0, mw - 1.001)
        val y = (if (e == 0) py else my).coerceIn(0.0, mh - 1.001)
        val a = x - x.toInt()
        val b = y - y.toInt()
        node[2 * k + e] = y.toInt() * mw + x.toInt()
        val o = 8 * k + 4 * e
        part[o] = (1 - a) * (1 - b); part[o + 1] = a * (1 - b); part[o + 2] = (1 - a) * b; part[o + 3] = a * b
      }
      d[2 * k] = dx; d[2 * k + 1] = dy
      sure[3 * k] = xx; sure[3 * k + 1] = xy; sure[3 * k + 2] = yy
    }
  }

  private val nodes = mw * mh
  private val size = 2 * nodes
  /** next to the diagonal: two rows of nodes, right and down */
  private val band = 4 * mw + 1
  private val row = band + 1
  /** the smoothness of one photo: lower half, row by row, the diagonal last */
  private val calm = DoubleArray(size * row)
  /** what of a row of it is not 0, left of the diagonal: from [begin] of the row on, the columns [near] and the numbers [much] */
  private val begin = IntArray(size + 1)
  private val near: IntArray
  private val much: DoubleArray
  /** steps the last [solve] took */
  var steps = 0
    private set

  init {
    fun add(at: IntArray, c: DoubleArray) {
      for (i in at.indices) for (j in at.indices) if (at[j] <= at[i]) for (e in 0..1) {
        val r = 2 * at[i] + e
        calm[r * row + band - 2 * (at[i] - at[j])] += c[i] * c[j]
      }
    }
    val one = doubleArrayOf(first, -first)
    val two = doubleArrayOf(1.0, -2.0, 1.0)
    val mix = doubleArrayOf(1.4, -1.4, -1.4, 1.4)
    for (y in 0 until mh) for (x in 0 until mw) {
      val i = y * mw + x
      if (x + 1 < mw) add(intArrayOf(i, i + 1), one)
      if (y + 1 < mh) add(intArrayOf(i, i + mw), one)
      if (x + 2 < mw) add(intArrayOf(i, i + 1, i + 2), two)
      if (y + 2 < mh) add(intArrayOf(i, i + mw, i + 2 * mw), two)
      if (x + 1 < mw && y + 1 < mh) add(intArrayOf(i, i + 1, i + mw, i + mw + 1), mix)
    }
    val c = ArrayList<Int>()
    val v = ArrayList<Double>()
    for (r in 0 until size) {
      for (q in r - 1 downTo max(0, r - band)) if (calm[r * row + band - r + q] != 0.0) { c.add(q); v.add(calm[r * row + band - r + q]) }
      begin[r + 1] = c.size
    }
    near = c.toIntArray()
    much = v.toDoubleArray()
  }

  /**
   * For each photo x and y of every node in turn. [stiff]: of the smoothness. [own]: a weak hold to 0. [soft]: from how far beside it a place counts less, one
   * solve after the other, as 1 / (1 + (e / soft)^2)^power. [start]: the warp there is already; it is the sum that has to be smooth. Not in the answer.
   */
  fun solve(
    all: List<Same>, stiff: Double, own: Double, soft: DoubleArray, power: (Double) -> Int = { 2 }, start: Array<DoubleArray>? = null, check: () -> Unit,
  ): Array<DoubleArray> {
    val x = Array(photos) { DoubleArray(size) }
    val k = stiff * stiff
    steps = 0
    for (s in soft) {
      check()
      // how much each place counts now, times how sure it is each way
      val e = misses(all, x)
      val w = Array(all.size) { a ->
        val m = all[a]
        DoubleArray(3 * m.n) { i ->
          val q = 1 + (e[a][i / 3] / s) * (e[a][i / 3] / s)
          m.sure[i] * m.weight / (if (power(s) == 1) q else q * q)
        }
      }
      val b = Array(photos) { DoubleArray(size) }
      if (start != null) for (p in 0 until photos) smooth(start[p], b[p], -k)
      for ((a, m) in all.withIndex()) for (i in 0 until m.n) {
        val u = w[a][3 * i] * m.d[2 * i] + w[a][3 * i + 1] * m.d[2 * i + 1]
        val v = w[a][3 * i + 1] * m.d[2 * i] + w[a][3 * i + 2] * m.d[2 * i + 1]
        spread(m, i, u, v, b)
      }
      val alone = alone(all, w, k, own)
      steps += gradients(all, w, k, own, alone, b, x, check)
    }
    return x
  }

  /** How far beside each place the warps [x] are, in the ways that are sure. */
  fun misses(all: List<Same>, x: Array<DoubleArray>): List<DoubleArray> {
    val o = DoubleArray(2)
    return all.map { m ->
      DoubleArray(m.n) { i ->
        value(m, i, x, o)
        val u = o[0] - m.d[2 * i]
        val v = o[1] - m.d[2 * i + 1]
        sqrt(max(u * u * m.sure[3 * i] + 2 * u * v * m.sure[3 * i + 1] + v * v * m.sure[3 * i + 2], 0.0))
      }
    }
  }

  private fun value(m: Same, i: Int, x: Array<DoubleArray>, o: DoubleArray) {
    o[0] = 0.0; o[1] = 0.0
    for (e in 0..(if (m.minus < 0) 0 else 1)) {
      val v = x[if (e == 0) m.plus else m.minus]
      val a = 2 * m.node[2 * i + e]
      val c = a + 2 * mw
      val p = 8 * i + 4 * e
      val g = m.part
      val sign = if (e == 0) 1 else -1
      o[0] += sign * (g[p] * v[a] + g[p + 1] * v[a + 2] + g[p + 2] * v[c] + g[p + 3] * v[c + 2])
      o[1] += sign * (g[p] * v[a + 1] + g[p + 1] * v[a + 3] + g[p + 2] * v[c + 1] + g[p + 3] * v[c + 3])
    }
  }

  /** The other way round: ([u], [v]) at place [i] goes to its nodes. */
  private fun spread(m: Same, i: Int, u: Double, v: Double, to: Array<DoubleArray>) {
    for (e in 0..(if (m.minus < 0) 0 else 1)) {
      val t = to[if (e == 0) m.plus else m.minus]
      val a = 2 * m.node[2 * i + e]
      val p = 8 * i + 4 * e
      val sign = if (e == 0) 1 else -1
      for (q in 0..3) {
        val g = sign * m.part[p + q]
        val n = a + (q and 1) * 2 + (q shr 1) * 2 * mw
        t[n] += g * u
        t[n + 1] += g * v
      }
    }
  }

  /** [to] += [times] x smoothness x [x], of one photo. */
  private fun smooth(x: DoubleArray, to: DoubleArray, times: Double) {
    for (r in 0 until size) {
      var sum = calm[r * row + band] * x[r]
      val xr = times * x[r]
      for (i in begin[r] until begin[r + 1]) { val c = near[i]; val v = much[i]; sum += v * x[c]; to[c] += v * xr }
      to[r] += times * sum
    }
  }

  /** The matrix of each photo as if the others stood still, as its root (Cholesky). */
  private fun alone(all: List<Same>, w: Array<DoubleArray>, k: Double, own: Double): Array<DoubleArray> {
    val out = Array(photos) { DoubleArray(size * row) { i -> k * calm[i] + if (i % row == band) own else 0.0 } }
    for ((a, m) in all.withIndex()) for (i in 0 until m.n) for (e in 0..(if (m.minus < 0) 0 else 1)) {
      val t = out[if (e == 0) m.plus else m.minus]
      val n = m.node[2 * i + e]
      val p = 8 * i + 4 * e
      for (q in 0..3) for (z in 0..q) {
        val g = m.part[p + q] * m.part[p + z]
        val r = 2 * (n + (q and 1) + (q shr 1) * mw)
        val c = 2 * (n + (z and 1) + (z shr 1) * mw)
        t[r * row + band - r + c] += g * w[a][3 * i]
        t[(r + 1) * row + band - r + c] += g * w[a][3 * i + 2]
        t[(r + 1) * row + band - r - 1 + c] += g * w[a][3 * i + 1]
        if (z != q) t[r * row + band - r + c + 1] += g * w[a][3 * i + 1]
      }
    }
    each { p -> val t = out[p]; for (r in 0 until size) {
      val at = r * row + band - r // t[at + c] = row r, column c
      val from = max(0, r - band)
      for (c in from..r) {
        val up = c * row + band - c
        var v = t[at + c]
        for (q in max(from, c - band) until c) v -= t[at + q] * t[up + q]
        t[at + c] = if (c < r) v / t[up + c] else sqrt(max(v, 1e-12))
      }
    } }
    return out
  }

  /** [job] for each photo, in portions, side by side if somebody helps. */
  private fun each(job: (Int) -> Unit) {
    val many = min(PORTIONS, photos)
    if (crew == null) for (p in 0 until photos) job(p) else crew.each(many) { e -> for (p in photos * e / many until photos * (e + 1) / many) job(p) }
  }

  private fun solved(t: DoubleArray, b: DoubleArray, x: DoubleArray) {
    for (r in 0 until size) {
      val at = r * row + band - r
      var v = b[r]
      for (c in max(0, r - band) until r) v -= t[at + c] * x[c]
      x[r] = v / t[at + r]
    }
    for (r in size - 1 downTo 0) {
      val at = r * row + band - r
      val v = x[r] / t[at + r]
      x[r] = v
      for (c in max(0, r - band) until r) x[c] -= t[at + c] * v
    }
  }

  /** From [x] on, until what is left is nothing against [b]. Gives the steps. */
  private fun gradients(
    all: List<Same>, w: Array<DoubleArray>, k: Double, own: Double, alone: Array<DoubleArray>, b: Array<DoubleArray>, x: Array<DoubleArray>, check: () -> Unit,
  ): Int {
    val o = DoubleArray(2)
    /** what is beside the photos' own smoothness */
    fun join(p: Array<DoubleArray>, to: Array<DoubleArray>) {
      for ((a, m) in all.withIndex()) for (i in 0 until m.n) {
        value(m, i, p, o)
        spread(m, i, w[a][3 * i] * o[0] + w[a][3 * i + 1] * o[1], w[a][3 * i + 1] * o[0] + w[a][3 * i + 2] * o[1], to)
      }
    }
    fun alike(v: DoubleArray, t: DoubleArray) { for (j in 0 until size) t[j] = own * v[j]; smooth(v, t, k) }
    fun dot(p: DoubleArray, q: DoubleArray): Double { var v = 0.0; for (j in 0 until size) v += p[j] * q[j]; return v }
    fun empty() = Array(photos) { DoubleArray(size) }
    val r = empty()
    val z = empty()
    val p = empty()
    val q = empty()
    val part = DoubleArray(photos) // of a sum, by photo
    each { i -> solved(alone[i], b[i], z[i]); part[i] = dot(b[i], z[i]); alike(x[i], r[i]) }
    val end = NEAR * part.sum()
    join(x, r)
    each { i -> for (j in 0 until size) r[i][j] = b[i][j] - r[i][j]; solved(alone[i], r[i], z[i]); part[i] = dot(r[i], z[i]) }
    var now = part.sum()
    var f = 0.0
    var n = 0
    while (n < MOST && now > end) {
      if (n % 16 == 0) check()
      n++
      each { i -> val a = p[i]; val c = z[i]; for (j in 0 until size) a[j] = c[j] + f * a[j]; alike(a, q[i]) }
      join(p, q)
      for (i in 0 until photos) part[i] = dot(p[i], q[i])
      val a = now / part.sum()
      each { i ->
        val c = x[i]; val d = p[i]; val e = r[i]; val g = q[i]
        for (j in 0 until size) { c[j] += a * d[j]; e[j] -= a * g[j] }
        solved(alone[i], e, z[i])
        part[i] = dot(e, z[i])
      }
      val next = part.sum()
      if (!next.isFinite()) error("the warps run away")
      f = next / now
      now = next
    }
    return n
  }

  private companion object {
    const val MOST = 400
    /** What may be left, squared: a hundred thousandth of the warps. For a hundred millionth it takes twice the steps. */
    const val NEAR = 1e-10
    /** The photos are shared out in so many portions. */
    const val PORTIONS = 6
  }
}
