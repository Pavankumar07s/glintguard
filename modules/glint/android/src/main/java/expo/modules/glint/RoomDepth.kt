package expo.modules.glint

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How far everything is from the eye, along the ray, in millimetres (docs/ROOM3D.md, 4.1): row by row, unsigned 16 bit, 0 = not
 * known. The same frame as the band of [PanoSource]: column = rel / 360 of [w], rows from its topDeg down over its heightDeg.
 *
 * An estimate: the shape comes from a depth model and from the views' own parallax, the size from an ASSUMED eye height.
 */
class RoomDepth(
  val w: Int, val h: Int, val mm: ShortArray,
  /** metres from the eye: the floor is negative. Ceiling null = not seen */
  val floor: Float = -1.5f, val ceil: Float? = null,
  /** the eye above the floor, assumed */
  val eye: Float = 1.5f,
  /** what gave the size: "floor" = the floor was found, "arm" = only the usual length of an arm, much less sure */
  val by: String = "floor",
  /** the 5 degree slices, clockwise from the left edge of the map, in which a window, an open door or a mirror was found in the wall */
  val open: IntArray = IntArray(0),
) {
  /** Metres in a direction: the middle one of the 5 x 5 cells round it. Null = not known. */
  fun metres(rel: Double, elevation: Double, topDeg: Double, heightDeg: Double): Double? {
    val row = kotlin.math.floor((topDeg - elevation) / heightDeg * h).toInt()
    if (row !in 0 until h) return null
    val col = kotlin.math.floor((rel / 360 - kotlin.math.floor(rel / 360)) * w).toInt()
    val v = IntArray(25)
    var n = 0
    for (j in max(0, row - 2)..min(h - 1, row + 2)) for (i in col - 2..col + 2) {
      val x = mm[j * w + Math.floorMod(i, w)].toInt() and 0xFFFF
      if (x > 0) v[n++] = x
    }
    if (n < 5) return null
    v.sort(0, n)
    return v[n / 2] / 1000.0
  }
}

/**
 * From the depth model's pictures to one map of distances. No Android in here; tools/test_roomdepth.py does the same sums on a
 * made-up room and reads the constants from this text. Lengths are in arms (see [RoomPano]) until [metres] gives the size.
 */
internal object DepthMath {
  private const val RAD = PI / 180

  /**
   * One view as the depth model saw it: where the camera stood ([at]) and looked ([rows]), focal lengths in cells of [z], and
   * [z] itself, straight ahead of the camera, true up to a scale and a small shift.
   */
  class View(val rows: DoubleArray, val at: DoubleArray, val fx: Double, val fy: Double, val w: Int, val h: Int, val z: FloatArray) {
    val middle: Double = medianOf(z)
    val even: BooleanArray = evenIn(z, w, h)

    fun ray(x: Double, y: Double, out: DoubleArray) {
      val a = (x - (w - 1) / 2.0) / fx
      val b = -(y - (h - 1) / 2.0) / fy
      for (k in 0..2) out[k] = a * rows[k] + b * rows[3 + k] + rows[6 + k]
    }

    /** The cell in which a point is seen into [out], and how far ahead it is. False = not in this view. */
    fun see(px: Double, py: Double, pz: Double, out: DoubleArray): Boolean {
      val x = px - at[0]
      val y = py - at[1]
      val u = pz - at[2]
      val c = x * rows[6] + y * rows[7] + u * rows[8]
      if (c < 0.1) return false
      out[0] = fx * (x * rows[0] + y * rows[1] + u * rows[2]) / c + (w - 1) / 2.0
      out[1] = -fy * (x * rows[3] + y * rows[4] + u * rows[5]) / c + (h - 1) / 2.0
      out[2] = c
      return out[0] > 2 && out[1] > 2 && out[0] < w - 3 && out[1] < h - 3
    }
  }

  /** [overlap] = middle difference where views overlap, a share. NaN = too many views that look the same way don't fit: not to be used. */
  class Fit(val scale: DoubleArray, val shift: DoubleArray, val overlap: Double)

  private fun near(v: View, o: View) = v.rows[6] * o.rows[6] + v.rows[7] * o.rows[7] + v.rows[8] * o.rows[8] >= OVERLAP_COS

  /** False at jumps: there the model draws a slope that is not in the room. */
  fun evenIn(z: FloatArray, w: Int, h: Int): BooleanArray {
    val lo = FloatArray(z.size)
    val hi = FloatArray(z.size)
    for (y in 0 until h) for (x in 0 until w) {
      var a = Float.MAX_VALUE
      var b = 0f
      for (i in max(0, x - 2)..min(w - 1, x + 2)) { val v = z[y * w + i]; if (v < a) a = v; if (v > b) b = v }
      lo[y * w + x] = a
      hi[y * w + x] = b
    }
    return BooleanArray(z.size) { k ->
      val x = k % w
      val y = k / w
      var a = Float.MAX_VALUE
      var b = 0f
      for (j in max(0, y - 2)..min(h - 1, y + 2)) { if (lo[j * w + x] < a) a = lo[j * w + x]; if (hi[j * w + x] > b) b = hi[j * w + x] }
      b - a < EDGE * z[k]
    }
  }

  /** The corners of [p] that are worth something as a distance. */
  private fun sure(p: RoomSolve.Points, k: Int) = p.off[k] < 0.25 && p.near[k] > 0.03 && p.near[k] < 2

  /**
   * Do far things have large numbers? Middle correlation (by rank) between the model's numbers and the corners' own distances:
   * towards 1 = depth, towards -1 = the inverse, near 0 = nothing to tell it by. NaN = too few corners.
   */
  fun sign(views: List<View>, pts: RoomSolve.Points): Double {
    val all = ArrayList<Double>()
    val s = DoubleArray(3)
    for (v in views) {
      val a = ArrayList<Double>()
      val b = ArrayList<Double>()
      for (k in 0 until pts.n) if (sure(pts, k) && v.see(pts.x[k * 3], pts.x[k * 3 + 1], pts.x[k * 3 + 2], s)) {
        val o = s[1].roundToInt() * v.w + s[0].roundToInt()
        if (v.even[o]) { a.add(v.z[o].toDouble()); b.add(s[2]) }
      }
      if (a.size > SIGN_LEAST) all.add(correlation(ranks(a), ranks(b)))
    }
    return PanoMath.median(all.toDoubleArray())
  }

  private fun ranks(v: List<Double>): DoubleArray {
    val out = DoubleArray(v.size)
    v.indices.sortedBy { v[it] }.forEachIndexed { r, k -> out[k] = r.toDouble() }
    return out
  }

  private fun correlation(a: DoubleArray, b: DoubleArray): Double {
    val ma = a.average()
    val mb = b.average()
    var ab = 0.0
    var aa = 0.0
    var bb = 0.0
    for (k in a.indices) { ab += (a[k] - ma) * (b[k] - mb); aa += (a[k] - ma) * (a[k] - ma); bb += (b[k] - mb) * (b[k] - mb) }
    return ab / max(sqrt(aa * bb), 1e-12)
  }

  /**
   * One scale and shift for every view, so that they agree where they overlap and with the corners' own distances. All at once,
   * so the last view fits the first as well as any two neighbours. What disagrees (hidden things, edges) loses its say.
   */
  fun fit(views: List<View>, pts: RoomSolve.Points): Fit {
    val n = views.size
    val seen = DoubleArray(3)
    // the corners in each view: the model's number, the distance ahead, how far it may be off
    val fixed = views.map { v ->
      val out = ArrayList<DoubleArray>()
      for (k in 0 until pts.n) if (sure(pts, k) && v.see(pts.x[k * 3], pts.x[k * 3 + 1], pts.x[k * 3 + 2], seen)) {
        val o = seen[1].roundToInt() * v.w + seen[0].roundToInt()
        if (v.even[o]) out.add(doubleArrayOf(v.z[o] / v.middle, seen[2], hypot(CORNER_RAD / max(pts.par[k] * pts.near[k], 1e-6), CORNER_SD)))
      }
      out
    }
    val every = fixed.flatten().map { it[1] / it[0] }.toDoubleArray()
    val usual = if (every.size > CORNERS_LEAST) PanoMath.median(every) else 1 / RoomSolve.NEAR_USUAL
    val s = DoubleArray(n) { k -> if (fixed[k].size > CORNERS_LEAST) PanoMath.median(fixed[k].map { it[1] / it[0] }.toDoubleArray()) else usual }
    val u = DoubleArray(n)
    var overlap = Double.NaN
    val ray = DoubleArray(3)
    // A first guess: what two views see in one direction is about equally far, for they stood close together. ln s[k] + t = ln s[l]
    val ga = Array(n) { k -> DoubleArray(n).also { it[k] = 1 / (FIRST_SD * FIRST_SD) } }
    val gb = DoubleArray(n) { ln(usual) / (FIRST_SD * FIRST_SD) }
    for (k in 0 until n) if (fixed[k].size > CORNERS_LEAST) {
      ga[k][k] += 1 / (FIRST_CORNER_SD * FIRST_CORNER_SD)
      gb[k] += ln(s[k]) / (FIRST_CORNER_SD * FIRST_CORNER_SD)
    }
    val wanted = Array(n) { IntArray(n) } // so many cells two views could have in common; 0 = too few to judge by
    for (k in 0 until n) for (l in 0 until n) {
      val v = views[k]
      val o = views[l]
      if (l == k || !near(v, o)) continue
      val t = ArrayList<Double>()
      for (y in FIT_STEP / 2 until v.h step FIT_STEP) for (x in FIT_STEP / 2 until v.w step FIT_STEP) {
        if (!v.even[y * v.w + x]) continue
        v.ray(x.toDouble(), y.toDouble(), ray)
        if (!o.see(o.at[0] + ray[0], o.at[1] + ray[1], o.at[2] + ray[2], seen)) continue
        val m = seen[1].roundToInt() * o.w + seen[0].roundToInt()
        if (o.even[m]) t.add(ln(max(v.z[y * v.w + x] / v.middle * seen[2], 1e-9) / max(o.z[m] / o.middle, 1e-9)))
      }
      if (t.size < OVERLAP_LEAST) continue
      if (t.size >= 3 * OVERLAP_LEAST) wanted[k][l] = t.size
      val e = PanoMath.median(t.toDoubleArray())
      val w = 1 / (FIRST_PAIR_SD * FIRST_PAIR_SD)
      ga[k][k] += w
      ga[l][l] += w
      ga[k][l] -= w
      ga[l][k] -= w
      gb[k] -= w * e
      gb[l] += w * e
    }
    val pairs = wanted.sumOf { row -> row.count { it > 0 } }
    val guess = PanoMath.solve(ga, gb)
    for (k in 0 until n) s[k] = exp(guess[k])
    val first = s.copyOf()
    val held = fixed.count { it.size > CORNERS_LEAST } < FIRST_LEAST
    val at = IntArray(4)
    val j = DoubleArray(4)
    repeat(FIT_ROUNDS) { round ->
      val c = max(FIT_LAST, FIT_FIRST * FIT_LESS.pow(round))
      val a = Array(2 * n) { DoubleArray(2 * n) }
      val b = DoubleArray(2 * n)
      fun add(size: Int, e: Double, w: Double) {
        for (p in 0 until size) {
          b[at[p]] -= w * j[p] * e
          for (q in 0 until size) a[at[p]][at[q]] += w * j[p] * j[q]
        }
      }
      val off = ArrayList<Double>()
      var lost = 0
      if (held) {
        val e = (0 until n).sumOf { s[it] / first[it] } / n - 1
        for (k in 0 until n) {
          b[2 * k] -= HELD * e / (n * first[k])
          for (l in 0 until n) a[2 * k][2 * l] += HELD / (n * first[k] * n * first[l])
        }
      }
      for (k in 0 until n) {
        val v = views[k]
        at[0] = 2 * k + 1
        j[0] = 1.0
        add(1, u[k], SHIFT_SAY / (SHIFT_SD * s[k]).pow(2))
        at[0] = 2 * k
        add(1, s[k] - first[k], 1 / (STAY * first[k]).pow(2))
        val share = min(1.0, CORNERS_SAY / max(fixed[k].size, 1))
        at[1] = 2 * k + 1
        for (f in fixed[k]) {
          val e = (s[k] * f[0] + u[k] - f[1]) / f[1]
          j[0] = f[0] / f[1]
          j[1] = 1 / f[1]
          add(2, e, share / (1 + (e / c).pow(2)) / (f[2] * f[2]))
        }
        for (l in 0 until n) {
          val o = views[l]
          if (l == k || !near(v, o)) continue
          val found = ArrayList<DoubleArray>()
          for (y in FIT_STEP / 2 until v.h step FIT_STEP) for (x in FIT_STEP / 2 until v.w step FIT_STEP) {
            val i = y * v.w + x
            if (!v.even[i]) continue
            val zk = v.z[i] / v.middle
            val d = s[k] * zk + u[k]
            v.ray(x.toDouble(), y.toDouble(), ray)
            if (!o.see(v.at[0] + ray[0] * d, v.at[1] + ray[1] * d, v.at[2] + ray[2] * d, seen)) continue
            val m = seen[1].roundToInt() * o.w + seen[0].roundToInt()
            if (o.even[m]) found.add(doubleArrayOf(zk, ray[0] * o.rows[6] + ray[1] * o.rows[7] + ray[2] * o.rows[8], o.z[m] / o.middle, seen[2]))
          }
          val few = found.size < PAIR_LEAST * wanted[k][l]
          if (found.size < OVERLAP_LEAST) {
            if (few) lost++
            continue
          }
          val from = off.size
          val say = min(1.0, OVERLAP_SAY / found.size) / (OVERLAP_SD * OVERLAP_SD)
          at[0] = 2 * k
          at[1] = 2 * k + 1
          at[2] = 2 * l
          at[3] = 2 * l + 1
          for (f in found) {
            val z = f[3]
            val e = (z - s[l] * f[2] - u[l]) / z
            off.add(abs(e))
            j[0] = f[1] * f[0] / z
            j[1] = f[1] / z
            j[2] = -f[2] / z
            j[3] = -1 / z
            add(4, e, say / (1 + (e / c).pow(2)))
          }
          if (wanted[k][l] > 0 && (few || PanoMath.median(off.subList(from, off.size).toDoubleArray()) > PAIR_WORST)) lost++
        }
      }
      val x = PanoMath.solve(a, b)
      for (k in 0 until n) { s[k] = max(s[k] + x[2 * k], 0.1 * usual); u[k] += x[2 * k + 1] }
      overlap = if (lost > LOST_MOST * pairs) Double.NaN else PanoMath.median(off.toDoubleArray())
    }
    return Fit(DoubleArray(n) { s[it] / views[it].middle }, u, overlap)
  }

  /** The distances from the eye, along the ray, on [w] x [h] cells from [top] down over [high] degrees; 0 = no view has it. */
  fun merge(views: List<View>, fit: Fit, top: Double, high: Double, w: Int, h: Int): FloatArray {
    // The view that has a cell nearest to its middle decides; those that agree with it take part.
    val far = Array(views.size) { FloatArray(0) }
    val say = Array(views.size) { FloatArray(0) }
    val ray = DoubleArray(3)
    for ((k, v) in views.withIndex()) {
      val cell = IntArray(v.z.size) { -1 }
      val r = FloatArray(v.z.size)
      val near = FloatArray(w * h) { Float.MAX_VALUE }
      for (y in 0 until v.h) for (x in 0 until v.w) {
        val i = y * v.w + x
        val d = v.z[i] * fit.scale[k] + fit.shift[k]
        if (!v.even[i] || d < 0.05) continue
        v.ray(x.toDouble(), y.toDouble(), ray)
        val px = v.at[0] + ray[0] * d
        val py = v.at[1] + ray[1] * d
        val pz = v.at[2] + ray[2] * d
        val turn = atan2(px, py) / (2 * PI)
        val row = floor((top - atan2(pz, hypot(px, py)) / RAD) / high * h).toInt()
        if (row !in 0 until h) continue
        val c = row * w + ((turn - floor(turn)) * w).toInt().coerceIn(0, w - 1)
        cell[i] = c
        r[i] = sqrt(px * px + py * py + pz * pz).toFloat()
        if (r[i] < near[c]) near[c] = r[i]
      }
      val sum = FloatArray(w * h)
      val num = IntArray(w * h)
      val weight = FloatArray(w * h)
      for (y in 0 until v.h) for (x in 0 until v.w) {
        val i = y * v.w + x
        val c = cell[i]
        if (c < 0 || r[i] >= near[c] * SAME_SURFACE) continue // behind something, in the same cell
        sum[c] += r[i]
        num[c]++
        val a = max(0.0, 1 - abs((x - (v.w - 1) / 2.0) / (v.w / 2.0)))
        val b = 1 - 0.6 * abs((y - (v.h - 1) / 2.0) / (v.h / 2.0))
        weight[c] += ((a * b).pow(2) + 1e-3).toFloat()
      }
      for (c in sum.indices) if (num[c] > 0) { sum[c] /= num[c].toFloat(); weight[c] /= num[c].toFloat() }
      far[k] = sum
      say[k] = weight
    }
    return fill(FloatArray(w * h) { c ->
      var best = -1
      for (k in far.indices) if (say[k][c] > 0 && (best < 0 || say[k][c] > say[best][c])) best = k
      if (best < 0) 0f else {
        val ref = far[best][c]
        var a = 0f
        var b = 0f
        for (k in far.indices) if (say[k][c] > 0 && abs(far[k][c] - ref) < AGREE * ref) { a += far[k][c] * say[k][c]; b += say[k][c] }
        a / b
      }
    }, w, h)
  }

  /** Small holes, from what is round them: the farther part, for what is missing beside an edge belongs to the back. */
  private fun fill(from: FloatArray, w: Int, h: Int): FloatArray {
    var o = from
    val round = FloatArray(8)
    repeat(FILL_CELLS) {
      val next = o.copyOf()
      for (y in 0 until h) for (x in 0 until w) {
        if (o[y * w + x] > 0) continue
        var n = 0
        var most = 0f
        for (a in -1..1) for (b in -1..1) {
          if (a == 0 && b == 0 || y + a !in 0 until h) continue
          val v = o[(y + a) * w + Math.floorMod(x + b, w)]
          if (v > 0) { round[n++] = v; most = max(most, v) }
        }
        if (n < 2) continue
        var sum = 0f
        var m = 0
        for (k in 0 until n) if (round[k] > 0.8f * most) { sum += round[k]; m++ }
        next[y * w + x] = sum / m
      }
      o = next
    }
    return o
  }

  /** [unit] = metres of one arm; [ceil] in arms above the eye, null = not seen; [by] as in [RoomDepth.by]. */
  class Size(val unit: Double, val ceil: Double?, val by: String)

  /**
   * How big the room is. Level parts below the eye can be the floor, but also a bed or a table: each is tried as the floor, [eye]
   * metres down. The best is the one with a believable arm and ceiling, a good part of what is level, and little below it. "None
   * of them" can win as well: then only the usual length of an arm is left. [arm] = mean distance of the camera from the eye.
   */
  fun metres(far: FloatArray, w: Int, h: Int, top: Double, high: Double, arm: Double, eye: Double): Size {
    val usual = ARM_M / arm
    val rises = DoubleArray(h) { top - (it + 0.5) * high / h }
    val x = FloatArray(w * h)
    val y = FloatArray(w * h)
    val z = FloatArray(w * h)
    for (k in far.indices) {
      val a = (k % w + 0.5) * 2 * PI / w
      val e = rises[k / w] * RAD
      x[k] = (far[k] * cos(e) * sin(a)).toFloat()
      y[k] = (far[k] * cos(e) * cos(a)).toFloat()
      z[k] = (far[k] * sin(e)).toFloat()
    }
    val known = far.filter { it > 0 }.toFloatArray()
    if (known.size < LEVEL_LEAST) return Size(usual, null, "arm")
    val middle = medianOf(known)
    // how much of each cell is level, in square arms
    val level = FloatArray(w * h)
    for (r in LEAN until h - LEAN) for (c in 0 until w) {
      val k = r * w + c
      val l = r * w + Math.floorMod(c - LEAN, w)
      val m = r * w + (c + LEAN) % w
      val a = k - LEAN * w
      val b = k + LEAN * w
      if (far[k] <= 0 || far[l] <= 0 || far[m] <= 0 || far[a] <= 0 || far[b] <= 0) continue
      if (max(max(far[l], far[m]), max(far[a], far[b])) > ONE_SURFACE * min(min(far[l], far[m]), min(far[a], far[b]))) continue
      val ux = x[m] - x[l]
      val uy = y[m] - y[l]
      val uz = z[m] - z[l]
      val vx = x[b] - x[a]
      val vy = y[b] - y[a]
      val vz = z[b] - z[a]
      val nx = uy * vz - uz * vy
      val ny = uz * vx - ux * vz
      val nz = ux * vy - uy * vx
      if (abs(nz) <= LEVEL * sqrt(nx * nx + ny * ny + nz * nz)) continue
      val e = rises[r] * RAD
      level[k] = (far[k] * far[k] * cos(e) / max(abs(sin(e)), 0.15)).toFloat()
    }

    /** Heights of the level parts on one side of the eye, and which share of all level parts there each has. */
    fun heights(side: Int): List<DoubleArray> {
      val lo = ln(0.15 * middle)
      val hi = ln(4.0 * middle)
      val raw = DoubleArray(HEIGHTS)
      var n = 0
      for (k in level.indices) {
        val up = side * z[k].toDouble()
        if (level[k] <= 0 || side * rises[k / w] <= 6 || up <= 0.15 * middle) continue
        n++
        val i = ((ln(up) - lo) / (hi - lo) * HEIGHTS).toInt()
        if (i in 0 until HEIGHTS) raw[i] += level[k].toDouble()
      }
      if (n < LEVEL_LEAST) return emptyList()
      val soft = DoubleArray(HEIGHTS) { i -> (-2..2).sumOf { d -> (3 - abs(d)) * raw.getOrElse(i + d) { 0.0 } } / 9 }
      val all = soft.sum() + 1e-9
      val out = ArrayList<DoubleArray>()
      for (i in 1 until HEIGHTS - 1) {
        val share = (max(0, i - 2)..min(HEIGHTS - 1, i + 2)).sumOf { soft[it] } / all
        if (soft[i] < soft[i - 1] || soft[i] <= soft[i + 1] || share <= SHARE_LEAST) continue
        val at = exp(lo + (i + 0.5) / HEIGHTS * (hi - lo))
        val close = level.indices.filter { level[it] > 0 && abs(side * z[it] / at - 1) < 0.08 }
        if (close.isNotEmpty()) out.add(doubleArrayOf(medianOf(FloatArray(close.size) { side * z[close[it]] }), share))
      }
      return out
    }

    val ceil = heights(1).filter { it[1] > CEIL_SHARE }.maxOfOrNull { it[0] }
    fun odd(unit: Double): Double {
      val head = if (ceil == null) 0.0 else min((ln(ceil * unit / CEIL_M) / CEIL_SD).pow(2), 6.0)
      return (ln(unit * arm / ARM_M) / ARM_SD).pow(2) + head
    }
    var best = NO_FLOOR + odd(usual)
    var out = Size(usual, null, "arm") // without a size there is no height of the ceiling either
    for (f in heights(-1)) {
      val down = f[0]
      val lower = far.indices.count { far[it] > 0 && z[it] < -1.15 * down }
      val some = far.indices.count { far[it] > 0 && z[it] < -0.3 * down }
      val cost = odd(eye / down) - 0.7 * ln(f[1] / 0.3) + 20.0 * lower / max(some, 1)
      if (cost < best) { best = cost; out = Size(eye / down, ceil, "floor") }
    }
    return out
  }

  /** One of the 72 slices of docs/ROOM3D.md 4.2; metres, NaN = not known. */
  class Slice(val wall: Double, val hidden: Double, val behind: Double, /** its wall has an opening here */ val open: Boolean = false)

  /**
   * How far the room goes in each direction, and how much of the way there is behind something. Going up in a column of the map,
   * the way along the floor grows evenly; where it jumps, the part between is hidden by what is just below.
   * One sees the top of a bed or a table, but not of what is as high as the eye: there part of the jump is the thing itself.
   */
  fun slices(far: FloatArray, w: Int, h: Int, top: Double, high: Double, unit: Double, eye: Double, ceil: Double?): List<Slice> {
    var walls = DoubleArray(w) { Double.NaN }
    val open = BooleanArray(w)
    val gaps = DoubleArray(w)
    val edges = DoubleArray(w) { Double.NaN }
    val out = DoubleArray(h)
    val up = DoubleArray(h)
    for (c in 0 until w) {
      val upright = ArrayList<Double>()
      for (r in 0 until h) {
        val e = (top - (r + 0.5) * high / h) * RAD
        out[r] = far[r * w + c] * unit * cos(e)
        up[r] = far[r * w + c] * unit * sin(e)
        if (out[r] > 0 && up[r] > -eye + 0.15) upright.add(out[r])
      }
      if (upright.size >= h / 12) walls[c] = PanoMath.share(upright.toDoubleArray(), WALL_SHARE)
    }
    walls = closed(walls, far, h, top, high, unit, ceil, open)
    for (c in 0 until w) {
      val wall = walls[c]
      if (wall.isNaN()) continue
      for (r in 0 until h) {
        val e = (top - (r + 0.5) * high / h) * RAD
        out[r] = far[r * w + c] * unit * cos(e)
        up[r] = far[r * w + c] * unit * sin(e)
      }
      var most = 0.0
      var r = h - 1
      while (r >= GAP_ROWS) {
        val q = r - GAP_ROWS
        val more = min(out[q], wall) - out[r]
        if (out[r] > 0 && out[q] > 0 && more > GAP_M && more > GAP_PART * out[r]) {
          gaps[c] += if (up[r] > LOW_M) max(0.0, more - THING_M) else more
          if (more > most) { most = more; edges[c] = out[r] }
          r = q
        } else r--
      }
      gaps[c] = (gaps[c] / max(wall, 0.3)).coerceIn(0.0, 1.0)
    }
    return List(SLICES) { s ->
      val some = (s * w / SLICES until (s + 1) * w / SLICES).filter { !walls[it].isNaN() }
      if (some.size < 4) Slice(Double.NaN, 0.0, Double.NaN) else {
        val hidden = PanoMath.median(DoubleArray(some.size) { gaps[some[it]] })
        val edge = some.filter { !edges[it].isNaN() }
        Slice(
          PanoMath.median(DoubleArray(some.size) { walls[some[it]] }), hidden,
          if (hidden <= 0 || edge.isEmpty()) Double.NaN else PanoMath.median(DoubleArray(edge.size) { edges[edge[it]] }),
          some.count { open[it] } * 2 > some.size,
        )
      }
    }
  }

  /**
   * The walls with their openings closed: behind a window or an open door, or in a mirror, it goes on, but the room does not. An
   * opening is much further than both its sides, and ABOVE it the wall itself shows. What shows only below it can be a desk, a
   * counter or a bed between two tall things, with a part of the room behind; and the ceiling is no wall. Where nothing of the wall
   * shows, as in an alcove or a room with a corner, it stays. [ceil] = metres above the eye, null = not known: then only what is
   * upright counts. [open] = in which columns there is one.
   */
  private fun closed(
    walls: DoubleArray, far: FloatArray, h: Int, top: Double, high: Double, unit: Double, ceil: Double?, open: BooleanArray,
  ): DoubleArray {
    val w = walls.size
    val t = 2 * PI / w
    val out = walls.copyOf()
    val plane = DoubleArray(OPEN_WIDE)
    // in each column, how far away what may be the wall is, in the rows above the one where it goes furthest
    val above = Array(w) { c ->
      val flat = DoubleArray(h) { far[it * w + c] * unit * cos((top - (it + 0.5) * high / h) * RAD) }
      val end = flat.indices.maxByOrNull { flat[it] } ?: 0
      (0 until end).filter { r ->
        if (flat[r] <= 0) false
        else if (ceil != null) far[r * w + c] * unit * sin((top - (r + 0.5) * high / h) * RAD) < ceil - OPEN_UNDER
        else r + 2 < h && abs(flat[r + 2] / flat[r] - 1) < OPEN_UPRIGHT
      }.map { flat[it] }.toDoubleArray()
    }
    for (a in 0 until w) { // the last column of the wall before an opening
      if (!(walls[(a + OPEN_STEP) % w] > OPEN_JUMP * walls[a])) continue // also when one is not known
      for (wide in OPEN_STEP + 1 until OPEN_WIDE) {
        val b = (a + wide) % w // the first one after it
        if (!(walls[(b - OPEN_STEP + w) % w] > OPEN_JUMP * walls[b])) continue
        var shows = 0
        for (k in 1 until wide) {
          val c = (a + k) % w
          plane[k] = sin(wide * t) / (sin((wide - k) * t) / walls[a] + sin(k * t) / walls[b]) // the straight wall between the two
          if (above[c].count { abs(it / plane[k] - 1) < OPEN_NEAR } >= OPEN_ROWS) shows++
        }
        if (shows < OPEN_SHARE * (wide - 1)) continue
        for (k in 1 until wide) {
          val c = (a + k) % w
          if (walls[c].isNaN() || plane[k] * OPEN_JUMP < walls[c]) open[c] = true
          if (out[c].isNaN() || plane[k] < out[c]) out[c] = plane[k]
        }
        break
      }
    }
    return out
  }

  /** To unsigned millimetres. */
  fun millimetres(far: FloatArray, unit: Double) = ShortArray(far.size) { k ->
    if (far[k] <= 0) 0 else (far[k] * unit * 1000).roundToInt().coerceIn(1, 65535).toShort()
  }

  /** The upper one of two middles. */
  fun medianOf(v: FloatArray): Double {
    if (v.isEmpty()) return Double.NaN
    val s = v.sortedArray()
    return s[s.size / 2].toDouble()
  }

  const val SLICES = 72
  /** Columns of the map all the way round, 0.35 degrees each. */
  const val MAP_W = 1024
  /** A jump of this share within 5 cells is an edge. */
  private const val EDGE = 0.12
  private const val SIGN_LEAST = 20

  // fitting: a corner's direction is good to CORNER_RAD (0.09 degrees), its distance never better than CORNER_SD
  private const val CORNER_RAD = 0.0016
  private const val CORNER_SD = 0.08
  private const val CORNERS_LEAST = 15
  /** So many corners or cells speak for a view; more don't make it surer, their errors are alike. */
  private const val CORNERS_SAY = 60.0
  private const val OVERLAP_SAY = 150.0
  private const val OVERLAP_SD = 0.05
  private const val OVERLAP_LEAST = 12
  /** Views up to 50 degrees apart are compared: the widest step between two is 45. */
  private const val OVERLAP_COS = 0.64
  /** The model gives depth up to a scale; a shift is a fault of it, usually below this share of the middle distance. */
  private const val SHIFT_SD = 0.15
  private const val SHIFT_SAY = 30.0
  /** Cells between two that are looked at. */
  private const val FIT_STEP = 16
  private const val FIT_ROUNDS = 8
  private const val FIT_FIRST = 0.3
  private const val FIT_LESS = 0.7
  private const val FIT_LAST = 0.06
  /** How well the first guess of the sizes is known (as ln): from what two views see in one direction, from corners, from nothing. */
  private const val FIRST_PAIR_SD = 0.1
  private const val FIRST_CORNER_SD = 0.15
  private const val FIRST_SD = 1.0
  /** With corners in fewer views than this the overlaps would shrink all views together, to nothing: the common size is held then. */
  private const val FIRST_LEAST = 3
  private const val HELD = 1e6
  /**
   * How far a view's size may go from the first guess, a share. On the A52s' own depth of a room, 12 and 14 views, the sizes ran
   * away without it (4 became 0.4) and the map was refused; at 0.05 some sets still did, at 0.03 and 0.02 none.
   */
  private const val STAY = 0.03
  /**
   * Two views that look the same way must find this share of what they could have in common, and agree this well. Things hide each
   * other, so in a furnished room some pairs fail (a tenth, on made-up rooms); more than [LOST_MOST] of them = not to be trusted.
   */
  private const val PAIR_LEAST = 0.1
  private const val PAIR_WORST = 0.3
  private const val LOST_MOST = 0.34

  // merging
  private const val SAME_SURFACE = 1.06f
  private const val AGREE = 0.15f
  /** 24 cells = 8.4 degrees from each side */
  private const val FILL_CELLS = 24

  // the size of the room: what a person's arm and a ceiling above the eye usually measure, and how much they vary (as ln)
  private const val ARM_M = 0.45
  private const val ARM_SD = 0.35
  private const val CEIL_M = 1.25
  private const val CEIL_SD = 0.3
  private const val CEIL_SHARE = 0.25
  private const val NO_FLOOR = 3.0
  /** cos of 32 degrees: how far from level a level part may be */
  private const val LEVEL = 0.85
  /** Neighbours further apart than this are not one surface: beside the edge of a window the wall and the street look level. */
  private const val ONE_SURFACE = 1.35
  private const val LEVEL_LEAST = 300
  private const val SHARE_LEAST = 0.06
  private const val HEIGHTS = 80
  private const val LEAN = 3

  // the layout: the wall is what 90% of the upright things in a direction are nearer than; a gap is a jump of at least so much
  private const val WALL_SHARE = 0.9
  private const val GAP_ROWS = 3
  private const val GAP_M = 0.35
  private const val GAP_PART = 0.2
  /** What reaches higher than this from the eye shows no top. A wardrobe is about 0.6 m deep: so much of the way is not hidden floor. */
  private const val LOW_M = -0.15
  private const val THING_M = 0.6
  // An opening in a wall (window, door, mirror): so much further than beside it, over at most a quarter of a turn, and in half of its
  // columns the wall itself shows above or below, this close to where it must be. STEP = columns over which an edge is soft.
  private const val OPEN_JUMP = 1.3
  private const val OPEN_STEP = 6
  private const val OPEN_WIDE = 256
  private const val OPEN_ROWS = 3
  private const val OPEN_NEAR = 0.12
  /** Metres under the ceiling that still count as ceiling. Without one: the way to a wall stays the same over two rows, to a ceiling
   * 1 m above the eye it changes by 2.5% or more up to 35 degrees. */
  private const val OPEN_UNDER = 0.15
  private const val OPEN_UPRIGHT = 0.012
  private const val OPEN_SHARE = 0.5
}
