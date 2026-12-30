package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import org.opencv.video.DISOpticalFlow
import java.lang.ref.Reference
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How far away things are in each photo of the floor lap: 1 / depth along the camera, on a mesh of [G] px. From the points of the solve and from
 * what moves how far against the neighbours. It is only good for one thing: to bend a photo as if it had been taken from the standing point.
 *
 * The same as depth.py of the laptop program, step by step. No Android in here.
 *
 * [photo]: upright, 8 bit, RGB [W] x [H], or grey and then half of that size will do; whoever asks lets go of it.
 */
internal class SphereDepth(private val s: SphereSolved, private val photo: (Int) -> Mat, private val crew: Crew, private val check: () -> Unit) {
  private val lens = s.lens
  private val f = lens.f
  private val floors = s.floor
  /** grey, half size, with the same contrast everywhere */
  private val small = arrayOfNulls<Mat>(s.cams.size)
  private val locks = Array(s.cams.size) { Any() }
  /** each pixel's own place in a half picture */
  private val itself = Mat()
  private val sights = Array(floors) { k -> s.cam.indices.filter { s.cam[it] == s.level + k }.toIntArray() }

  init { require(lens.w == W && lens.h == H) { "photo ${lens.w} x ${lens.h}" } }

  /**
   * One mesh of [GW] x [GH] for each photo of the floor lap. Throws what [check] throws. [out]: what an earlier run, stopped halfway, has finished; the others are written
   * into it as they come. [one]: hears how many there are.
   */
  fun run(out: Array<FloatArray?> = arrayOfNulls(floors), one: (Int) -> Unit = {}): Array<FloatArray> {
    val row = FloatArray(2 * HW * HH) { (if (it % 2 == 0) it / 2 % HW else it / 2 / HW).toFloat() }
    itself.create(HH, HW, CvType.CV_32FC2)
    itself.put(0, 0, row)
    val there = AtomicInteger(out.count { it != null })
    crew.each(floors) { k -> if (out[k] == null) { out[k] = Photo(s.level + k).solve(); one(there.incrementAndGet()) } }
    return Array(floors) { out[it]!! }
  }

  /** The grey half pictures: other steps use the same. They belong to this object until [close]. */
  fun small(k: Int): Mat = synchronized(locks[k]) {
    small[k] ?: Bag().use { b ->
      check()
      val p = b.add(photo(k))
      val g = if (p.channels() == 1) p else b.mat().also { Imgproc.cvtColor(p, it, Imgproc.COLOR_RGB2GRAY) }
      val half = b.mat()
      Imgproc.resize(g, half, Size(HW.toDouble(), HH.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
      half.convertTo(half, CvType.CV_32F)
      Imgproc.GaussianBlur(half, half, Size(0.0, 0.0), 1.0)
      even(half)
    }.also { small[k] = it }
  }

  fun close() { itself.release(); for (k in small.indices) { small[k]?.release(); small[k] = null } }

  private fun turned(a: Double, x: Double, y: Double, o: DoubleArray) {
    if (a == 0.0) { o[0] = x; o[1] = y; return }
    val c = cos(a)
    val q = sin(a)
    o[0] = x * c + y * q
    o[1] = -x * q + y * c
  }

  /** The way a pixel of a photo looks into the room, 1 long along the camera. */
  private fun ray(k: Int, px: Double, py: Double, o: DoubleArray) {
    lens.flat(px, py, o)
    lens.ray(s.cams[k], o[0], o[1], o, unit = false)
  }

  /** The photos next to it and next but one round the lap, and three of the level turn: straight above, 14 degrees left, 14 right. */
  private fun neighbours(k: Int): IntArray {
    val i = k - s.level
    val out = LinkedHashSet<Int>()
    for (d in intArrayOf(-1, 1, -2, 2)) out.add(s.level + Math.floorMod(i + d, floors))
    if (s.level > 0) {
      val own = s.cams[k].bear()
      for (t in intArrayOf(0, -14, 14)) out.add((0 until s.level).minBy { abs(PanoMath.wrap(s.cams[it].bear() - own) - t) })
    }
    out.remove(k)
    return out.toIntArray()
  }

  /** Measured places: the corner of the mesh and the share of its four nodes, what was measured there, and how sure (1 / error^2). */
  private class Told(val n: Int) {
    val node = IntArray(n)
    val x = DoubleArray(n)
    val y = DoubleArray(n)
    val q = DoubleArray(n)
    val sure = DoubleArray(n)
    fun put(i: Int, px: Double, py: Double, to: Double, weight: Double) {
      val gx = (px / G).coerceIn(0.0, GW - 1.001)
      val gy = (py / G).coerceIn(0.0, GH - 1.001)
      node[i] = gy.toInt() * GW + gx.toInt()
      x[i] = gx - gx.toInt()
      y[i] = gy - gy.toInt()
      q[i] = to
      sure[i] = weight
    }
  }

  /** One photo of the floor lap. */
  private inner class Photo(private val k: Int) {
    /** 1 / depth of the floor at each node; 0 = the floor isn't there */
    private val floor = DoubleArray(GW * GH)
    private val band = Band(GW * GH, 2 * GW)
    private val o = DoubleArray(3)
    // what the picture itself shows at the places that are asked: mean, spread, and how much drawing in each way
    private val mean = FloatArray(SPOTS)
    private val spread = FloatArray(SPOTS)
    private val xx = FloatArray(SPOTS)
    private val yy = FloatArray(SPOTS)
    private val xy = FloatArray(SPOTS)
    // where a neighbour shows them, half size; -99 = not at all
    private val fu = FloatArray(SPOTS)
    private val fv = FloatArray(SPOTS)
    /** the ways of the nodes into the room */
    private val ways = DoubleArray(3 * GW * GH)
    /** pictures, used again for each neighbour: asking for new ones costs as much as some of the sums */
    private val desk = Bag()
    /** the photo, half size, as floats */
    private val own = desk.mat()
    private val nodes = desk.add(Mat(GH, GW, CvType.CV_32FC2))
    private val more = desk.mat()
    /** where each pixel lies in the neighbour; a part of [more], for a node lies in the corner of a pixel and not in its middle */
    private val uv = desk.mat()
    private val ok = desk.mat()
    private val laid = desk.mat()
    private val a = desk.add(Mat(HH, HW, CvType.CV_8UC1))
    private val b = desk.add(Mat(HH, HW, CvType.CV_8UC1))
    private val moved = desk.mat()
    private val way = desk.mat()
    private val found = desk.mat()
    private val soft = desk.mat()
    private val bent = desk.mat()
    private val t = desk.mat()
    private val none = desk.mat()
    /** It ends at a quarter of the half picture. One step finer takes four times as long and moves the mesh less than saving the same photos a little differently does. */
    private val flow = DISOpticalFlow.create(DISOpticalFlow.PRESET_MEDIUM).also { it.finestScale = 2 }
    private var ran = false

    fun solve(): FloatArray {
      try {
        val at = s.cams[k].at
        for (i in floor.indices) {
          ray(k, (i % GW * G).toDouble(), (i / GW * G).toDouble(), o)
          o.copyInto(ways, 3 * i)
          floor[i] = (o[2] / (s.ground - at[2])).let { if (it > 0.12) it else 0.0 }
        }
        val pts = points()
        val typical = if (pts.n > 0) middle(pts.q) else 0.5
        val q = DoubleArray(floor.size) { if (floor[it] > 0) floor[it] else typical }
        fit(q, listOf(pts), 4)
        drawing()
        val near = neighbours(k)
        for (turn in 0..1) {
          val sets = arrayListOf(pts)
          // the first turn only has to come near
          for (i in near.indices step if (turn == 0) 2 else 1) {
            check()
            measure(q, near[i], if (turn == 0) 24.0 else 9.0)?.let { sets.add(it) }
          }
          fit(q, sets, if (turn == 0) 3 else 4)
        }
        return FloatArray(q.size) { q[it].toFloat() }
      } finally {
        // It holds many MB. But OpenCV crashes, and the app with it, when it never ran (stopped before that)
        if (ran) flow.collectGarbage()
        Reference.reachabilityFence(flow) // not freed as garbage while it still works
        desk.close()
      }
    }

    /** The points of the solve that this photo shows: only those whose distance is known at all. */
    private fun points(): Told {
      val i = sights[k - s.level].filter { s.apart[s.point[it]] > 1.2 && s.miss[it] < 5 }
      val r = s.cams[k].rows
      val at = s.cams[k].at
      return Told(i.size).also { t ->
        for ((n, e) in i.withIndex()) {
          val p = 3 * s.point[e]
          val z = (s.points[p] - at[0]) * r[6] + (s.points[p + 1] - at[1]) * r[7] + (s.points[p + 2] - at[2]) * r[8]
          val q = 1 / max(z, 0.2)
          val err = max(1.5 / f / (s.apart[s.point[e]] * RAD) * q, 0.01)
          lens.bent(s.place[2 * e], s.place[2 * e + 1], o)
          t.put(n, o[0], o[1], q, 1 / (err * err))
        }
      }
    }

    /**
     * The smooth mesh that agrees best with what was measured; [q] is the start and becomes the result. What disagrees counts less in the next of
     * the [turns]. A fold is allowed, but costs. Blank places lean on the floor, and nothing lies below it.
     */
    private fun fit(q: DoubleArray, sets: List<Told>, turns: Int) {
      val b = DoubleArray(q.size)
      repeat(turns) {
        check()
        band.clear()
        for (i in q.indices) {
          val g = floor[i]
          val gap = (q[i] - g) / 0.05
          val w = if (g <= 0) 0.0 else if (q[i] < g) 1 / (0.01 * 0.01) else 1 / (0.03 * 0.03) * 0.02 / sq(1 + gap * gap)
          band.add(i, i, w + 1e-3)
          b[i] = w * g + 1e-3 * 0.5
        }
        for (t in sets) for (i in 0 until t.n) {
          val n0 = t.node[i]
          val n1 = n0 + 1
          val n2 = n0 + GW
          val n3 = n2 + 1
          val x = t.x[i]
          val y = t.y[i]
          val c0 = (1 - x) * (1 - y)
          val c1 = x * (1 - y)
          val c2 = (1 - x) * y
          val c3 = x * y
          val r = c0 * q[n0] + c1 * q[n1] + c2 * q[n2] + c3 * q[n3] - t.q[i]
          val w = t.sure[i] / (1 + r * r * t.sure[i] / 4)
          band.add(n0, n0, w * c0 * c0); band.add(n0, n1, w * c0 * c1); band.add(n0, n2, w * c0 * c2); band.add(n0, n3, w * c0 * c3)
          band.add(n1, n1, w * c1 * c1); band.add(n1, n2, w * c1 * c2); band.add(n1, n3, w * c1 * c3)
          band.add(n2, n2, w * c2 * c2); band.add(n2, n3, w * c2 * c3)
          band.add(n3, n3, w * c3 * c3)
          val m = w * t.q[i]
          b[n0] += c0 * m; b[n1] += c1 * m; b[n2] += c2 * m; b[n3] += c3 * m
        }
        for (y in 0 until GH) for (x in 0 until GW) {
          val i = y * GW + x
          if (x < GW - 2) bent3(q, i, 1)
          if (y < GH - 2) bent3(q, i, GW)
          if (x < GW - 1 && y < GH - 1) {
            val w = stiff(1.4 * (q[i] - q[i + 1] - q[i + GW] + q[i + GW + 1])) * 1.4 * 1.4
            band.add(i, i, w); band.add(i, i + 1, -w); band.add(i, i + GW, -w); band.add(i, i + GW + 1, w)
            band.add(i + 1, i + 1, w); band.add(i + 1, i + GW, w); band.add(i + 1, i + GW + 1, -w)
            band.add(i + GW, i + GW, w); band.add(i + GW, i + GW + 1, -w)
            band.add(i + GW + 1, i + GW + 1, w)
          }
        }
        band.solve(b)
        b.copyInto(q)
      }
      for (i in q.indices) q[i] = max(q[i], 0.08)
    }

    private fun stiff(d: Double) = 0.25 * sq(3.0 / 0.004) / sqrt(1 + sq(d / 0.004))
    private fun bent3(q: DoubleArray, i: Int, d: Int) {
      val w = stiff(q[i] - 2 * q[i + d] + q[i + 2 * d])
      band.add(i, i, w); band.add(i, i + d, -2 * w); band.add(i, i + 2 * d, w)
      band.add(i + d, i + d, 4 * w); band.add(i + d, i + 2 * d, -2 * w)
      band.add(i + 2 * d, i + 2 * d, w)
    }

    /** What does not depend on the neighbour. */
    private fun drawing() = Bag().use { m ->
      val a = own
      small(k).convertTo(a, CvType.CV_32F)
      box(a, t); pick(t, mean)
      Core.multiply(a, a, t); box(t, t); pick(t, spread)
      for (i in mean.indices) spread[i] -= mean[i] * mean[i]
      val ex = m.mat()
      val ey = m.mat()
      Imgproc.Sobel(a, ex, CvType.CV_32F, 1, 0, 3, 1 / 8.0)
      Imgproc.Sobel(a, ey, CvType.CV_32F, 0, 1, 3, 1 / 8.0)
      Core.multiply(ex, ex, t); box(t, t); pick(t, xx)
      Core.multiply(ey, ey, t); box(t, t); pick(t, yy)
      Core.multiply(ex, ey, t); box(t, t); pick(t, xy)
    }

    /**
     * Neighbour [j] is laid on this photo with the mesh [q] so far. How far its drawing still moves from there says how near things really are.
     * Null = the two hardly show the same.
     */
    private fun measure(q: DoubleArray, j: Int, reach: Double): Told? = Bag().use { m ->
      val c = s.cams[k].at
      val to = s.cams[j].at
      // where the neighbour shows each node, and between them each pixel of this photo; both in half size
      val at = FloatArray(2 * q.size)
      for (i in q.indices) {
        lens.pixel(s.cams[j], c[0] + ways[3 * i] / q[i] - to[0], c[1] + ways[3 * i + 1] / q[i] - to[1], c[2] + ways[3 * i + 2] / q[i] - to[2], o)
        if (o[2] < 0.1) { at[2 * i] = -5000f; at[2 * i + 1] = -5000f } else { lens.bent(o[0], o[1], o); at[2 * i] = (o[0] / 2 - 0.5).toFloat(); at[2 * i + 1] = (o[1] / 2 - 0.5).toFloat() }
      }
      nodes.put(0, 0, at)
      Imgproc.resize(nodes, more, Size(GW * 8.0, GH * 8.0), 0.0, 0.0, Imgproc.INTER_LINEAR)
      m.add(more.submat(4, 4 + HH, 4, 4 + HW)).copyTo(uv)
      Core.inRange(uv, INNER, OUTER, ok)
      if (Core.countNonZero(ok) < 0.06 * HW * HH) return null
      a.fill(GREY)
      small(k).copyTo(a, ok)
      Imgproc.remap(small(j), laid, uv, none, Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, GREY)
      b.fill(GREY)
      laid.copyTo(b, ok)
      flow.calc(a, b, moved)
      ran = true
      Core.add(moved, itself, way)
      Imgproc.remap(uv, found, way, none, Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, Scalar.all(-99.0)) // where in the neighbour that is

      // does it look alike there?
      small(j).convertTo(soft, CvType.CV_32F)
      Imgproc.remap(soft, bent, found, none, Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, GREY)
      val mb = FloatArray(SPOTS)
      val vb = FloatArray(SPOTS)
      val ab = FloatArray(SPOTS)
      box(bent, t); pick(t, mb)
      Core.multiply(bent, bent, t); box(t, t); pick(t, vb)
      Core.multiply(own, bent, t); box(t, t); pick(t, ab)

      val good = IntArray(SPOTS)
      var n = 0
      val on = ByteArray(HW)
      val step = FloatArray(2 * HW)
      val place = FloatArray(2 * HW)
      for (i in 0 until SPOTS) {
        if (i % SW == 0) { val y = i / SW * 4 + 2; ok.get(y, 0, on); moved.get(y, 0, step); found.get(y, 0, place) }
        val e = i % SW * 4 + 2
        val u = place[2 * e]
        val v = place[2 * e + 1]
        if (on[e].toInt() == 0 || !(u > 3 && v > 3 && u < HW - 4 && v < HH - 4) || hypot(step[2 * e], step[2 * e + 1]) >= reach) continue
        fu[i] = u; fv[i] = v
        if ((ab[i] - mean[i] * mb[i]) / sqrt(max(spread[i] * (vb[i] - mb[i] * mb[i]), 1f)) > 0.6f) good[n++] = i
      }
      if (n < LEAST) return null
      depths(j, good, n)
    }

    /** From the places found in [j] (now in [fu] and [fv], half size) to 1 / depth. */
    private fun depths(j: Int, good: IntArray, n: Int): Told? {
      val c = s.cams[k].at
      val to = s.cams[j].at
      val r = s.cams[j].rows
      val d = DoubleArray(3)
      val all = Told(n)
      var m = 0
      for (g in 0 until n) {
        val i = good[g]
        val e = spot(i)
        val px = e % HW * 2.0 + 1
        val py = e / HW * 2.0 + 1
        ray(k, px, py, d)
        // the place in j without the bend of the lens
        lens.flat(fu[i] * 2.0 + 1, fv[i] * 2.0 + 1, o)
        val u = (o[0] - W / 2) / f
        val v = -(o[1] - H / 2) / f
        val turn = -s.cams[j].spin * (o[0] / W - 0.5)
        // this ray and the way between the two cameras, both as camera j sees them
        turned(turn, d[0], d[1], o)
        val ax = o[0] * r[0] + o[1] * r[1] + d[2] * r[2]
        val ay = o[0] * r[3] + o[1] * r[4] + d[2] * r[5]
        val az = o[0] * r[6] + o[1] * r[7] + d[2] * r[8]
        val tz = c[2] - to[2]
        turned(turn, c[0] - to[0], c[1] - to[1], o)
        val bx = o[0] * r[0] + o[1] * r[1] + tz * r[2]
        val by = o[0] * r[3] + o[1] * r[4] + tz * r[5]
        val bz = o[0] * r[6] + o[1] * r[7] + tz * r[8]
        val a1 = ax - u * az
        val b1 = bx - u * bz
        val a2 = ay - v * az
        val b2 = by - v * bz
        val q = -(a1 * b1 + a2 * b2) / (b1 * b1 + b2 * b2 + 1e-9)
        if (!(q > 0.1 && q < 3)) continue
        val z = max(az + q * bz, 0.1)
        if (hypot(a1 + q * b1, a2 + q * b2) / z * f >= 3.5) continue // off the line on which it has to lie
        val sens = hypot(b1, b2) / z * f // px in j for a step of 1 / depth
        // which way the drawing moves with the depth, and how much drawing there is along that way
        val x = d[0] / q
        val y = d[1] / q
        val zz = d[2] / q
        lens.pixel(s.cams[k], x, y, zz, o)
        val sx = o[0]
        val sy = o[1]
        lens.pixel(s.cams[k], x + (to[0] - c[0]) * 0.05, y + (to[1] - c[1]) * 0.05, zz - tz * 0.05, o)
        val l = max(hypot(o[0] - sx, o[1] - sy), 1e-6)
        val wx = (o[0] - sx) / l
        val wy = (o[1] - sy) / l
        val much = wx * wx * xx[i] + wy * wy * yy[i] + 2 * wx * wy * xy[i]
        if (much <= 6) continue
        val err = 2 * sqrt(1 + 40 / much) / max(sens, 1.0)
        all.put(m++, px, py, q, 1 / (err * err) / 8) // places side by side say much the same: / 8
      }
      if (m < LEAST) return null
      return Told(m).also {
        all.node.copyInto(it.node, 0, 0, m); all.x.copyInto(it.x, 0, 0, m); all.y.copyInto(it.y, 0, 0, m)
        all.q.copyInto(it.q, 0, 0, m); all.sure.copyInto(it.sure, 0, 0, m)
      }
    }
  }

  /**
   * A symmetric matrix that has something only next to its diagonal, solved by Cholesky. 4,941 nodes with 122 next to it are 0.6 million numbers.
   * Four rows are taken off at once: that is two to three times faster than one by one.
   */
  internal class Band(private val n: Int, private val wide: Int) {
    private val row = wide + 1
    private val a = DoubleArray((n + 4) * row)

    fun clear() = a.fill(0.0)
    /** [i] <= [j] */
    fun add(i: Int, j: Int, v: Double) { a[i * row + j - i] += v }

    /** The matrix is used up, [b] becomes the answer. */
    fun solve(b: DoubleArray) {
      val u = Array(4) { DoubleArray(row + 4) }
      var k = 0
      while (k < n) {
        val m = min(4, n - k)
        // the rows k until k + m among themselves
        for (p in 0 until m) {
          val at = (k + p) * row
          for (e in 0 until p) {
            val from = (k + e) * row + p - e
            val l = a[from]
            if (l != 0.0) for (x in 0 until row - (p - e)) a[at + x] -= l * a[from + x]
          }
          val d = 1 / sqrt(max(a[at], 1e-12))
          for (x in 0 until row) a[at + x] *= d
        }
        // and off all below them. u: the four rows, beginning at column k + m
        for (p in 0 until 4) {
          val r = u[p]
          r.fill(0.0)
          if (p < m) a.copyInto(r, 0, (k + p) * row + m - p, (k + p + 1) * row)
        }
        val u0 = u[0]
        val u1 = u[1]
        val u2 = u[2]
        val u3 = u[3]
        val last = min(row - 1, n - k - m) // the 4th row reaches furthest
        for (e in 0 until last) {
          val l0 = u0[e]
          val l1 = u1[e]
          val l2 = u2[e]
          val l3 = u3[e]
          val at = (k + m + e) * row - e
          for (x in e until last) a[at + x] -= l0 * u0[x] + l1 * u1[x] + l2 * u2[x] + l3 * u3[x]
        }
        k += m
      }
      for (i in 0 until n) {
        val at = i * row
        b[i] /= a[at]
        val v = b[i]
        for (x in 1 until min(row, n - i)) b[i + x] -= v * a[at + x]
      }
      for (i in n - 1 downTo 0) {
        val at = i * row
        var v = b[i]
        for (x in 1 until min(row, n - i)) v -= a[at + x] * b[i + x]
        b[i] = v / a[at]
      }
    }
  }

  companion object {
    /** the photo */
    const val W = 960
    const val H = 1280
    /** the mesh: px between nodes, nodes */
    const val G = 16
    const val GW = W / G + 1
    const val GH = H / G + 1
    private const val RAD = PI / 180
    private const val HW = W / 2
    private const val HH = H / 2
    /** places that are asked: every 4th px of the half picture, beginning at the 2nd */
    private const val SW = HW / 4
    private const val SPOTS = SW * (HH / 4)
    /** fewer say nothing */
    private const val LEAST = 30
    private val GREY = Scalar.all(128.0)
    /** more than 4 px inside of a half picture; both ends count */
    private val INNER = Scalar.all(4.0005)
    private val OUTER = Scalar(HW - 5.0005, HH - 5.0005)

    private fun spot(i: Int) = (i / SW * 4 + 2) * HW + i % SW * 4 + 2
    private fun sq(v: Double) = v * v
    private fun middle(a: DoubleArray) = a.sortedArray().let { (it[(it.size - 1) / 2] + it[it.size / 2]) / 2 }
    private fun box(a: Mat, o: Mat) = Imgproc.blur(a, o, Size(13.0, 13.0))
    private fun pick(m: Mat, o: FloatArray) {
      val row = FloatArray(HW)
      for (y in 0 until HH / 4) { m.get(y * 4 + 2, 0, row); for (x in 0 until SW) o[y * SW + x] = row[x * 4 + 2] }
    }

    /** The same contrast everywhere, 8 bit around 128. [g]: floats 0..255, stays as it is. */
    fun even(g: Mat): Mat = Bag().use { m ->
      val low = m.mat()
      val d = m.mat()
      val v = m.mat()
      wideBlur(g, low, 14.0)
      Core.subtract(g, low, d)
      Core.multiply(d, d, v)
      wideBlur(v, v, 14.0)
      Core.sqrt(v, v)
      Core.add(v, Scalar.all(4.0), v)
      Core.divide(d, v, d, 40.0)
      Core.add(d, Scalar.all(128.0 - 0.5), d) // it cuts the rest off, convertTo rounds
      Mat().also { d.convertTo(it, CvType.CV_8U) }
    }
  }
}
