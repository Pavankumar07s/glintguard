package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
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

/** This room can't be shown from above with real pictures: today's view stays. [why]: one short word for the log. */
internal class SpaceNo(val why: String, more: String = "") : Exception("$why $more".trim())

/**
 * Floor and four upright walls. Metres from the standing point, x right of the turn's start, y ahead, z up.
 * The walls go 0 = u-, 1 = u+, 2 = v-, 3 = v+: 0 is opposite 1, and 2 opposite 3.
 */
internal class SpaceBox(
  /** z of the floor, below 0 */
  val ground: Double,
  /** outward directions, 1 long: x0 y0 x1 y1 .. ; wall i is n.(x, y) = [away] of i */
  val out: DoubleArray, val away: DoubleArray,
  /** where each wall begins and ends on the floor: x y x y of wall 0, then wall 1 .. */
  val ends: DoubleArray,
  /** height of the skirting */
  val skirt: Double,
  /** numbers that say how well it was found, for the log */
  val signs: Map<String, Double> = emptyMap(),
) {
  /** Of a sheet all round, [perDeg] cells a degree, [rows] rows from [top] degrees downwards: 1 / distance of wall or floor, and which it is (0..3 wall, 4 floor). */
  fun shell(perDeg: Int, rows: Int, near: FloatArray, which: ByteArray, top: Double = SpaceRoom.TOP) {
    val w = 360 * perDeg
    val wall = DoubleArray(w)
    val mine = ByteArray(w)
    for (x in 0 until w) {
      val a = (x + 0.5) / perDeg * RAD
      wall[x] = -1e9
      for (i in 0..3) {
        val r = (sin(a) * out[2 * i] + cos(a) * out[2 * i + 1]) / away[i]
        if (r > wall[x]) { wall[x] = r; mine[x] = i.toByte() }
      }
    }
    for (y in 0 until rows) {
      val e = (top - (y + 0.5) / perDeg) * RAD
      val c = cos(e)
      val f = sin(e) / ground
      for (x in 0 until w) {
        val r = wall[x] * c
        near[y * w + x] = max(r, f).toFloat()
        which[y * w + x] = if (f > r) 4 else mine[x]
      }
    }
  }

  private companion object { const val RAD = PI / 180 }
}

/** What in the sphere is bare floor or bare wall, by its colour. A sheet, [SpaceRoom.W] x [SpaceRoom.H]: 4 cells a degree, bearing (x + .5) / 4, elevation 18 - (y + .5) / 4. */
internal class SpaceCalm(
  /** how far from the bare tone; under 1 is bare */
  val diff: FloatArray,
  /** 0 = wall, 1 = floor, 2 = skirting */
  val cls: ByteArray,
  /** lamp light and shadow that lie on something bare */
  val light: BooleanArray, val shade: BooleanArray,
  /** 0..3 = wall, 4 = floor, and 1 / its distance: as [SpaceBox.shell] */
  val which: ByteArray, val near: FloatArray,
)

/**
 * The room from above, step "room": where the floor and the four walls are, measured in the finished sphere itself: a wall stands where its skirting runs round the
 * room in the picture. Then what of them is bare. work/sphere/model: box.py and calm.py. No Android in here.
 *
 * Not every room has four walls with a skirting. [box] says no ([SpaceNo]) rather than guess. Its word for the log is one of: "no lap" (the floor was not photographed),
 * "solve" (the solved places can't be right), "skirting" (not seen on two walls that meet), "wall" (one is hidden, and points and corners do not tell), "open" (much lies behind a
 * wall), "corner" (much stands high up inside: not four sides, or a large cupboard), "points" (they are not where the walls are), "size".
 */
internal object SpaceRoom {
  const val TOP = 18.0
  /** the sheet of [SpaceCalm]: cells a degree, wide, high */
  const val K = 4
  const val W = 360 * K
  const val H = 360
  private const val RAD = PI / 180

  // the sheet in which the skirting is looked for: from [HIGH] degrees down to the feet
  const val FINE = 8
  const val HIGH = 34.0
  const val FINE_H = 992

  /** Throws [SpaceNo] when no four walls are found that can be trusted. */
  fun box(look: SpaceLook, s: SphereSolved, crew: Crew, check: () -> Unit): SpaceBox {
    trust(s)
    check()
    val sheet = look.sheet(FINE, FINE_H, HIGH, crew)
    try { return box(sheet, s, crew, check) } finally { sheet.release() }
  }

  /** [sheet]: the sphere laid out, RGB, 360 * [FINE] x [FINE_H], from [HIGH] degrees downwards. */
  fun box(sheet: Mat, s: SphereSolved, crew: Crew, check: () -> Unit): SpaceBox {
    trust(s)
    return Walls(sheet, s, crew, check).run()
  }

  /** Can the solved places be used at all? */
  private fun trust(s: SphereSolved) {
    if (s.floor == 0) throw SpaceNo("no lap")
    if (!s.ground.isFinite() || s.ground > -0.8 || s.ground < -2.4) throw SpaceNo("solve", "floor at ${s.ground}")
    val good = s.apart.count { it > APART }
    if (good < LEAST_POINTS) throw SpaceNo("solve", "$good points")
    val miss = middle(FloatArray(s.miss.size) { s.miss[it].toFloat() }, 0.5)
    if (!(miss < MOST_MISS)) throw SpaceNo("solve", "$miss px beside")
  }

  private const val APART = 2.0
  private const val LEAST_POINTS = 300
  private const val MOST_MISS = 2.5f

  private const val SLOPES = 4096
  private val angle = DoubleArray(SLOPES + 1) { atan(it.toDouble() / SLOPES) / RAD }

  private class Walls(sheet: Mat, private val s: SphereSolved, private val crew: Crew, private val check: () -> Unit) {
    private val w = 360 * FINE
    private val h = FINE_H
    private val g = s.ground
    /** log of the light, and how much it changes sideways along an upright line. One column more than a turn, so that reading goes round */
    private val light: FloatArray
    private val edge: FloatArray
    /** [TILES], [PLAIN] or 0. Half as fine as the sheet */
    private val kind: ByteArray

    init {
      if (sheet.cols() != w || sheet.rows() != h || sheet.type() != CvType.CV_8UC3) error("sheet")
      Bag().use { b ->
        val soft = b.add(ring(b.add(logLight(sheet)), 20) { a, o -> Imgproc.GaussianBlur(a, o, Size(0.0, 0.0), 1.5) })
        light = wrapped(soft)
        val line = FloatArray(w)
        val jump = FloatArray(w)
        val d = b.add(Mat(h, w, CvType.CV_32F))
        for (y in 0 until h) {
          soft.get(y, 0, line)
          for (x in 0 until w) jump[x] = abs(line[x] - line[if (x < 6) x - 6 + w else x - 6])
          d.put(y, 0, jump)
        }
        val mean = b.mat()
        Imgproc.blur(d, mean, Size(1.0, 41.0))
        edge = wrapped(mean)
        val small = b.mat()
        Imgproc.resize(sheet, small, Size(w / 2.0, h / 2.0), 0.0, 0.0, Imgproc.INTER_AREA)
        kind = kinds(b.add(feats(small)))
      }
      check()
    }

    private fun wrapped(m: Mat): FloatArray {
      val row = FloatArray(w)
      val out = FloatArray((w + 1) * h)
      for (y in 0 until h) {
        m.get(y, 0, row)
        row.copyInto(out, y * (w + 1))
        out[y * (w + 1) + w] = row[0]
      }
      return out
    }

    /**
     * The colour that most of the picture shows from [from] to [to] degrees below the eye: log of the light, shares of red and blue. [f]: feats, half as fine as the sheet.
     */
    private fun tone(f: FloatArray, from: Double, to: Double): FloatArray {
      val part = ((HIGH + from) * FINE / 2).toInt() * (w / 2) until ((HIGH + to) * FINE / 2).toInt() * (w / 2)
      val many = IntArray(BINS * BINS)
      fun bin(x: Float) = (x / TINT).toInt().coerceIn(1, BINS - 2)
      for (i in part) many[bin(f[3 * i + 1]) * BINS + bin(f[3 * i + 2])]++
      fun round(k: Int) = (-1..1).sumOf { a -> (-1..1).sumOf { many[k + a * BINS + it] } }
      val best = (1 until BINS - 1).flatMap { a -> (1 until BINS - 1).map { a * BINS + it } }.maxByOrNull(::round)!!
      val own = part.filter { abs(bin(f[3 * it + 1]) - best / BINS) < 2 && abs(bin(f[3 * it + 2]) - best % BINS) < 2 }
      return FloatArray(3) { k -> middle(FloatArray(own.size) { f[3 * own[it] + k] }, 0.5) }
    }

    /**
     * What has the floor's colour, what the walls', and what neither. A line on the floor has floor on this side of it: the upper edge of a bed or of a pillow before a light
     * wall looks just like a skirting, and a wall was found that way at twice its distance. And where one sees the wall's colour, there is no floor.
     */
    private fun kinds(m: Mat): ByteArray {
      val f = FloatArray(3 * m.cols() * m.rows()).also { m.get(0, 0, it) }
      val low = tone(f, 45.0, 62.0)
      val high = tone(f, -12.0, 8.0)
      val two = sq2((low[1] - high[1]) / TINT) + sq2((low[2] - high[2]) / TINT) > 1.5f * 1.5f
      return ByteArray(f.size / 3) { i ->
        fun off(t: FloatArray) = sq2((f[3 * i + 1] - t[1]) / TINT) + sq2((f[3 * i + 2] - t[2]) / TINT)
        fun lit(t: FloatArray) = f[3 * i] - t[0] > -1f && f[3 * i] - t[0] < 0.8f
        val a = off(low)
        val b = if (two) off(high) else 1e9f
        (if (a <= b) (if (a < 9f && lit(low)) TILES else 0) else if (b < 4f && lit(high)) PLAIN else 0).toByte()
      }
    }
    private fun kind(across: Int, down: Int) = kind[(down shr 6).coerceAtMost(h / 2 - 1) * (w / 2) + Math.floorMod(across shr 6, w / 2)].toInt()

    /** Places in 1/32 px, as OpenCV reads between pixels. */
    private fun across(x: Double, y: Double): Int {
      val u = abs(x)
      val v = abs(y)
      var b = if (u <= v) slope(u / v) else 90 - slope(v / u)
      if (y < 0) b = 180 - b
      if (x < 0) b = -b
      return Math.rint(((if (b < 0) b + 360 else b) * FINE - 0.5) * 32).toInt()
    }
    private fun down(z: Double, far: Double): Int {
      val u = abs(z)
      val e = if (u <= far) slope(u / far) else 90 - slope(far / u)
      return Math.rint(((HIGH - (if (z < 0) -e else e)) * FINE - 0.5) * 32).toInt().coerceIn(0, (h - 1) * 32 - 1)
    }
    /** The angle of a slope of 0..1, degrees. Asked some ten million times: from a table, right to a millionth of a degree or two. */
    private fun slope(t: Double): Double {
      val a = t * SLOPES
      val i = min(a.toInt(), SLOPES - 1)
      return angle[i] + (angle[i + 1] - angle[i]) * (a - i)
    }
    private fun at(m: FloatArray, across: Int, down: Int): Float {
      var u = across
      if (u < 0) u += w * 32 else if (u >= w * 32) u -= w * 32
      val a = (u and 31) / 32f
      val b = (down and 31) / 32f
      val o = (down shr 5) * (w + 1) + (u shr 5)
      return (m[o] * (1 - a) + m[o + 1] * a) * (1 - b) + (m[o + w + 1] * (1 - a) + m[o + w + 2] * a) * b
    }

    // ---- every line on the floor is asked whether a skirting runs along it

    /** the lines' distances: steps of 2 % */
    private val far = DoubleArray(ceil((ln(2.9 * abs(g)) - ln(0.55 * abs(g))) / 0.02).toInt()) { exp(ln(0.55 * abs(g)) + 0.02 * it) }
    private val n = far.size

    /** For each direction (1.5 degrees) and distance: light wall above, darker band, floor below. */
    private fun skirts(): Array<FloatArray> {
      val many = 177
      val phi = DoubleArray(many) { (-66 + 0.75 * it) * RAD }
      val ph = DoubleArray(many) { kotlin.math.tan(phi[it]) }
      val high = doubleArrayOf(0.075, 0.10)
      // how far down a place on a line lies does not depend on the line's direction
      val rows = Array(high.size) { k -> val hs = high[k]; val zs = doubleArrayOf(hs + 0.05, hs - 0.04, 0.03, -0.05); IntArray(n * many * 4) { i -> down(g + zs[i and 3], far[(i shr 2) / many] / cos(phi[(i shr 2) % many])) } }
      val out = Array(DIRS) { FloatArray(n) }
      crew.each(DIRS) { i ->
        if (i % 8 == 0) check()
        val on = BooleanArray(many)
        val much = FloatArray(many)
        val col = IntArray(many) { across(cos(i * STEP * RAD + phi[it]), sin(i * STEP * RAD + phi[it])) }
        for (d in 0 until n) for (k in high.indices) {
          val row = rows[k]
          for (j in 0 until many) {
            val o = (d * many + j) * 4
            val up = at(light, col[j], row[o])
            val sk = at(light, col[j], row[o + 1])
            val s2 = at(light, col[j], row[o + 2])
            val fl = at(light, col[j], row[o + 3])
            on[j] = up - sk > 0.06f && abs(sk - s2) < 0.15f && fl - s2 > -0.08f && kind(col[j], row[o + 3]) == TILES
            much[j] = (up - sk).coerceIn(0f, 0.25f)
          }
          runs(on)
          var sum = 0.0
          for (j in 0 until many) if (on[j]) sum += much[j] * min(far[d] * (1 + ph[j] * ph[j]) * 0.75 * RAD, 0.06) / 0.25
          out[i][d] = max(out[i][d], sum.toFloat())
        }
      }
      return out
    }

    /** Only runs of at least 5 stay; one that reaches an end may be 3 long there. */
    private fun runs(on: BooleanArray) {
      var j = 0
      while (j < on.size) {
        if (!on[j]) { j++; continue }
        var e = j
        while (e < on.size && on[e]) e++
        if (e - j < (if (j == 0 || e == on.size) 3 else 5)) on.fill(false, j, e)
        j = e
      }
    }

    /** And whether the points of the solve lie on the wall above it. */
    private fun points(): Array<FloatArray> {
      val q = s.points
      val use = s.apart.indices.filter { s.apart[it] > APART && q[3 * it + 2] > g + 0.25 }
      val from = ln(far[0]) - 0.01
      return Array(DIRS) { i ->
        val c = cos(i * STEP * RAD)
        val t = sin(i * STEP * RAD)
        val hit = FloatArray(n)
        for (k in use) {
          val v = (ln(max(q[3 * k] * c + q[3 * k + 1] * t, 0.1)) - from) / 0.02
          if (v >= 0 && v < n) hit[v.toInt()]++
        }
        val behind = DoubleArray(n)
        var sum = 0.0
        for (d in n - 1 downTo 0) {
          behind[d] = sum
          sum += hit[d]
        }
        FloatArray(n) { d -> var a = 0f; for (e in max(0, d - 2)..min(n - 1, d + 2)) a += min(hit[e], 60f) / 60 / 5; (a / (1 + behind[d] / 60)).toFloat() }
      }
    }

    // ---- four walls at once

    /** Turn, four distances, four small turns, and the height of the skirting, with what they were found to be worth. */
    private inner class Try(val p: DoubleArray, val hs: Double, val start: DoubleArray, like: Try?) {
      val out = DoubleArray(8)
      val ends = DoubleArray(16)
      val foot = DoubleArray(4)
      /** of the corners 0-2, 0-3, 1-2, 1-3 */
      val post = DoubleArray(4)
      val worth: Double

      init {
        for (i in 0..3) {
          val a = (p[0] + SIDE[i] + p[5 + i]) * RAD
          out[2 * i] = cos(a)
          out[2 * i + 1] = sin(a)
        }
        for (i in 0..3) for (k in 0..1) corner(out, p[1 + i], p[1 + NEXT[i] + k], i, NEXT[i] + k, ends, 4 * i + 2 * k)
        // what this doesn't change is taken over
        fun same(i: Int, from: Int, to: Int) = like != null && (from until to).all { ends[4 * i + it] == like.ends[4 * i + it] }
        var r = 0.0
        for (i in 0..3) { foot[i] = if (like != null && hs == like.hs && same(i, 0, 4)) like.foot[i] else foot(ends, i, hs); r += foot[i] }
        for (i in 0..1) for (k in 0..1) { val c = 2 * i + k; post[c] = if (like != null && same(i, 2 * k, 2 * k + 2)) like.post[c] else post(ends[4 * i + 2 * k], ends[4 * i + 2 * k + 1]); r += post[c] }
        for (i in 0..3) r -= sq(p[5 + i] / 2) * 0.05
        for (i in 0..3) r -= sq(ln(p[1 + i] / start[i]) / 0.06) * 0.05
        worth = r
      }
    }

    private fun corner(o: DoubleArray, di: Double, dj: Double, i: Int, j: Int, to: DoubleArray, at: Int) {
      val det = o[2 * i] * o[2 * j + 1] - o[2 * i + 1] * o[2 * j]
      to[at] = (di * o[2 * j + 1] - dj * o[2 * i + 1]) / det
      to[at + 1] = (o[2 * i] * dj - o[2 * j] * di) / det
    }

    /** Every 2 cm along the foot of wall [i]: [each] gets the light of the wall above the skirting, of the skirting's upper and lower part, and of the floor, and what that looks like. */
    private inline fun along(ends: DoubleArray, i: Int, hs: Double, each: (Float, Float, Float, Float, Int) -> Unit) {
      val ax = ends[4 * i]
      val ay = ends[4 * i + 1]
      val dx = ends[4 * i + 2] - ax
      val dy = ends[4 * i + 3] - ay
      val long = hypot(dx, dy)
      for (k in 0 until max(0, ceil((long - 0.08) / 0.02).toInt())) {
        val t = (0.04 + 0.02 * k) / long
        val x = ax + dx * t
        val y = ay + dy * t
        val c = across(x, y)
        val f = sqrt(x * x + y * y)
        val near = down(g - 0.04, f)
        each(at(light, c, down(g + hs + 0.05, f)), at(light, c, down(g + hs - 0.045, f)), at(light, c, down(g + 0.04, f)), at(light, c, near), kind(c, near))
      }
    }

    private fun foot(ends: DoubleArray, i: Int, hs: Double): Double {
      var sum = 0.0
      along(ends, i, hs) { up, sk, s2, fl, what ->
        if (what == PLAIN) sum -= 0.1 else if (what == TILES) sum += ((up - sk).coerceIn(-0.1f, 0.35f) + (fl - s2).coerceIn(-0.05f, 0.1f) - (abs(sk - s2) - 0.12f).coerceIn(0f, 0.3f)).coerceIn(0f, 0.4f)
      }
      return sum * 0.02
    }

    /** Is there an upright edge in the picture where two walls meet? */
    private fun post(x: Double, y: Double): Double {
      val c = across(x, y)
      val f = sqrt(x * x + y * y)
      var sum = 0.0
      for (z in POST) sum += at(edge, c, down(z, f))
      return 0.8 * (sum / POST.size / 0.12).coerceIn(0.0, 1.0)
    }

    fun run(): SpaceBox {
      val t = skirts()
      check()
      val p = points()
      // the turn whose four sides, 90 degrees apart, are best together
      val turn = Bag().use { b ->
        val pad = 4
        val m = b.add(Mat(DIRS + 2 * pad, n, CvType.CV_32F))
        for (i in 0 until DIRS + 2 * pad) m.put(i, 0, t[(i - pad + DIRS) % DIRS])
        val soft = b.mat()
        Imgproc.GaussianBlur(m, soft, Size(0.0, 0.0), 1.0)
        val row = FloatArray(n)
        val most = FloatArray(DIRS) { i -> soft.get(i + pad, 0, row); var a = -1f; for (d in 0 until n) a = max(a, row[d] + 0.5f * p[i][d]); a }
        val sum = FloatArray(QUARTER) { i -> (0..3).map { most[i + QUARTER * it] }.sum() }
        sum.indices.maxByOrNull { sum[it] }!!
      }
      // for each wall the five best distances by skirting and the three best by points
      val may = Array(4) { i ->
        val near = (-1..1).map { (turn + QUARTER * ASK[i] + it + DIRS) % DIRS }
        (listOf(t to 5, p to 3)).flatMap { (m, many) ->
          val r = FloatArray(n) { d -> near.maxOf { m[it][d] } }
          List(many) {
            val j = r.indices.maxByOrNull { r[it] }!!
            r.fill(-1f, max(0, j - 3), min(n, j + 4))
            far[j]
          }
        }.toDoubleArray()
      }
      check()
      // From one start alone the fine search sometimes stops beside the best room, and a wrong room can have as much skirting as the right one.
      // So a few starts, also of the turns next to it, and the solved points have a say in which one it is.
      val from = TURNS.flatMap { best(turn * STEP + it, may, p, turn) }.sortedByDescending { it.first }.take(STARTS).map { it.second }
      check()
      fun better(all: List<Try>, rough: Boolean): List<Try> {
        val done = arrayOfNulls<Try>(all.size)
        crew.each(all.size) { done[it] = finer(all[it], if (rough) ROUGH else CLOSE) }
        return done.map { it!! }.sortedByDescending { it.worth + agree(it.out, it.p.copyOfRange(1, 5)) }
      }
      val rough = better(from, true)
      val done = better(rough.take(LAST), false)
      return try { judge(done[0]) } catch (no: SpaceNo) {
        // What was found first is no room. Often the right one is among the others: it had a little less skirting. But a second choice has to be proved, on every wall
        val rest = (done.drop(1) + better(rough.drop(LAST), false)).sortedByDescending { it.worth + agree(it.out, it.p.copyOfRange(1, 5)) }
        rest.firstNotNullOfOrNull { t -> try { judge(t) } catch (_: SpaceNo) { null }?.takeIf(::proved) } ?: throw no
      }
    }

    /** Above the eye, where hardly any furniture is in the way, as good as all points that way lie on the wall, for each of the four. */
    private fun proved(b: SpaceBox): Boolean = (0..3).all { b.signs["many$it"]!! >= 5 && b.signs["up$it"]!! > PROVED }

    /** All combinations of the distances; a wall's foot depends on its own and its two neighbours' only, so each is asked once. */
    private fun best(turn: Double, may: Array<DoubleArray>, p: Array<FloatArray>, at: Int): List<Pair<Double, Try>> {
      val m = may[0].size
      val out = DoubleArray(8) { val a = (turn + SIDE[it / 2]) * RAD; if (it % 2 == 0) cos(a) else sin(a) }
      val foot = Array(4) { DoubleArray(m * m * m) }
      crew.each(4 * m) { job ->
        check()
        val i = job / m
        val a = job % m
        val e = DoubleArray(16)
        for (b in 0 until m) for (c in 0 until m) {
          corner(out, may[i][a], may[NEXT[i]][b], i, NEXT[i], e, 4 * i)
          corner(out, may[i][a], may[NEXT[i] + 1][c], i, NEXT[i] + 1, e, 4 * i + 2)
          foot[i][(a * m + b) * m + c] = foot(e, i, SKIRT)
        }
      }
      val post = Array(4) { q -> val i = q / 2; val j = 2 + q % 2; val e = DoubleArray(2); DoubleArray(m * m) { corner(out, may[i][it / m], may[j][it % m], i, j, e, 0); post(e[0], e[1]) } }
      val point = Array(4) { i ->
        val r = p[(at + QUARTER * ASK[i]) % DIRS]
        DoubleArray(m) { k ->
          val from = far.count { it < may[i][k] * 0.93 }
          val to = min(n, far.count { it < may[i][k] * 1.07 } + 1)
          var a = 0f
          for (d in from until to) a = max(a, r[d])
          0.8 * a
        }
      }
      val top = ArrayList<Pair<Double, IntArray>>()
      for (a in 0 until m) for (b in 0 until m) for (c in 0 until m) for (d in 0 until m) {
        val v = foot[0][(a * m + c) * m + d] + foot[1][(b * m + c) * m + d] + foot[2][(c * m + a) * m + b] + foot[3][(d * m + a) * m + b] +
          post[0][a * m + c] + post[1][a * m + d] + post[2][b * m + c] + post[3][b * m + d] + point[0][a] + point[1][b] + point[2][c] + point[3][d]
        if (top.size < MANY || v > top.last().first) {
          top.add(top.indexOfFirst { it.first < v }.let { if (it < 0) top.size else it }, v to intArrayOf(a, b, c, d))
          if (top.size > MANY) top.removeAt(MANY)
        }
      }
      val told = arrayOfNulls<Pair<Double, IntArray>>(top.size)
      crew.each(top.size) { q -> val (v, k) = top[q]; told[q] = v + agree(out, DoubleArray(4) { may[it][k[it]] }) to k }
      return told.map { it!! }.sortedByDescending { it.first }.take(EACH).map { (v, k) ->
        val start = DoubleArray(4) { may[it][k[it]] }
        Try(doubleArrayOf(turn, start[0], start[1], start[2], start[3], 0.0, 0.0, 0.0, 0.0), SKIRT, start, null).let { v to it }
      }
    }

    /** One number after the other, in finer and finer [steps]. What is asked is only what the picture shows, as in box.py. */
    private fun finer(from: Try, steps: DoubleArray): Try {
      var best = from
      fun ask(p: DoubleArray, hs: Double) { val q = Try(p, hs, from.start, best); if (q.worth > best.worth + 1e-6) best = q }
      for (st in steps) for (pass in 0 until 3) {
        check()
        val before = best
        for (i in 0..9) for (f in MOVES) {
          val q = best.p.copyOf()
          var hs = best.hs
          when {
            i == 0 -> q[0] += f * 1.5 * st
            i < 5 -> q[i] *= 1 + f * 0.03 * st
            i < 9 -> q[i] = (q[i] + f * 1.5 * st).coerceIn(-3.0, 3.0)
            else -> hs = (hs + f * 0.01 * st).coerceIn(0.05, 0.16)
          }
          ask(q, hs)
        }
        // a wall's distance and its turn hang together
        for (i in 0..3) for (f in MOVES) for (f2 in -2..2) {
          if (abs(f) > 2) continue
          val q = best.p.copyOf()
          q[1 + i] *= 1 + f * 0.03 * st
          q[5 + i] = (q[5 + i] + f2 * 1.5 * st).coerceIn(-3.0, 3.0)
          ask(q, best.hs)
        }
        // nothing got better: the next pass would ask the very same again
        if (best === before) break
      }
      return best
    }

    /** Metres of the foot of wall [i] along which a skirting is clearly seen, at least 10 cm in one go. */
    private fun clear(ends: DoubleArray, i: Int, hs: Double): Double {
      val on = ArrayList<Boolean>()
      along(ends, i, hs) { up, sk, s2, fl, what -> on.add(what == TILES && up - sk > 0.06f && abs(sk - s2) < 0.15f && fl - s2 > -0.08f) }
      val all = on.toBooleanArray()
      runs(all)
      return all.count { it } * 0.02
    }

    /** The sure points, x y z, for the sake of speed in one go. */
    private val sure = s.apart.indices.filter { s.apart[it] > APART }.let { use -> DoubleArray(3 * use.size) { s.points[3 * use[it / 3] + it % 3] } }

    /**
     * Do the solved points lie on the walls and the floor, and none far behind them? And is there no wall far behind what one sees above the eye that way: hardly any
     * furniture is that high. Each wall is asked for itself, for a chart on one of them can have more points than all others together. Nor is there one that no point comes near
     * to ([short]): all of them lie on what stands before a nearer wall.
     */
    private fun agree(out: DoubleArray, away: DoubleArray): Double {
      var near = 0
      var behind = 0
      val all = IntArray(4)
      val gone = IntArray(4)
      val high = IntArray(4)
      val front = IntArray(4)
      val to = IntArray(4)
      val nx = DoubleArray(4) { out[2 * it] / away[it] }
      val ny = DoubleArray(4) { out[2 * it + 1] / away[it] }
      for (k in sure.indices step 3) {
        var r = sure[k + 2] / g
        var at = -1
        for (i in 0..3) { val v = sure[k] * nx[i] + sure[k + 1] * ny[i]; if (v > r) { r = v; at = i } }
        if (r > 0.85 && r < 1.15) near++ else if (r > FAR) behind++
        if (at < 0) continue
        all[at]++
        if (r > FAR) gone[at]++
        if (r > REACH) to[at]++
        if (sure[k + 2] > 0) { high[at]++; if (r < SHORT) front[at]++ }
      }
      fun share(a: IntArray, of: IntArray) = (0..3).sumOf { if (of[it] < 10) 0.0 else a[it].toDouble() / of[it] }
      return (2.0 * near - 5.0 * behind) * 3 / sure.size - share(front, high) - 2 * share(gone, all) - (0..3).count { short(to[it], all[it]) }
    }

    /** Of [all] points that way only so few come near to the wall. */
    private fun short(near: Int, all: Int) = all >= 30 && near < 0.1 * all

    /** Is it a room with four walls that can be trusted? The limits were found with one real room, spoiled copies of it and made-up rooms (work/sphere/port/3d-room/cases.py). */
    private fun judge(t: Try): SpaceBox {
      val signs = LinkedHashMap<String, Double>()
      signs["turn"] = t.p[0]
      signs["worth"] = t.worth
      for (c in 0..3) signs["post${c / 2}${2 + c % 2}"] = t.post[c]
      val seen = BooleanArray(4)
      for (i in 0..3) {
        val clear = clear(t.ends, i, t.hs)
        // the lines beside it say how much of that is seen by chance
        val beside = BESIDE.sumOf { d -> clear(t.ends.copyOf().also { e -> for (k in 0..3) e[4 * i + k] += d * t.out[2 * i + k % 2] }, i, t.hs) } / BESIDE.size
        seen[i] = clear >= CLEAR && clear >= MORE * beside
        signs["long$i"] = hypot(t.ends[4 * i + 2] - t.ends[4 * i], t.ends[4 * i + 3] - t.ends[4 * i + 1])
        signs["far$i"] = t.p[1 + i]
        signs["clear$i"] = clear
        signs["beside$i"] = beside
      }
      // the solved points: how far away they are, against the wall or the floor behind them
      val on = IntArray(4)
      val here = IntArray(4)
      val gone = IntArray(4)
      val to = IntArray(4)
      // the same of those above the eye alone, where hardly any furniture is in the way: all of them, and how many are on the wall
      val up = IntArray(4)
      val upon = IntArray(4)
      var near = 0
      var high = 0
      var front = 0
      for (k in sure.indices step 3) {
        var i = 0
        var r = -1e9
        for (j in 0..3) { val v = (sure[k] * t.out[2 * j] + sure[k + 1] * t.out[2 * j + 1]) / t.p[1 + j]; if (v > r) { r = v; i = j } }
        val f = sure[k + 2] / g
        if (max(r, f) > 0.85 && max(r, f) < 1.15) near++
        if (f > r) continue
        on[i]++
        if (r > 0.85 && r < 1.15) here[i]++
        if (r > FAR) gone[i]++
        if (r > REACH) to[i]++
        // hardly any furniture is higher than the eye: what stands there far from the wall is another wall
        if (sure[k + 2] > 0) { high++; up[i]++; if (r < SHORT) front++ else if (r > 0.85 && r < 1.15) upon[i]++ }
      }
      for (i in 0..3) {
        signs["here$i"] = here[i].toDouble() / max(1, on[i])
        signs["gone$i"] = gone[i].toDouble() / max(1, on[i])
        signs["up$i"] = upon[i].toDouble() / max(1, up[i])
        signs["many$i"] = up[i].toDouble()
        // what stands before a wall may hide its skirting. Then two of three have to know the wall: the points, and the upright edges at its two ends
        signs["told$i"] = (0..1).count { t.post[if (i < 2) 2 * i + it else 2 * it + i - 2] > EDGE } + if (up[i] >= 10 && 2 * upon[i] > up[i] || on[i] >= 10 && 2 * here[i] > on[i]) 1.0 else 0.0
      }
      signs["near"] = near * 3.0 / sure.size
      signs["front"] = front.toDouble() / max(1, high)
      fun no(why: String): Nothing = throw SpaceNo(why, signs.entries.joinToString(" ") { "${it.key}=${Math.round(it.value * 100) / 100.0}" })
      // two that meet hold the turn, and the floor under the walls
      if (!(seen[0] || seen[1]) || !(seen[2] || seen[3])) no("skirting")
      for (i in 0..3) {
        if (signs["long$i"]!! !in 1.2..12.0) no("size")
        if (gone[i] >= 10 && gone[i] > OPEN * on[i]) no("open")
        if (!seen[i] && signs["told$i"]!! < 2) no("wall")
        // what looks like a skirting for a part of the wall may be the edge of a bed: some point has to lie on it, or most of it is seen
        if (to[i] < max(5.0, 0.1 * on[i]) && signs["clear$i"]!! < 0.5 * signs["long$i"]!!) no("wall")
      }
      if (near * 3 < NEAR * sure.size || (0..3).count { here[it] > 0.2 * on[it] } < 2) no("points")
      if (front >= 10 && front > FRONT * high) no("corner")
      return SpaceBox(g, t.out, t.p.copyOfRange(1, 5), t.ends, t.hs, signs)
    }
  }

  // when it gives up
  /** a wall's skirting counts as seen: metres of it, and so many times more than beside it */
  private const val CLEAR = 0.5
  private const val MORE = 3.0
  /** an upright edge where two walls meet: of 0.8 at most */
  private const val EDGE = 0.2
  /** a point so many times farther than the wall lies behind it. The solve can be a fifth out in the size of things: 1.27 for a chart that hangs on the wall */
  private const val FAR = 1.45
  /** a wall is open when more than this share of the points that way lies far behind it */
  private const val OPEN = 0.2
  /** at least this share of all points lies on the walls and the floor (15 %), and on two of the walls a fifth of theirs */
  private const val NEAR = 0.3
  /** what one sees above the eye so much nearer than the wall is not on it */
  private const val SHORT = 0.7
  /** a point so far out, against the wall, may lie on it. In 22 solves of one room each wall had at least 39 % of its points beyond, and one that was not there 1 % at most */
  private const val REACH = 0.72
  /** a second choice counts only with more than this share of the points above the eye on each of its walls. One 13 % out had 0.91. In 1072 spoiled copies of 13 solves it let 2 wrong rooms through: the floor's height 30 % off, and one wall's points moved by a fifth */
  private const val PROVED = 0.95
  /** at most this share of the points above the eye stands well inside the room */
  private const val FRONT = 0.08

  private fun sq(x: Double) = x * x
  /** the four sides against the turn, degrees */
  private val SIDE = doubleArrayOf(180.0, 0.0, -90.0, 90.0)
  /** the same in quarters */
  private val ASK = intArrayOf(2, 0, 3, 1)
  /** the first of the two walls that a wall meets; the other is the next */
  private val NEXT = intArrayOf(2, 2, 0, 0)
  private const val STEP = 1.5
  private const val DIRS = 240
  private const val QUARTER = DIRS / 4
  private const val SKIRT = 0.09
  private const val EACH = 4
  /** of all combinations of a turn, so many are asked whether the points agree */
  private const val MANY = 60
  private val TURNS = doubleArrayOf(-1.5, -0.75, 0.0, 0.75, 1.5)
  private const val STARTS = 12
  private const val LAST = 3
  /** for the floor's colour: shares of red and blue in steps of [TINT] */
  private const val BINS = 60
  private const val TILES = 1
  private const val PLAIN = 2
  private val ROUGH = doubleArrayOf(1.0, 0.5)
  private val CLOSE = doubleArrayOf(0.25, 0.12, 0.06)
  private val POST = doubleArrayOf(0.6, 0.45, 0.3, 0.15, 0.0, -0.1, -0.2)
  /** metres */
  private val BESIDE = doubleArrayOf(-0.4, -0.3, -0.2, 0.2, 0.3, 0.4)
  private val MOVES = intArrayOf(-3, -2, -1, 1, 2, 3)

  /** An operation on a picture that goes all round, with [pad] columns of the other end on both sides. Gives a new Mat. */
  inline fun ring(a: Mat, pad: Int, job: (Mat, Mat) -> Unit): Mat = Bag().use { b ->
    val wide = b.mat()
    Core.copyMakeBorder(a, wide, 0, 0, pad, pad, Core.BORDER_WRAP)
    val out = b.mat()
    job(wide, out)
    b.add(out.colRange(pad, pad + a.cols())).clone()
  }

  private fun logLight(rgb: Mat): Mat {
    val w = rgb.cols()
    val row = ByteArray(3 * w)
    val line = FloatArray(w)
    val out = Mat(rgb.rows(), w, CvType.CV_32F)
    for (y in 0 until rgb.rows()) {
      rgb.get(y, 0, row)
      for (x in 0 until w) line[x] = ln(0.3f * (row[3 * x].toInt() and 255) + 0.6f * (row[3 * x + 1].toInt() and 255) + 0.1f * (row[3 * x + 2].toInt() and 255) + 10)
      out.put(y, 0, line)
    }
    return out
  }

  /** The value below which the share [q] of [a] lies, as numpy counts it. [a] is sorted afterwards. */
  private fun middle(a: FloatArray, q: Double): Float {
    if (a.isEmpty()) return Float.NaN
    a.sort()
    val at = q * (a.size - 1)
    val i = floor(at).toInt()
    return if (i + 1 >= a.size) a[i] else (a[i] + (a[i + 1] - a[i]) * (at - i)).toFloat()
  }

  // ---- what is bare

  fun calm(look: SpaceLook, box: SpaceBox, crew: Crew, check: () -> Unit): SpaceCalm {
    check()
    val sheet = look.sheet(K, H, TOP, crew)
    try { return calm(sheet, box, crew, check) } finally { sheet.release() }
  }

  /** log of the light, and the shares of red and blue times 3: a colour that hardly depends on how much light there is. CV_32FC3. */
  fun feats(rgb: Mat): Mat {
    val w = rgb.cols()
    val row = ByteArray(3 * w)
    val line = FloatArray(3 * w)
    val out = Mat(rgb.rows(), w, CvType.CV_32FC3)
    for (y in 0 until rgb.rows()) {
      rgb.get(y, 0, row)
      for (o in 0 until 3 * w step 3) {
        val r = (row[o].toInt() and 255).toFloat()
        val g = (row[o + 1].toInt() and 255).toFloat()
        val b = (row[o + 2].toInt() and 255).toFloat()
        val s = r + g + b + 30
        line[o] = ln(0.3f * r + 0.6f * g + 0.1f * b + 10)
        line[o + 1] = (r + 10) / s * 3
        line[o + 2] = (b + 10) / s * 3
      }
      out.put(y, 0, line)
    }
    return out
  }

  /** [sheet]: the sphere laid out, RGB, [W] x [H], from [TOP] degrees downwards. */
  fun calm(sheet: Mat, box: SpaceBox, crew: Crew, check: () -> Unit): SpaceCalm = Bag().use { b ->
    if (sheet.cols() != W || sheet.rows() != H || sheet.type() != CvType.CV_8UC3) error("sheet")
    val size = W * H
    val near = FloatArray(size)
    val which = ByteArray(size)
    box.shell(K, H, near, which)
    val z = FloatArray(size) { (sin((TOP - (it / W + 0.5) / K) * RAD) / near[it]).toFloat() }
    val cls = ByteArray(size) { if (which[it].toInt() == 4) 1 else if (z[it] < box.ground + box.skirt) 2 else 0 }
    val soft = b.add(ring(b.add(feats(sheet)), 8) { a, o -> Imgproc.GaussianBlur(a, o, Size(0.0, 0.0), 1.0) })
    val f = FloatArray(3 * size).also { soft.get(0, 0, it) }
    val even = even(soft)
    check()
    val diff = FloatArray(size)
    val light = BooleanArray(size)
    val shade = BooleanArray(size)
    crew.each(3) { c -> one(c, cls, f, even, diff, light, shade, check) }
    // the foot of a wall: what has the colour of the floor there is skirting (its height is only roughly known, and pillars stand out)
    val tiles = (0 until size).filter { cls[it].toInt() == 1 && diff[it] < 0.8f }.toIntArray()
    if (tiles.isNotEmpty()) {
      val m = FloatArray(3) { k -> middle(FloatArray(tiles.size) { f[3 * tiles[it] + k] }, 0.5) }
      for (i in 0 until size) if (cls[i].toInt() != 1 && z[i] < box.ground + box.skirt + 0.14) {
        val d = f[3 * i] - m[0]
        if (d > -1f && d < 0.25f) diff[i] = min(diff[i], sqrt(sq2(d / LIGHT * 0.35f) + sq2((f[3 * i + 1] - m[1]) / TINT) + sq2((f[3 * i + 2] - m[2]) / TINT)))
      }
    }
    SpaceCalm(diff, cls, light, shade, which, near)
  }

  private const val LIGHT = 0.22f
  private const val TINT = 0.05f
  private fun sq2(x: Float) = x * x

  /** Where the picture is even, no edge and no pattern close by. */
  private fun even(f: Mat): BooleanArray {
    val m = ring(f, 24) { a, o ->
      Bag().use { b ->
        val soft = b.mat()
        Imgproc.GaussianBlur(a, soft, Size(0.0, 0.0), 4.0)
        Core.absdiff(a, soft, soft)
        val most = b.mat()
        val c = b.mat()
        Core.extractChannel(soft, most, 0)
        for (k in 1..2) { Core.extractChannel(soft, c, k); Core.max(most, c, most) }
        Imgproc.blur(most, o, Size(5.0, 5.0))
      }
    }
    try { return FloatArray(W * H).also { m.get(0, 0, it) }.let { a -> BooleanArray(W * H) { a[it] < 0.05f } } } finally { m.release() }
  }

  /** Walls, floor or skirting ([c]): the tone that most places share, smooth over the whole room, and how far each place is from it. Writes only to places of its own. */
  private fun one(c: Int, cls: ByteArray, f: FloatArray, even: BooleanArray, diff: FloatArray, light: BooleanArray, shade: BooleanArray, check: () -> Unit) {
    val all = (0 until W * H).filter { cls[it].toInt() == c }.toIntArray()
    if (all.isEmpty()) return
    val calm = all.filter { even[it] }.toIntArray()
    val own = if (calm.size > 500) calm else all
    // walls are light, so among the well lit
    val lo = middle(FloatArray(own.size) { f[3 * own[it]] }, if (c == 0) 0.5 else 0.3)
    val lit = own.filter { f[3 * it] >= lo }.toIntArray()
    val tone = FloatArray(3) { k -> middle(FloatArray(lit.size) { f[3 * lit[it] + k] }, 0.5) }
    val mine = BooleanArray(W * H)
    for (i in own) mine[i] = true
    val w = FloatArray(W * H)
    for (i in own) w[i] = exp(-0.5f * (sq2((f[3 * i] - tone[0]) / (LIGHT * 2.6f)) + sq2((f[3 * i + 1] - tone[1]) / (TINT * 1.3f)) + sq2((f[3 * i + 2] - tone[2]) / (TINT * 1.3f))))
    val smooth = FloatArray(4 * W * H)
    for ((round, s) in intArrayOf(60, 40, 24, 14).withIndex()) {
      check()
      spread(f, w, s, smooth)
      for (i in all) {
        val much = smooth[4 * i + 3]
        val ok = much > 0.02f
        val d0 = f[3 * i] - (if (ok) smooth[4 * i] / much else tone[0])
        val d1 = (f[3 * i + 1] - (if (ok) smooth[4 * i + 1] / much else tone[1])) / TINT
        val d2 = (f[3 * i + 2] - (if (ok) smooth[4 * i + 2] / much else tone[2])) / TINT
        val l = d0 / LIGHT * (if (c != 1) 0.6f else if (d0 < 0) 0.42f else 0.8f)
        val tint = d1 * d1 + d2 * d2
        val e = sqrt(l * l + tint)
        w[i] = if (mine[i]) exp(-0.5f * sq2(e / 0.8f)) else 0f
        if (round == 3) {
          diff[i] = e
          light[i] = d0 > 0.18f && tint < 9f
          shade[i] = c == 1 && tint < 5.76f && d0 < -0.1f && d0 > -0.75f
        }
      }
    }
  }

  /** [f] times [w], and [w], blurred by [s] px round the turn. So wide a blur is made on a smaller picture. */
  private fun spread(f: FloatArray, w: FloatArray, s: Int, out: FloatArray) = Bag().use { b ->
    val less = if (s >= 24) 4 else 2
    val m = b.add(Mat(H, W, CvType.CV_32FC4))
    val row = FloatArray(4 * W)
    for (y in 0 until H) {
      for (x in 0 until W) {
        val i = y * W + x
        val much = w[i]
        row[4 * x] = f[3 * i] * much
        row[4 * x + 1] = f[3 * i + 1] * much
        row[4 * x + 2] = f[3 * i + 2] * much
        row[4 * x + 3] = much
      }
      m.put(y, 0, row)
    }
    val small = b.mat()
    Imgproc.resize(m, small, Size((W / less).toDouble(), (H / less).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
    val soft = b.add(ring(small, 4 * s / less) { a, o -> Imgproc.GaussianBlur(a, o, Size(0.0, 0.0), s.toDouble() / less) })
    // with two columns of the other end, so that growing goes round too
    val wide = b.mat()
    Core.copyMakeBorder(soft, wide, 0, 0, 2, 2, Core.BORDER_WRAP)
    val big = b.mat()
    Imgproc.resize(wide, big, Size((W + 4 * less).toDouble(), H.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR)
    b.add(big.colRange(2 * less, 2 * less + W)).let { c -> for (y in 0 until H) { c.get(y, 0, row); row.copyInto(out, 4 * W * y) } }
  }
}
