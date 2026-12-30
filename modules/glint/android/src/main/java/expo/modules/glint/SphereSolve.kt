package expo.modules.glint

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Step 2 of the view from inside: where all cameras stood, solved together with the points they share. Gauss-Newton; the points are taken out of
 * the equations first (Schur), so what is left are 6 unknowns for each camera: turn as a small vector, and place. The sensors hold it to
 * where it began, loosely. Throws IllegalStateException when nothing sure comes out; then there is only the level turn.
 */
internal class SphereSolve(private val all: SphereIn, private val say: (String) -> Unit, private val check: () -> Unit) {
  private val lens = all.lens
  private val nc = all.cams.size
  private val nl = all.level
  private val nf = all.floor
  private val told = all.cams.map { it.copy() }
  private val cams = all.cams.map { it.copy() }
  /** turn (3) and place (3) of each camera */
  private val x = DoubleArray(nc * 6) { if (it % 6 < 3) 0.0 else told[it / 6].at[it % 6 - 3] }

  // each time a point was seen: point, camera, true place
  private var t = IntArray(0)
  private var c = IntArray(0)
  private var p = DoubleArray(0)
  private var points = DoubleArray(0)
  private var miss = DoubleArray(0)
  private var ground = 0.0

  /** threads that help: those of the step before */
  private var help: Crew? = null

  fun run(found: SphereSpots): SphereSolved {
    help = found.crew
    join(found)
    if (t.isEmpty()) error("no spots in common")
    start()
    for (r in ROUNDS) round(r)
    look(false)
    return SphereSolved(lens, cams, nl, ground, points, t, c, p, miss, apart())
  }

  /** Spots that are the same, over many photos, become one point. A point that one photo shows twice is wrong somewhere. */
  private fun join(found: SphereSpots) {
    val from = IntArray(nc + 1)
    for (k in 0 until nc) from[k + 1] = from[k] + found.spots[k].size / 2
    val n = from[nc]
    val up = IntArray(n) { it }
    fun root(i: Int): Int {
      var k = i
      while (up[k] != k) { up[k] = up[up[k]]; k = up[k] }
      return k
    }
    for (s in found.same) for (k in s.a.indices) {
      val a = root(from[s.first] + s.a[k])
      val b = root(from[s.second] + s.b[k])
      if (a != b) up[b] = a
    }
    val many = IntArray(n)
    val last = IntArray(n) { -1 }
    val twice = BooleanArray(n)
    for (k in 0 until nc) for (i in from[k] until from[k + 1]) {
      val r = root(i)
      many[r]++
      if (last[r] == k) twice[r] = true
      last[r] = k
    }
    val number = IntArray(n) { -1 }
    var points = 0
    for (r in 0 until n) if (many[r] >= 2 && !twice[r]) number[r] = points++
    val used = (0 until n).filter { number[root(it)] >= 0 }
    t = IntArray(used.size) { number[root(used[it])] }
    c = IntArray(used.size)
    p = DoubleArray(used.size * 2)
    var k = 0
    for ((o, i) in used.withIndex()) {
      while (i >= from[k + 1]) k++
      c[o] = k
      val s = found.spots[k]
      lens.flat(s[2 * (i - from[k])], s[2 * (i - from[k]) + 1], p, 2 * o)
    }
  }

  /** Where the ways to a point come closest. If they are nearly one way: 1.7 m off. */
  private fun start() {
    val n = t.max() + 1
    val a = DoubleArray(n * 6) // xx xy xz yy yz zz
    val b = DoubleArray(n * 3)
    val way = DoubleArray(n * 3)
    val mid = DoubleArray(n * 3)
    val many = IntArray(n)
    val d = DoubleArray(3)
    for (o in t.indices) {
      val k = t[o]
      val at = cams[c[o]].at
      lens.ray(cams[c[o]], p[2 * o], p[2 * o + 1], d)
      val s = d[0] * at[0] + d[1] * at[1] + d[2] * at[2]
      a[6 * k] += 1 - d[0] * d[0]; a[6 * k + 1] -= d[0] * d[1]; a[6 * k + 2] -= d[0] * d[2]
      a[6 * k + 3] += 1 - d[1] * d[1]; a[6 * k + 4] -= d[1] * d[2]; a[6 * k + 5] += 1 - d[2] * d[2]
      for (i in 0..2) { b[3 * k + i] += at[i] - d[i] * s; way[3 * k + i] += d[i]; mid[3 * k + i] += at[i] }
      many[k]++
    }
    points = DoubleArray(n * 3)
    val v = DoubleArray(6)
    for (k in 0 until n) {
      for (i in 0..5) v[i] = a[6 * k + i]
      v[0] += 1e-3; v[3] += 1e-3; v[5] += 1e-3
      invert3(v, 0)
      val l = sqrt(way[3 * k] * way[3 * k] + way[3 * k + 1] * way[3 * k + 1] + way[3 * k + 2] * way[3 * k + 2])
      for (i in 0..2) d[i] = b[3 * k + i] + 1e-3 * (mid[3 * k + i] / many[k] + 1.7 * way[3 * k + i] / l)
      times3(v, 0, d[0], d[1], d[2], points, 3 * k)
    }
  }

  /** The cameras as [x] says. */
  private fun put() {
    val r = DoubleArray(9)
    for (k in 0 until nc) {
      turn(x[6 * k], x[6 * k + 1], x[6 * k + 2], r)
      val a = told[k].rows
      cams[k].rows = DoubleArray(9) { i -> val u = i / 3 * 3; val v = i % 3 * 3; a[u] * r[v] + a[u + 1] * r[v + 1] + a[u + 2] * r[v + 2] }
      cams[k].at = DoubleArray(3) { x[6 * k + 3 + it] }
    }
  }

  // for each time a point was seen: how far beside it (x, y), and what that does when the camera (2 x 6) or the point (2 x 3) moves
  private var off = DoubleArray(0)
  private var byCam = DoubleArray(0)
  private var byPoint = DoubleArray(0)

  private fun room() {
    val n = t.size
    if (off.size != 2 * n) { off = DoubleArray(2 * n); byCam = DoubleArray(12 * n); byPoint = DoubleArray(6 * n) }
    if (miss.size != n) miss = DoubleArray(n)
  }

  private fun look(how: Boolean) {
    room()
    val n = t.size
    val q = DoubleArray(3)
    for (o in 0 until n) look(o, how, q)
  }

  /** The [o]th time that a point was seen. [q]: 3 numbers to work with. */
  private fun look(o: Int, how: Boolean, q: DoubleArray) {
    val cam = cams[c[o]]
    val r = cam.rows
    val vx = points[3 * t[o]] - cam.at[0]
    val vy = points[3 * t[o] + 1] - cam.at[1]
    val vz = points[3 * t[o] + 2] - cam.at[2]
    lens.pixel(cam, vx, vy, vz, q)
    val bad = q[2] < 0.05 // behind it
    off[2 * o] = if (bad) 500.0 else q[0] - p[2 * o]
    off[2 * o + 1] = if (bad) 500.0 else q[1] - p[2 * o + 1]
    miss[o] = sqrt(off[2 * o] * off[2 * o] + off[2 * o + 1] * off[2 * o + 1])
    if (!how) return
    val a = vx * r[0] + vy * r[1] + vz * r[2]
    val b = vx * r[3] + vy * r[4] + vz * r[5]
    val z = max(vx * r[6] + vy * r[7] + vz * r[8], 0.05)
    val k = if (bad) 0.0 else lens.f / z
    for (i in 0..1) {
      val s = if (i == 0) k else -k
      val far = if (i == 0) -k * a / z else k * b / z
      val jx = s * r[3 * i] + far * r[6]
      val jy = s * r[3 * i + 1] + far * r[7]
      val jz = s * r[3 * i + 2] + far * r[8]
      val e = 6 * o + 3 * i
      byPoint[e] = jx; byPoint[e + 1] = jy; byPoint[e + 2] = jz
      val g = 12 * o + 6 * i
      byCam[g] = jy * vz - jz * vy; byCam[g + 1] = jz * vx - jx * vz; byCam[g + 2] = jx * vy - jy * vx
      byCam[g + 3] = -jx; byCam[g + 4] = -jy; byCam[g + 5] = -jz
    }
  }

  /** [cut]: px beside it over which a spot is thrown out at the end. [soft]: from here on it counts less. [wide]: metres round the floor's height that belong to it, 0 = not yet. */
  private class Round(val cut: Double, val soft: Double, val times: Int, val wide: Double)

  private fun round(now: Round) {
    if (now.wide > 0) level(now)
    val n = points.size / 3
    val many = t.size
    // the times each point was seen, one after the other; the cameras in it only grow
    val from = IntArray(n + 1)
    for (k in t) from[k + 1]++
    for (k in 0 until n) from[k + 1] += from[k]
    val fill = from.copyOf()
    val of = IntArray(many)
    for (o in 0 until many) of[fill[t[o]]++] = o

    room()
    val size = 6 * nc
    val portions = min(PORTIONS, max(n, 1))
    val sums = Array(portions) { Sum(size) }
    val v = DoubleArray(6 * n)
    val gx = DoubleArray(3 * n)
    val mix = DoubleArray(18 * many) // camera (6) x point (3)
    val out = DoubleArray(18 * many) // the same times what the point gives
    val ends = IntArray(portions + 1) { (n.toLong() * it / portions).toInt() }
    var steps = 0
    for (step in 0 until now.times) {
      check()
      steps++
      put()
      v.fill(0.0); gx.fill(0.0)
      each(portions) { e -> add(now, sums[e], ends[e], ends[e + 1], from, of, v, gx, mix, out) }
      val a = sums[0].a
      val g = sums[0].g
      for (e in 1 until portions) {
        val m = sums[e]
        for (i in 0 until size) { val r = a[i]; val q = m.a[i]; for (j in 0..i) r[j] += q[j]; g[i] += m.g[i] }
      }
      hold(a, g)
      for (i in 0 until size) a[i][i] *= 1 + 1e-6
      solve(a, g)
      var most = 0.0
      var moved = 0.0
      for (i in 0 until size) if (i % 6 < 3) most = max(most, abs(g[i])) else moved = max(moved, abs(g[i]))
      if (!(most < 1e6 && moved < 1e6)) error("the poses run away")
      val s = if (most > 0) min(1.0, 3 * RAD / most) else 1.0
      for (i in 0 until size) x[i] += s * g[i]
      each(portions) { e ->
        val way = DoubleArray(3)
        for (k in ends[e] until ends[e + 1]) {
          for (h in from[k] until from[k + 1]) for (j in 0..2) {
            val o = of[h]
            var q = 0.0
            for (i in 0..5) q += mix[18 * o + 3 * i + j] * g[6 * c[o] + i]
            gx[3 * k + j] -= q
          }
          times3(v, 6 * k, gx[3 * k], gx[3 * k + 1], gx[3 * k + 2], way, 0)
          val l = sqrt(way[0] * way[0] + way[1] * way[1] + way[2] * way[2])
          val u = s * min(1.0, 0.5 / max(l, 1e-9))
          for (i in 0..2) points[3 * k + i] += way[i] * u
        }
      }
      if (most < 1e-5 && moved < 1e-4) break
    }
    put()
    look(false)
    say("cut ${now.cut}: $steps steps, px 50% ${two(PanoMath.median(miss))} 90% ${two(PanoMath.share(miss, 0.9))}, $many of $n points")
    drop(now.cut)
  }

  /** What a portion of the points says about the cameras: the lower half of the matrix, for it is symmetric, and the right side. */
  private class Sum(size: Int) {
    val a = Array(size) { DoubleArray(it + 1) }
    val g = DoubleArray(size)
  }

  /** The points [k0] until [k1]. [of], from [from] of a point on: the times it was seen; the cameras in it only grow. */
  private fun add(now: Round, sum: Sum, k0: Int, k1: Int, from: IntArray, of: IntArray, v: DoubleArray, gx: DoubleArray, mix: DoubleArray, out: DoubleArray) {
    val a = sum.a
    val g = sum.g
    for (r in a) r.fill(0.0)
    g.fill(0.0)
    val at = DoubleArray(3)
    for (k in k0 until k1) {
      for (h in from[k] until from[k + 1]) {
        val o = of[h]
        look(o, true, at)
        val e = miss[o]
        val w = if (e < 400) 1 / sqrt(1 + (e / now.soft) * (e / now.soft)) / (1.2 * 1.2) else 0.0
        val b = 6 * c[o]
        val rx = off[2 * o]
        val ry = off[2 * o + 1]
        for (i in 0..5) {
          val s = w * byCam[12 * o + i]
          val u = w * byCam[12 * o + 6 + i]
          val row = a[b + i]
          for (j in 0..i) row[b + j] += s * byCam[12 * o + j] + u * byCam[12 * o + 6 + j]
          for (j in 0..2) mix[18 * o + 3 * i + j] = s * byPoint[6 * o + j] + u * byPoint[6 * o + 3 + j]
          g[b + i] -= s * rx + u * ry
        }
        var q = 6 * k
        for (i in 0..2) {
          val s = w * byPoint[6 * o + i]
          val u = w * byPoint[6 * o + 3 + i]
          for (j in i..2) v[q++] += s * byPoint[6 * o + j] + u * byPoint[6 * o + 3 + j]
          gx[3 * k + i] -= s * rx + u * ry
        }
      }
      // what is about as low as the floor lies on it
      if (now.wide > 0) {
        val dz = points[3 * k + 2] - ground
        if (abs(dz) < 2 * now.wide) {
          val s = 1 + (dz / now.wide) * (dz / now.wide)
          val w = 1 / (s * s) / (FLOOR_SD * FLOOR_SD)
          v[6 * k + 5] += w
          gx[3 * k + 2] -= w * dz
        }
      }
      // a weak hold: a point far away along its way stays
      val hold = 1e-3 * (v[6 * k] + v[6 * k + 3] + v[6 * k + 5]) / 3 + 1
      v[6 * k] += hold; v[6 * k + 3] += hold; v[6 * k + 5] += hold
      invert3(v, 6 * k)
      for (h in from[k] until from[k + 1]) {
        val o = of[h]
        val b = 6 * c[o]
        for (i in 0..5) {
          val m = 18 * o + 3 * i
          times3(v, 6 * k, mix[m], mix[m + 1], mix[m + 2], out, m)
          g[b + i] -= out[m] * gx[3 * k] + out[m + 1] * gx[3 * k + 1] + out[m + 2] * gx[3 * k + 2]
        }
        for (h2 in from[k]..h) {
          val o2 = of[h2]
          val b2 = 6 * c[o2]
          for (i in 0..5) {
            val row = a[b + i]
            val m = 18 * o + 3 * i
            val p = out[m]
            val q = out[m + 1]
            val r = out[m + 2]
            var m2 = 18 * o2
            for (j in 0..(if (h2 == h) i else 5)) {
              row[b2 + j] -= p * mix[m2] + q * mix[m2 + 1] + r * mix[m2 + 2]
              m2 += 3
            }
          }
        }
      }
    }
  }

  /** [job] for each portion, side by side if somebody helps. */
  private fun each(n: Int, job: (Int) -> Unit) { val h = help; if (h == null) for (k in 0 until n) job(k) else h.each(n, job) }

  private fun two(v: Double) = Math.rint(v * 100) / 100

  /**
   * Where the floor is. Too few points on it (a plain floor, or the phone was held low): the usual height. It need not be right: tried with 20 %
   * more, the photos still fit each other just as well.
   */
  private fun level(now: Round) {
    val low = DoubleArray(points.size / 3) { points[3 * it + 2] }.filter { it < LOW }
    val near = if (ground == 0.0) low else low.filter { abs(it - ground) < 0.12 }
    if (near.size >= LEAST_LOW) ground = PanoMath.median(near.toDoubleArray()) else if (ground == 0.0) ground = USUAL
    say("floor at ${Math.rint(ground * 1000) / 1000}, ${near.size} points, within ${now.wide}")
  }

  /** What the sensors say. The level turn is well known already; neighbours can hardly be wrong by something different. */
  private fun hold(a: Array<DoubleArray>, g: DoubleArray) {
    for (k in 0 until nc) {
      val first = if (k < nl) 0 else nl
      val n = if (k < nl) nl else nf
      val prev = first + (k - first + n - 1) % n
      for (e in 0..2) {
        val i = 6 * k + e
        val j = 6 * prev + e
        val own = sq(1 / ((if (k < nl) LEVEL_TURN else FLOOR_TURN)[e] * RAD))
        val next = if (k == prev) 0.0 else sq(1 / ((if (k < nl) LEVEL_NEXT else FLOOR_NEXT)[e] * RAD))
        val place = sq(1 / (if (k < nl) LEVEL_PLACE else FLOOR_PLACE))
        a[i][i] += own + next
        a[j][j] += next
        a[max(i, j)][min(i, j)] -= next
        val d = x[i] - x[j]
        g[i] -= own * x[i] + next * d
        g[j] += next * d
        a[i + 3][i + 3] += place
        g[i + 3] -= place * (x[i + 3] - told[k].at[e])
      }
    }
  }
  private fun sq(v: Double) = v * v

  /** Without the spots that lie more than [cut] px off, and without points that only one photo shows then. */
  private fun drop(cut: Double) {
    val n = points.size / 3
    val many = IntArray(n)
    for (o in t.indices) if (miss[o] < cut) many[t[o]]++
    val stay = t.indices.filter { miss[it] < cut && many[t[it]] >= 2 }
    if (stay.isEmpty()) error("nothing fits")
    val number = IntArray(n) { -1 }
    var next = 0
    for (k in 0 until n) if (many[k] >= 2) number[k] = next++
    val old = points
    points = DoubleArray(next * 3)
    for (k in 0 until n) if (number[k] >= 0) old.copyInto(points, number[k] * 3, k * 3, k * 3 + 3)
    t = IntArray(stay.size) { number[t[stay[it]]] }
    c = IntArray(stay.size) { c[stay[it]] }
    p = DoubleArray(stay.size * 2) { p[2 * stay[it / 2] + it % 2] }
    miss = DoubleArray(stay.size) { miss[stay[it]] }
  }

  private fun apart(): DoubleArray {
    val n = points.size / 3
    val lo = DoubleArray(n * 3) { 9.0 }
    val hi = DoubleArray(n * 3) { -9.0 }
    val d = DoubleArray(3)
    for (o in t.indices) {
      val at = cams[c[o]].at
      for (i in 0..2) d[i] = points[3 * t[o] + i] - at[i]
      val l = sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2])
      for (i in 0..2) { val k = 3 * t[o] + i; lo[k] = min(lo[k], d[i] / l); hi[k] = max(hi[k], d[i] / l) }
    }
    return DoubleArray(n) { k -> Math.toDegrees(sqrt(sq(hi[3 * k] - lo[3 * k]) + sq(hi[3 * k + 1] - lo[3 * k + 1]) + sq(hi[3 * k + 2] - lo[3 * k + 2]))) }
  }

  private companion object {
    const val RAD = PI / 180
    /** The points are added up in so many portions, side by side. Always as many: so the same photos give the same room on every phone. */
    const val PORTIONS = 6
    val ROUNDS = listOf(Round(60.0, 4.0, 8, 0.0), Round(12.0, 3.0, 8, 0.0), Round(8.0, 2.0, 6, 0.15), Round(6.0, 1.5, 6, 0.07), Round(5.0, 1.5, 8, 0.035))
    // how far off the start may be: degrees round x, y, z of the room, and metres
    val LEVEL_TURN = doubleArrayOf(0.4, 0.4, 0.3)
    val FLOOR_TURN = doubleArrayOf(0.8, 0.8, 4.0)
    val LEVEL_NEXT = doubleArrayOf(0.3, 0.3, 0.3)
    val FLOOR_NEXT = doubleArrayOf(0.5, 0.5, 1.0)
    const val LEVEL_PLACE = 0.08
    const val FLOOR_PLACE = 0.3
    /** how even a floor is, metres */
    const val FLOOR_SD = 0.015
    /** only what is lower may be the floor, metres: tables are not */
    const val LOW = -1.32
    const val LEAST_LOW = 30
    /** the floor below the phone, metres, when nothing tells */
    const val USUAL = -1.5

    /** The matrix of a turn round ([a], [b], [c]) by its length in radians. */
    fun turn(a: Double, b: Double, c: Double, out: DoubleArray) {
      val l = sqrt(a * a + b * b + c * c)
      if (l < 1e-15) { for (i in 0..8) out[i] = if (i % 4 == 0) 1.0 else 0.0; return }
      val x = a / l
      val y = b / l
      val z = c / l
      val q = cos(l)
      val s = sin(l)
      val u = 1 - q
      out[0] = q + u * x * x; out[1] = u * x * y - s * z; out[2] = u * x * z + s * y
      out[3] = u * x * y + s * z; out[4] = q + u * y * y; out[5] = u * y * z - s * x
      out[6] = u * x * z - s * y; out[7] = u * y * z + s * x; out[8] = q + u * z * z
    }

    /** Symmetric 3 x 3 (xx xy xz yy yz zz) at [o]: turned into its inverse. */
    fun invert3(m: DoubleArray, o: Int) {
      val a = m[o]; val b = m[o + 1]; val c = m[o + 2]; val d = m[o + 3]; val e = m[o + 4]; val f = m[o + 5]
      val x = d * f - e * e
      val y = c * e - b * f
      val z = b * e - c * d
      val k = 1 / (a * x + b * y + c * z)
      m[o] = x * k; m[o + 1] = y * k; m[o + 2] = z * k
      m[o + 3] = (a * f - c * c) * k; m[o + 4] = (b * c - a * e) * k; m[o + 5] = (a * d - b * b) * k
    }

    /** Such a matrix times x, y, z. */
    fun times3(m: DoubleArray, o: Int, x: Double, y: Double, z: Double, out: DoubleArray, at: Int) {
      out[at] = m[o] * x + m[o + 1] * y + m[o + 2] * z
      out[at + 1] = m[o + 1] * x + m[o + 3] * y + m[o + 4] * z
      out[at + 2] = m[o + 2] * x + m[o + 4] * y + m[o + 5] * z
    }

    /** a x = y (Cholesky). [a]: the lower half, is used up. [y] becomes x. */
    fun solve(a: Array<DoubleArray>, y: DoubleArray) {
      val n = a.size
      // where each row begins: photos that share nothing leave much of it empty
      val first = IntArray(n) { j -> var i = 0; while (i < j && a[j][i] == 0.0) i++; i }
      for (j in 0 until n) {
        val r = a[j]
        for (k in first[j] until j) {
          var s = r[k]
          val q = a[k]
          for (i in max(first[j], first[k]) until k) s -= r[i] * q[i]
          r[k] = s / q[k]
        }
        var d = r[j]
        for (i in first[j] until j) d -= r[i] * r[i]
        if (!(d > 0)) error("the poses hang on nothing")
        r[j] = sqrt(d)
      }
      for (i in 0 until n) { var s = y[i]; val r = a[i]; for (k in first[i] until i) s -= r[k] * y[k]; y[i] = s / r[i] }
      for (i in n - 1 downTo 0) { y[i] /= a[i][i]; val v = y[i]; val r = a[i]; for (k in first[i] until i) y[k] -= r[k] * v }
    }
  }
}
