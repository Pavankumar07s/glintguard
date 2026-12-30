package expo.modules.glint

import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A second look at one glint of a room sweep, in the full-size colour picture: how much is it like a lens? The Kotlin twin of
 * look_at() in tools/room.py (keep the two in step).
 *
 * [like] = [pin] * (1 + [colour] or [disc]). pin: a small, round, bright point with dark all around it. colour: it has a colour
 * that its surroundings don't have; coatings give many lenses one, not all, so colour can only lift a point, never remove it.
 * disc: it lies in a dark round disc with something lighter all around, the black barrel of a lens in its housing. A lens in a
 * black thing shows none, so this too can only lift.
 */
internal class LensLook(
  val like: Double, val pin: Double, val colour: Double, val area: Int, val aspect: Double, val dark: Double,
  /** px of the upright view */
  val x: Double, val y: Double,
  val disc: Double = 0.0,
) {
  companion object {
    /** full px around it that are looked at */
    const val R = 40
    /** the detector works at half size and takes neighbours for one: the point may be this far off */
    const val REACH = 14.0
    /** and further in a long blob: a lens and the shine beside it are often one blob */
    const val MAX_REACH = 24.0
    /** full px at half height that a point may have: our labelled lenses have 8 to 40, the webcam in a room 40 */
    private const val SMALL = 80.0
    private const val SMALL_END = 320.0
    /** length / width; motion makes a point a little longer */
    private const val ROUND = 1.8
    /** full px: a lens and its black barrel have at most this radius: 16 mm across at 0.45 m and more */
    private const val DISC_R = 16
    /** directions in which the edge of the disc is looked for */
    private const val DISC_WAYS = 16
    /** in so many of them it may be missing: something in front of it, a housing as dark as the lens */
    private const val DISC_MISS = 4
    /** the disc is this much darker than what is around it: nothing yet; half as bright: surely a disc */
    private const val DISC_LOW = 0.2
    private const val DISC_FULL = 0.5
    /** levels: a smaller step can be noise */
    private const val DISC_STEP = 10.0
    /** An edge that is there in ALL directions at one radius is a sign by itself, so a smaller step is enough: nothing yet; */
    private const val WHOLE_LOW = 0.05
    /** surely a disc. Close to the torch the glass of a lens is lit and only about 40 % darker than its housing, not 50 %. */
    private const val WHOLE_FULL = 0.15
    /** full px: the point in a disc is at most this far from where the detector saw it (it works at half size) */
    private const val DISC_PEAK = 6
    /** full px that such a point has when it is too weak to measure */
    private const val WEAK_AREA = 4
    private const val N = 2 * R + 1
    private const val MAX_CORE = 600

    private fun kernel(sigma: Double): FloatArray {
      val k = DoubleArray(7) { exp(-(it - 3.0) * (it - 3.0) / (2 * sigma * sigma)) }
      val sum = k.sum()
      return FloatArray(7) { (k[it] / sum).toFloat() }
    }
    private val FINE = kernel(1.0)
    private val WIDE = kernel(1.2)

    /** Blurs an N x N patch; the edge pixels go on outside of it. */
    private fun blur(m: FloatArray, k: FloatArray): FloatArray {
      val t = FloatArray(N * N); val out = FloatArray(N * N)
      for (y in 0 until N) for (x in 0 until N) {
        var s = 0f
        for (i in -3..3) s += k[i + 3] * m[y * N + (x + i).coerceIn(0, N - 1)]
        t[y * N + x] = s
      }
      for (y in 0 until N) for (x in 0 until N) {
        var s = 0f
        for (i in -3..3) s += k[i + 3] * t[(y + i).coerceIn(0, N - 1) * N + x]
        out[y * N + x] = s
      }
      return out
    }

    /** [nv21] = the torch-on picture, w x h, with colour. Null = too near the edge to tell. */
    fun at(nv21: ByteArray, w: Int, h: Int, x0: Double, y0: Double, reach: Double = REACH): LensLook? {
      val xi = Math.rint(x0).toInt(); val yi = Math.rint(y0).toInt()
      if (xi < R || yi < R || xi >= w - R || yi >= h - R) return null
      val light = FloatArray(N * N); val cr0 = FloatArray(N * N); val cb0 = FloatArray(N * N)
      val coloured = nv21.size >= w * h + w * (h / 2)
      for (j in 0 until N) for (i in 0 until N) {
        val px = xi - R + i; val py = yi - R + j
        val l = (nv21[py * w + px].toInt() and 0xFF).toFloat()
        var v = 0f; var u = 0f
        if (coloured) {
          val c = w * h + (py / 2) * w + (px / 2) * 2
          v = (nv21[c].toInt() and 0xFF) - 128f; u = (nv21[c + 1].toInt() and 0xFF) - 128f
        }
        val o = j * N + i
        cr0[o] = v; cb0[o] = u
        light[o] = max(l + 1.402f * v, max(l - 0.344f * u - 0.714f * v, l + 1.772f * u)).coerceIn(0f, 255f)
      }
      val top = blur(light, FINE); val cr = blur(cr0, WIDE); val cb = blur(cb0, WIDE)
      var best: LensLook? = null
      // the point may stand out by its light or by its colour
      for (m in listOf(top, FloatArray(N * N) { hypot(cr[it], cb[it]) })) {
        val from = max(2, (R - reach).toInt()); val to = min(N - 3, (R + reach).toInt() + 1)
        for (cy in from..to) for (cx in from..to) {
          val o = cy * N + cx
          if (top[o] < 60f || hypot((cx - R).toDouble(), (cy - R).toDouble()) > reach || !isPeak(m, cx, cy)) continue
          // each with its disc: the shine beside a lens can be the brighter point, but only the lens lies in one
          val p = pointAt(m, top, cr, cb, cx, cy)?.let { inDisc(it, top, it.area) } ?: continue
          if (best == null || p.like > best.like) best = p
        }
      }
      // nothing stands out of the wider surroundings? In a dark disc the light housing hides a weak point
      val b = (best ?: weakPoint(top))
        ?: return LensLook(0.0, 0.0, 0.0, 0, 1.0, 0.0, xi.toDouble(), yi.toDouble())
      return LensLook(b.like, b.pin, b.colour, b.area, b.aspect, b.dark, b.x + xi - R, b.y + yi - R, b.disc)
    }

    /** Of the peaks that are at most [DISC_PEAK] from the middle, the one that is most like a lens in its dark disc. */
    private fun weakPoint(top: FloatArray): LensLook? {
      var best: LensLook? = null
      for (y in R - DISC_PEAK..R + DISC_PEAK) for (x in R - DISC_PEAK..R + DISC_PEAK) {
        if ((x - R) * (x - R) + (y - R) * (y - R) > DISC_PEAK * DISC_PEAK || !isPeak(top, x, y)) continue
        val k = inDisc(LensLook(0.0, 0.0, 0.0, 0, 1.0, 0.0, x.toDouble(), y.toDouble()), top, WEAK_AREA)
        if (k.disc > 0 && (best == null || k.like > best.like)) best = k
      }
      return best
    }

    /**
     * Does the point [k] lie in a dark round disc? Then its darkness is that of the disc: the ring that [dark] looks at can
     * already lie on the housing. Looks for one radius at which it gets lighter in nearly all directions. -> [k] with the disc
     */
    private fun inDisc(k: LensLook, top: FloatArray, area: Int): LensLook {
      val radii = DISC_R + 4
      // sums along each ray, so that a mean is one subtraction: sum[way][i] = the first i values
      val sum = Array(DISC_WAYS) { DoubleArray(radii + 1) }
      var bright = 0.0
      for (way in 0 until DISC_WAYS) {
        val dx = cos(way * (2 * PI / DISC_WAYS)); val dy = sin(way * (2 * PI / DISC_WAYS))
        for (i in 0 until radii) {
          val px = Math.rint(k.x + dx * i).toInt(); val py = Math.rint(k.y + dy * i).toInt()
          val v = if (px in 0 until N && py in 0 until N) top[py * N + px].toDouble() else 0.0 // outside is never a housing
          sum[way][i + 1] = sum[way][i] + v
          if (i < 2) bright = max(bright, v)
        }
      }
      val first = ceil(sqrt(area / PI) + 1.5).toInt() // where the point itself has ended
      val inner = DoubleArray(DISC_WAYS); val steps = DoubleArray(DISC_WAYS); val shares = DoubleArray(DISC_WAYS)
      var best = 0.0; var inside = 0.0; var whole = 0.0; var within = 0.0
      for (edge in first + 1..DISC_R) {
        val last = max(first, edge - 2)
        for (way in 0 until DISC_WAYS) {
          val s = sum[way]
          val house = (s[edge + 4] - s[edge + 1]) / 3
          // dark as a whole and dark right up to the edge: in a dark stripe the edge is nowhere at one distance
          inner[way] = max((s[edge] - s[first]) / (edge - first), (s[edge] - s[last]) / (edge - last))
          steps[way] = house - inner[way]
          shares[way] = steps[way] / max(house, 1.0)
        }
        steps.sort()
        if (steps[DISC_MISS] <= 0) continue
        shares.sort(); inner.sort()
        val level = inner[DISC_WAYS - 1 - DISC_MISS]
        val darker = shares[DISC_MISS] * min(1.0, steps[DISC_MISS] / DISC_STEP)
        if (darker > best) { best = darker; inside = level }
        val around = shares[0] * min(1.0, steps[0] / DISC_STEP)
        if (steps[0] > 0 && around > whole) { whole = around; within = level }
      }
      var disc = ((best - DISC_LOW) / (DISC_FULL - DISC_LOW)).coerceIn(0.0, 1.0)
      val ring = ((whole - WHOLE_LOW) / (WHOLE_FULL - WHOLE_LOW)).coerceIn(0.0, 1.0)
      if (ring > disc) { disc = ring; inside = within }
      if (disc <= 0) return k
      val pin = max(k.pin, disc * max(0.0, 1 - inside / max(1.0, bright)))
      return LensLook(pin * (1 + 1 - (1 - k.colour) * (1 - disc)), pin, k.colour, k.area, k.aspect, k.dark, k.x, k.y, disc)
    }

    private fun isPeak(m: FloatArray, cx: Int, cy: Int): Boolean {
      val v = m[cy * N + cx]
      for (y in cy - 2..cy + 2) for (x in cx - 2..cx + 2) if (m[y * N + x] > v) return false
      return true
    }

    /** The point around one peak of [m]. x, y in the patch. */
    private fun pointAt(m: FloatArray, top: FloatArray, cr: FloatArray, cb: FloatArray, cx: Int, cy: Int): LensLook? {
      val near = FloatArray(35 * 35); var n = 0
      for (y in max(0, cy - 17)..min(N - 1, cy + 17)) for (x in max(0, cx - 17)..min(N - 1, cx + 17)) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) < 18 * 18) near[n++] = m[y * N + x]
      }
      near.sort(0, n)
      val low = near[n / 4]; val high = m[cy * N + cx]
      if (high - low < 15f) return null
      val half = (low + high) / 2

      // what is connected to the peak and at least half as high
      val core = IntArray(MAX_CORE + 1); val seen = BooleanArray(N * N)
      core[0] = cy * N + cx; seen[core[0]] = true
      var size = 1; var next = 0
      while (next < size) {
        val o = core[next++]; val ox = o % N; val oy = o / N
        for (y in max(0, oy - 1)..min(N - 1, oy + 1)) for (x in max(0, ox - 1)..min(N - 1, ox + 1)) {
          val q = y * N + x
          if (seen[q] || m[q] < half) continue
          if (size >= MAX_CORE) return null
          seen[q] = true; core[size++] = q
        }
      }
      var sx = 0.0; var sy = 0.0; var st = 0.0; var sr = 0.0; var sb = 0.0
      for (i in 0 until size) { val o = core[i]; sx += o % N; sy += o / N; st += top[o]; sr += cr[o]; sb += cb[o] }
      val mx = sx / size; val my = sy / size
      var a = 1.0 / 12; var b = 1.0 / 12; var c = 0.0
      for (i in 0 until size) {
        val dx = core[i] % N - mx; val dy = core[i] / N - my
        a += dx * dx / size; b += dy * dy / size; c += dx * dy / size
      }
      val off = hypot((a - b) / 2, c)
      val aspect = sqrt(((a + b) / 2 + off) / max((a + b) / 2 - off, 1.0 / 12))

      val r = 1.6 * sqrt(size / PI) + 2
      val dark = max(0.0, 1 - around(mx, my, r) { top[it].toDouble() } / (st / size))
      val us = FloatArray(1000); val vs = FloatArray(1000); var k = 0 // the largest ring has about 660
      for (y in max(0, (my - r - 4).toInt())..min(N - 1, (my + r + 5).toInt())) {
        for (x in max(0, (mx - r - 4).toInt())..min(N - 1, (mx + r + 5).toInt())) {
          val d = hypot(x - mx, y - my)
          if (d >= r && d < r + 4) { us[k] = cr[y * N + x]; vs[k] = cb[y * N + x]; k++ }
        }
      }
      us.sort(0, k); vs.sort(0, k)
      val u = us[k / 2].toDouble(); val v = vs[k / 2].toDouble()
      val differs = hypot(sr / size - u, sb / size - v)
      val small = (1 - (size - SMALL) / (SMALL_END - SMALL)).coerceIn(0.0, 1.0)
      val colour = ((differs - around(mx, my, r) { hypot(cr[it] - u, cb[it] - v) } - 10) / 50).coerceIn(0.0, 1.0) * small
      val pin = dark * small * (1 - (aspect - ROUND) / 2).coerceIn(0.0, 1.0)
      return LensLook(pin * (1 + colour), pin, colour, size, aspect, dark, mx, my)
    }

    /**
     * How bright it is around a point, 8 directions: the brightest line through it, or the 4th brightest direction. So one
     * bright neighbour doesn't count; a line, an edge and a patch do.
     */
    private inline fun around(cx: Double, cy: Double, r: Double, value: (Int) -> Double): Double {
      val sum = DoubleArray(8); val n = IntArray(8)
      for (y in max(0, (cy - r - 4).toInt())..min(N - 1, (cy + r + 5).toInt())) {
        for (x in max(0, (cx - r - 4).toInt())..min(N - 1, (cx + r + 5).toInt())) {
          val d = hypot(x - cx, y - cy)
          if (d < r || d >= r + 4) continue
          val way = ((atan2(y - cy, x - cx) + 1.125 * PI) / (PI / 4)).toInt() % 8
          sum[way] += value(y * N + x); n[way]++
        }
      }
      val s = DoubleArray(8) { if (n[it] > 0) sum[it] / n[it] else 0.0 }
      val line = (0 until 4).maxOf { min(s[it], s[it + 4]) }
      s.sort()
      return max(line, s[4]) // the 4th brightest of 8
    }
  }
}
