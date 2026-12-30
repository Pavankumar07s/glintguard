package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.util.PriorityQueue
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * What the things step reads. Plain arrays, so that it hangs on nobody's classes.
 * With SpaceBox b, SpaceCalm c, SpaceDeep z and the sphere's sheet p = SpaceLook.sheet(4, 360):
 * ThingsIn(b.out, b.away, b.ground, p, c.diff, c.light, c.shade, z.rho, z.off, z.conf, z.cor, z.cost, z.tried)
 *
 * SHEET = [SpaceThings.KW] x [SpaceThings.KH], 4 cells a degree, bearing (x + .5) / 4, elevation 18 - (y + .5) / 4 (calm.py's sheet).
 * GRID = [SpaceThings.NW] x [SpaceThings.NH], 2 cells a degree, bearing (x + .5) / 2, elevation 18 - (y + .5) / 2 (the grid of the distances). Row after row, all of them.
 */
internal class ThingsIn(
  /** outward directions of the four walls: x0 y0 x1 y1 .. ; wall k is n.(x, y) = [d][k] */
  val n: DoubleArray, val d: DoubleArray,
  /** height of the floor: below 0, metres */
  val g: Double,
  // SHEET
  /** the sphere's colours there, RGB, 8 bit, shrunk by area. Not changed, not released */
  val picture: Mat,
  /** how far from the bare tone; under 1 is bare */
  val diff: FloatArray, val light: BooleanArray, val shade: BooleanArray,
  // GRID
  /** 1 / distance, metres in the size of the room */
  val rho: FloatArray,
  /** how far in front of its wall or floor, metres */
  val off: FloatArray,
  /** how much there was to compare, 0..1 */
  val conf: FloatArray,
  /** ln(size of the photos' distances against the room) */
  val cor: FloatArray,
  /** what the photos say, moved into the sphere's directions, before any bound was added: cost 0..255 at (y * NW + x) * tried.size + t */
  val vol: ByteArray,
  /** the tried 1 / distance, evenly spaced */
  val tried: DoubleArray,
)

/** What stands in the room. All SHEET. */
internal class ThingsOut(
  /** object of each cell, 0 = floor or wall, 1..[count] without gaps, [count] <= 254 */
  val id: IntArray, val count: Int,
  /** 1 / distance of the flat faces; the wall's or floor's where no thing is */
  val near: FloatArray,
  /** objects that are never hidden: those with a large level top (bed, table) */
  val keep: IntArray,
)

/**
 * pieces.py and faces.py: colour segments, which of them are things, a flat face for each small patch, patches joined to objects.
 * Numbers and order as there (work/sphere/model), so that the two can be compared step by step.
 */
internal class SpaceThings(private val q: ThingsIn, private val crew: Crew, private val log: (String) -> Unit, private val check: () -> Unit) {
  /** Slow. Null = nothing stands in the room, or it fell into more than 254 objects. Throws what [check] throws. */
  fun run(): ThingsOut? = pieces()?.let { faces(it) }

  /** [thing]: SHEET, does a thing stand there. [fine]: colour segments of the small kind, [colour]: 3 numbers a cell */
  class Pieces(val thing: BooleanArray, val fine: IntArray, val colour: FloatArray)

  // directions: x = sinB * cosE, y = cosB * cosE, z = sinE
  private val sinB = DoubleArray(KW) { sin((it + .5) / K * RAD) }
  private val cosB = DoubleArray(KW) { cos((it + .5) / K * RAD) }
  private val sinE = DoubleArray(KH) { sin(up(it) * RAD) }
  private val cosE = DoubleArray(KH) { cos(up(it) * RAD) }
  /** 1 / distance of floor and walls, and which of them is on the floor */
  private val shell = FloatArray(KW * KH)
  private val floor = BooleanArray(KW * KH)

  init {
    for (y in 0 until KH) for (x in 0 until KW) {
      val ax = sinB[x] * cosE[y]
      val ay = cosB[x] * cosE[y]
      var most = sinE[y] / q.g
      var wall = false
      for (k in 0..3) {
        val r = (ax * q.n[2 * k] + ay * q.n[2 * k + 1]) / q.d[k]
        if (r > most || (r == most && !wall)) { most = r; wall = true }
      }
      shell[y * KW + x] = most.toFloat()
      floor[y * KW + x] = !wall
    }
  }

  // ---- pieces.py: what stands in the room, cut along the edges of the picture

  /** Null = nothing stands there. */
  fun pieces(): Pieces? {
    val off = sheet(q.off)
    val sure = sheet(q.conf).also { a -> for (i in a.indices) a[i] = a[i].coerceIn(0f, 1f) }
    val colour = colours()
    check()
    val edges = Edges(colour)
    check()
    val two = arrayOfNulls<IntArray>(2)
    crew.each(2) { two[it] = if (it == 0) edges.join(1.2, 45) else edges.join(.45, 24) }
    val seg = two[0]!!
    val fine = two[1]!!
    check()
    val n = split(seg, off, sure)
    val thing = BooleanArray(n)
    choose(seg, n, off, sure, colour, thing)
    among(seg, n, off, sure, thing)
    val on = ByteArray(KW * KH) { if (thing[seg[it]]) 1 else 0 }
    check()
    stands(on)
    close(on)
    val cells = BooleanArray(on.size) { on[it] > 0 }
    log("things: $n segments, ${"%.3f".format(cells.count { it } / cells.size.toDouble())} of the sheet")
    return if (cells.any { it }) Pieces(cells, fine, colour) else null
  }

  /** GRID to SHEET, between the cells; 0 below the grid. */
  private fun sheet(a: FloatArray): FloatArray {
    val o = FloatArray(KW * KH)
    for (y in 0 until 2 * NH) {
      val r = y / 2 * NW
      val s = (y / 2 + if (y % 2 == 0) -1 else 1).coerceIn(0, NH - 1) * NW
      for (x in 0 until KW) {
        val c = x / 2
        val e = (c + (if (x % 2 == 0) -1 else 1) + NW) % NW
        o[y * KW + x] = (a[r + c] * .75f + a[r + e] * .25f) * .75f + (a[s + c] * .75f + a[s + e] * .25f) * .25f
      }
    }
    return o
  }

  /** Light and two colour shares, calmed inside, sharp at the edges. */
  private fun colours(): FloatArray {
    val p = Mat()
    val b = try {
      Imgproc.medianBlur(q.picture, p, 3)
      ByteArray(KW * KH * 3).also { p.get(0, 0, it) }
    } finally { p.release() }
    val f = FloatArray(b.size)
    for (i in 0 until KW * KH) {
      val r = (b[3 * i].toInt() and 255).toFloat()
      val g = (b[3 * i + 1].toInt() and 255).toFloat()
      val l = (b[3 * i + 2].toInt() and 255).toFloat()
      val s = r + g + l + 30
      f[3 * i] = ln(.1f * l + .6f * g + .3f * r + 10)
      f[3 * i + 1] = (r + 10) / s * 9
      f[3 * i + 2] = (l + 10) / s * 9
    }
    val m = Mat(KH, KW, CvType.CV_32FC3)
    try {
      m.put(0, 0, f)
      ring(m, 8) { a, o -> Imgproc.bilateralFilter(a, o, 5, .12, 2.0) }
      m.get(0, 0, f)
    } finally { m.release() }
    return f
  }

  /** Neighbouring cells from alike to different: Felzenszwalb's edges, for two sizes of segments. */
  private class Edges(f: FloatArray) {
    private val order: IntArray // direction shl 20, cell
    private val weight: FloatArray
    init {
      val n = KW * KH
      val m = 4 * n - 3 * KW
      var at = IntArray(m)
      var key = IntArray(m)
      var i = 0
      for (k in 0..3) for (c in 0 until if (k == 0) n else n - KW) {
        val e = other(k, c)
        val x = f[3 * c] - f[3 * e]
        val y = f[3 * c + 1] - f[3 * e + 1]
        val z = f[3 * c + 2] - f[3 * e + 2]
        at[i] = k shl 20 or c
        key[i++] = sqrt(x * x + y * y + z * z).toRawBits()
      }
      // by their bits, 11 at a time: equal ones keep their order
      var at2 = IntArray(m)
      var key2 = IntArray(m)
      for (shift in intArrayOf(0, 11, 22)) {
        val from = IntArray(2049)
        for (v in key) from[(v ushr shift and 2047) + 1]++
        for (j in 0 until 2048) from[j + 1] += from[j]
        for (j in 0 until m) {
          val to = from[key[j] ushr shift and 2047]++
          at2[to] = at[j]
          key2[to] = key[j]
        }
        at = at2.also { at2 = at }
        key = key2.also { key2 = key }
      }
      order = at
      weight = FloatArray(m) { Float.fromBits(key[it]) }
    }

    private fun other(k: Int, c: Int): Int = when (k) {
      0 -> right(c)
      1 -> c + KW
      2 -> right(c) + KW
      else -> left(c) + KW
    }

    /** Regions of like colour: joined while the edge is weaker than what is inside + [k] / size; then what is under [least] cells joins too. Numbered from 0. */
    fun join(k: Double, least: Int): IntArray {
      val n = KW * KH
      val p = IntArray(n) { it }
      val size = IntArray(n) { 1 }
      val inside = FloatArray(n)
      for (i in order.indices) {
        val c = order[i] and CELL
        val a = root(p, c)
        val b = root(p, other(order[i] shr 20, c))
        if (a == b || weight[i] > min(inside[a] + k / size[a], inside[b] + k / size[b])) continue
        p[b] = a
        size[a] += size[b]
        inside[a] = weight[i]
      }
      for (e in order) {
        val a = root(p, e and CELL)
        val b = root(p, other(e shr 20, e and CELL))
        if (a == b || (size[a] >= least && size[b] >= least)) continue
        p[b] = a
        size[a] += size[b]
      }
      return ranks(IntArray(n) { root(p, it) }, n).first
    }
  }

  /** Black before black: a segment of one colour that is surely on the wall here and surely off it there becomes two. Returns how many there are now. */
  private fun split(seg: IntArray, off: FloatArray, sure: FloatArray): Int {
    var n = seg.max() + 1
    val s = Mat(KH, KW, CvType.CV_32F)
    val soft = FloatArray(KW * KH)
    try {
      s.put(0, 0, sure)
      Imgproc.blur(s, s, Size(9.0, 9.0))
      s.get(0, 0, soft)
    } finally { s.release() }
    val far = IntArray(n)
    val near = IntArray(n)
    val top = IntArray(n) { KH }
    for (i in seg.indices) {
      val c = seg[i]
      top[c] = min(top[c], i / KW)
      if (soft[i] > .12f) { if (off[i] > .25f) far[c]++ else if (off[i] < .12f) near[c]++ }
    }
    val new = IntArray(n) { c -> if (min(far[c], near[c]) > 120 && up(top[c]) > 4) n++ else -1 }
    if (n == new.size) return n
    val away = ByteArray(KW * KH) { if (off[it] > .18f) 1 else 0 }
    bytes(away) { m -> ring(m, 16) { a, o -> Imgproc.medianBlur(a, o, 9) } }
    for (i in seg.indices) if (away[i] > 0 && new[seg[i]] >= 0) seg[i] = new[seg[i]]
    return n
  }

  /** Which segments are things: they stand off their wall, or lie on the floor with another colour. */
  private fun choose(seg: IntArray, n: Int, off: FloatArray, sure: FloatArray, f: FloatArray, thing: BooleanArray) {
    val count = IntArray(n)
    val top = IntArray(n) { KH }
    val sums = Array(10) { DoubleArray(n) }
    val (away, trust, height) = sums
    val sureOf = sums[3]; val low = sums[4]; val odd = sums[5]; val diff = sums[6]; val light = sums[7]; val shade = sums[8]; val onWall = sums[9]
    val mean = DoubleArray(3 * n)
    val how = DoubleArray(BINS * n) // of each segment: how much was measured how far from the wall
    for (i in seg.indices) {
      val s = seg[i]
      val w = sure[i] + .02f
      count[s]++
      top[s] = min(top[s], i / KW)
      away[s] += (off[i] * w).toDouble()
      trust[s] += w.toDouble()
      height[s] += sinE[i / KW] / shell[i]
      sureOf[s] += sure[i].toDouble()
      if (floor[i]) low[s]++
      if (q.diff[i] > 1) odd[s]++
      diff[s] += q.diff[i].toDouble()
      if (q.light[i]) light[s]++
      if (q.shade[i]) shade[s]++
      if (off[i] < .12f && sure[i] > .1f) onWall[s]++
      for (k in 0..2) mean[3 * s + k] += f[3 * i + k].toDouble()
      how[s * BINS + (off[i] / .03f).coerceIn(0f, BINS - 1f).toInt()] += (sure[i] * sure[i] + 1e-4f).toDouble()
    }
    for (s in 0 until n) {
      val c = max(count[s], 1).toDouble()
      away[s] /= max(trust[s], 1e-6)
      for (a in listOf(height, sureOf, low, odd, diff, light, shade, onWall)) a[s] /= c
      for (k in 0..2) mean[3 * s + k] /= c
    }
    val high = BooleanArray(n) { up(top[it]) >= 4 }
    val lamp = BooleanArray(n) { low[it] > .45 && away[it] < .06 && light[it] > .4 }
    for (s in 0 until n) {
      // the farther part of what was measured: the middle of a plain black screen measures nothing, its rim does
      var all = 0.0
      for (k in 0 until BINS) all += how[s * BINS + k]
      var sum = 0.0
      var far = 0
      for (k in 0 until BINS) { sum += how[s * BINS + k]; if (sum < .7 * all) far++ }
      val stands = if (odd[s] < .45) away[s] > .3 && sureOf[s] > .42 && odd[s] > .2
        else far * .03 > (if (diff[s] > 1.4) .07 else .10) || (height[s] - q.g < .75 && (diff[s] > 1.6 || low[s] > .6))
      thing[s] = stands && !lamp[s] && !high[s] && !(low[s] > .6 && shade[s] > .5 && away[s] < .09)
    }
    // what hangs down the wall from above the eye, in parts of like colour
    val hang = BooleanArray(n) { up(top[it]) > 4 && odd[it] > .8 && away[it] < .25 }
    for (turn in 0 until 4) {
      val touch = IntArray(n)
      val was = hang.copyOf()
      for (i in seg.indices) for (k in 0..1) {
        if (k == 1 && i >= seg.size - KW) continue
        val a = seg[i]
        val b = seg[if (k == 0) right(i) else i + KW]
        if (a == b || (!was[a] && !was[b])) continue
        if ((0..2).any { abs(mean[3 * a + it] - mean[3 * b + it]) >= .35 }) continue
        if (was[b]) touch[a]++
        if (was[a]) touch[b]++
      }
      for (s in 0 until n) if (touch[s] > 12 && onWall[s] > .3 && odd[s] > .8 && away[s] < .12) hang[s] = true
    }
    // another colour than the wall, lower than the eye, and no part of what hangs: goes with what stands there
    for (s in 0 until n) {
      if (odd[s] > .5 && diff[s] > 1.3 && !high[s] && !hang[s] && !lamp[s] && low[s] < .6) thing[s] = true
      if (hang[s] && away[s] < .12) thing[s] = false
    }
  }

  /**
   * What is as light as the wall and lies among things, a white shirt on a bed: its colour says bare, but the photos measured it well before the wall. Without it the bed has a hole.
   */
  private fun among(seg: IntArray, n: Int, off: FloatArray, sure: FloatArray, thing: BooleanArray) {
    val count = IntArray(n)
    val top = IntArray(n) { KH }
    val away = DoubleArray(n)
    val trust = DoubleArray(n)
    for (i in seg.indices) {
      val s = seg[i]
      count[s]++
      top[s] = min(top[s], i / KW)
      away[s] += (off[i] * (sure[i] + .02f)).toDouble()
      trust[s] += sure[i] + .02
    }
    for (round in 0 until 3) {
      val rim = IntArray(n)
      val touch = IntArray(n)
      for (i in seg.indices) for (k in 0..1) {
        if (k == 1 && i >= seg.size - KW) continue
        val a = seg[i]
        val b = seg[if (k == 0) right(i) else i + KW]
        if (a == b) continue
        rim[a]++
        rim[b]++
        if (thing[b]) touch[a]++
        if (thing[a]) touch[b]++
      }
      var more = false
      for (s in 0 until n) if (!thing[s] && count[s] > 0 && up(top[s]) < 4 && trust[s] / count[s] > .5 && away[s] / trust[s] > .15 && touch[s] > .55 * rim[s]) { thing[s] = true; more = true }
      if (!more) break
    }
  }

  /**
   * What stands reaches down over the floor. What does not hangs on its wall and stays in the wall's picture.
   * Parts with less than 2 degrees between them count as one: thin legs and the board they carry seldom touch in the picture.
   */
  private fun stands(on: ByteArray) {
    val near = on.copyOf()
    kernel(9) { k -> bytes(near) { m -> ring(m, 16) { a, o -> Imgproc.morphologyEx(a, o, Imgproc.MORPH_CLOSE, k) } } }
    val more = KW / 3 // once more behind the end: things lie across the seam
    val w = KW + more
    val (label, parts) = parts(ByteArray(w * KH) { near[it / w * KW + it % w % KW] }, w)
    val size = IntArray(parts.size)
    val foot = IntArray(parts.size)
    for (i in label.indices) {
      val c = i / w * KW + i % w % KW
      if (on[c] == 0.toByte()) continue
      size[label[i]]++
      if (floor[c] && sinE[i / w] / shell[c] < q.g + .02) foot[label[i]]++
    }
    val stay = BooleanArray(on.size)
    for (i in label.indices) if (label[i] > 0 && foot[label[i]] > 90 && size[label[i]] > 220) stay[i / w * KW + i % w % KW] = true
    for (i in on.indices) if (!stay[i]) on[i] = 0
  }

  /** Closed: a small hole of the same thing, a crumb of it left on the wall. */
  private fun close(on: ByteArray) {
    kernel(3) { k -> bytes(on) { m -> ring(m, 8) { a, o -> Imgproc.morphologyEx(a, o, Imgproc.MORPH_CLOSE, k) } } }
    val (label, size) = parts(ByteArray(on.size) { if (on[it] > 0) 0 else 1 }, KW)
    val odd = DoubleArray(size.size)
    for (i in label.indices) odd[label[i]] += q.diff[i].toDouble()
    for (i in label.indices) {
      val l = label[i]
      if (l > 0 && ((size[l] < 120 && q.diff[i] > .8f) || (size[l] < 1500 && odd[l] / size[l] > .95))) on[i] = 1
    }
    kernel(2) { k -> bytes(on) { m -> ring(m, 8) { a, o -> Imgproc.morphologyEx(a, o, Imgproc.MORPH_OPEN, k) } } }
  }

  // ---- faces.py: every patch gets a flat face: level at some height, or upright in one of twelve directions at some distance

  /** The faces that are tried: 1 / distance in a direction a = a . normal * [scale]. */
  private class Faces(g: Double, th: Double) {
    /** 0 = level, 1..12 upright */
    val kind: IntArray
    val scale: DoubleArray
    private val levels = ceil((.12 * g - (g - .02)) / -.025 - 1e-9).toInt()
    private val steps = ceil((ln(2.4 * g) - ln(.22 * g)) / .03 - 1e-9).toInt()
    val size = levels + 12 * steps
    /** first face of each kind */
    val from = IntArray(14) { if (it == 0) 0 else levels + (it - 1) * steps }
    val nx = DoubleArray(13) { if (it == 0) 0.0 else cos(th + (it - 1) * PI / 6) }
    val ny = DoubleArray(13) { if (it == 0) 0.0 else sin(th + (it - 1) * PI / 6) }
    init {
      kind = IntArray(size) { if (it < levels) 0 else 1 + (it - levels) / steps }
      scale = DoubleArray(size) { if (it < levels) 1 / (g - .02 - .025 * it) else exp(-(ln(.22 * g) + .03 * ((it - levels) % steps))) }
    }
    private val logs = DoubleArray(size) { ln(scale[it]) }

    /** a . normal */
    fun along(k: Int, ax: Double, ay: Double, az: Double) = if (k == 0) -az else ax * nx[k] + ay * ny[k]

    /** ln(1 / distance), at least ln(.001), of every face in this direction. */
    fun logs(ax: Double, ay: Double, az: Double, to: DoubleArray) {
      for (k in 0..12) {
        val c = along(k, ax, ay, az)
        if (c <= 0) to.fill(LEAST, from[k], from[k + 1]) else {
          val l = ln(c)
          for (f in from[k] until from[k + 1]) to[f] = max(l + logs[f], LEAST)
        }
      }
    }
  }

  /** The borders between patches: patch [a] < [b], its cells (those on the left or above) in [cell] from [from] on. */
  private class Borders(val a: IntArray, val b: IntArray, val from: IntArray, val cell: IntArray) {
    val size get() = a.size
    fun length(e: Int) = from[e + 1] - from[e]
  }

  private fun dirX(i: Int) = sinB[i % KW] * cosE[i / KW]
  private fun dirY(i: Int) = cosB[i % KW] * cosE[i / KW]
  private fun dirZ(i: Int) = sinE[i / KW]

  /** Null = more than 254 objects. */
  fun faces(p: Pieces): ThingsOut? {
    val on = p.thing
    val patch = patches(p)
    val n = patch.max() + 1
    val cells = IntArray(n)
    for (s in patch) if (s >= 0) cells[s]++
    check()
    val faces = Faces(-q.g, atan2(q.n[3], q.n[2]))
    val weight = DoubleArray(n) { sqrt(min(cells[it], 150).toDouble()) }
    val cost = votes(patch, cells, faces, weight)
    check()
    val borders = borders(patch)
    val stand = foot(patch, on, faces, cost)
    // the weight of a border: like colours belong to one face
    val main = main(patch, n, p.fine)
    val mean = DoubleArray(3 * n)
    for (i in patch.indices) if (patch[i] >= 0) for (k in 0..2) mean[3 * patch[i] + k] += p.colour[3 * i + k].toDouble() / cells[patch[i]]
    val length = FloatArray(borders.size) { min(borders.length(it), 40).toFloat() }
    val strong = FloatArray(borders.size) { e ->
      val a = borders.a[e]
      val b = borders.b[e]
      val c = sqrt((0..2).sumOf { (mean[3 * a + it] - mean[3 * b + it]).pow(2) })
      (length[e] * if (main[a] == main[b]) 4.0 else .25 + .75 * exp(-(c / .35).pow(2))).toFloat()
    }
    val logs = meet(borders, faces)
    check()
    val face = agree(cost, borders, logs, strong, faces.size)
    log("things: $n patches, ${borders.size} borders, ${faces.size} faces")
    check()

    val rim = rim(on)
    var group = Group(patch, n, on, faces, face, borders, rim)
    // a small piece in the air, not standing on the floor, is held by what it touches: its faces are chosen again with more weight on the touch
    val near = Array(n) { ArrayList<Int>() }
    for (e in 0 until borders.size) { near[borders.a[e]] += e; near[borders.b[e]] += e }
    for (round in 0 until 2) {
      check()
      val area = DoubleArray(n)
      val feet = BooleanArray(n)
      for (i in 0 until n) { area[group.of[i]] += group.area[i]; if (stand[i]) feet[group.of[i]] = true }
      val loose = BooleanArray(n) { area[group.of[it]] < .16 && !feet[group.of[it]] }
      val sum = FloatArray(faces.size)
      for (turn in 0 until 4) for (i in 0 until n) if (loose[i]) {
        for (l in sum.indices) sum[l] = cost[i * faces.size + l] * .4f
        for (e in near[i]) {
          val o = borders.a[e] + borders.b[e] - i
          val w = length[e] * if (loose[o]) 1f else 4f
          val r = e * faces.size
          val there = logs[r + face[o]]
          for (l in sum.indices) sum[l] += w * min(1f, abs(logs[r + l] - there) / .12f)
        }
        face[i] = sum.indices.minBy { sum[it] }
      }
      group = Group(patch, n, on, faces, face, borders, rim)
    }
    check()
    val number = ranks(group.of, n).first
    val id = IntArray(KW * KH) { if (patch[it] >= 0) number[patch[it]] + 1 else 0 }
    crumbs(id)
    seams(id, p.colour, group.near)
    check()
    settle(id, group, patch)
    val (all, count) = ranks(id, id.max() + 1)
    if (count > 255) return null.also { log("things: $count objects are too many") }
    val keep = group.wide().mapNotNull { top -> large(top, group, patch, all) }
    log("things: ${count - 1} objects, kept $keep")
    return ThingsOut(all, count - 1, group.near, keep.distinct().sorted().toIntArray())
  }

  /** Colour segments of the things, cut by a grid of 5 degrees; crumbs go to the nearest larger one. Numbered from 0, -1 = no thing. */
  private fun patches(p: Pieces): IntArray {
    val key = LongArray(KW * KH) { if (p.thing[it]) p.fine[it] * 1_000_000L + it / KW / 20 * 1000 + it % KW / 20 else -1 }
    val all = key.copyOf().also { it.sort() }
    val some = LongArray(all.size)
    var n = 0
    for (v in all) if (v >= 0 && (n == 0 || some[n - 1] != v)) some[n++] = v
    val patch = IntArray(key.size) { if (key[it] < 0) -1 else some.binarySearch(key[it], 0, n) }
    val cells = IntArray(n)
    for (s in patch) if (s >= 0) cells[s]++
    if (cells.none { it >= 14 }) return patch
    val from = Mat(KH, KW, CvType.CV_8U)
    val far = Mat()
    val label = Mat()
    val at = IntArray(KW * KH)
    try {
      from.put(0, 0, ByteArray(patch.size) { if (patch[it] >= 0 && cells[patch[it]] >= 14) 0 else 1 })
      Imgproc.distanceTransformWithLabels(from, far, label, Imgproc.DIST_L2, 5, Imgproc.DIST_LABEL_PIXEL)
      label.get(0, 0, at)
    } finally { from.release(); far.release(); label.release() }
    val own = IntArray(at.max() + 1)
    for (i in at.indices) if (patch[i] >= 0 && cells[patch[i]] >= 14) own[at[i]] = patch[i]
    for (i in at.indices) if (patch[i] >= 0) patch[i] = own[at[i]]
    val rank = ranks(IntArray(patch.size) { patch[it] + 1 }, n + 1)
    val none = patch.any { it < 0 } // then 0 is "no thing"
    return IntArray(patch.size) { rank.first[it] - if (none) 1 else 0 }
  }

  /** How badly each face fits each patch: the mean cost of the photos where the face lies. Behind the wall or under the floor costs much. */
  private fun votes(patch: IntArray, cells: IntArray, faces: Faces, weight: DoubleArray): FloatArray {
    val n = cells.size
    val from = IntArray(n + 1)
    fun asked(i: Int): Boolean {
      val s = patch[i]
      val y = i / KW
      return s >= 0 && y < 2 * NH && ((y % 2 == 0 && i % KW % 2 == 0) || cells[s] < 60)
    }
    for (i in patch.indices) if (asked(i)) from[patch[i] + 1]++
    for (s in 0 until n) from[s + 1] += from[s]
    val cell = IntArray(from[n])
    val next = from.copyOf()
    for (i in patch.indices) if (asked(i)) cell[next[patch[i]]++] = i
    val cost = FloatArray(n * faces.size)
    val nd = q.tried.size
    val r0 = q.tried[0]
    val dr = q.tried[1] - q.tried[0]
    crew.each(n) { s ->
      if (s % 32 == 0) check()
      val o = s * faces.size
      for (j in from[s] until from[s + 1]) {
        val i = cell[j]
        val ax = dirX(i); val ay = dirY(i); val az = dirZ(i)
        val g = i / KW / 2 * NW + i % KW / 2
        val much = exp(q.cor[g].toDouble())
        val wall = shell[i].toDouble()
        for (k in 0..12) {
          val c = faces.along(k, ax, ay, az)
          for (l in faces.from[k] until faces.from[k + 1]) {
            val r = c * faces.scale[l]
            if (r / wall < .93) { cost[o + l] += 2f; continue }
            val t = max((max(r, wall) * much - r0) / dr, 0.0)
            if (t > nd - 1.001) { cost[o + l] += 1.5f; continue }
            val a = t.toInt()
            val u = (t - a).toFloat()
            val v = g * nd + a
            cost[o + l] += ((q.vol[v].toInt() and 255) * (1 - u) + (q.vol[v + 1].toInt() and 255) * u) / 255f
          }
        }
      }
      val asked = max(from[s + 1] - from[s], 1)
      for (l in 0 until faces.size) cost[o + l] = (cost[o + l] / asked * weight[s] * 6).toFloat()
    }
    // an upright face seen edge-on is unlikely, a level one from below impossible
    val mid = DoubleArray(3 * n)
    for (i in patch.indices) if (patch[i] >= 0) {
      val s = 3 * patch[i]
      mid[s] += dirX(i); mid[s + 1] += dirY(i); mid[s + 2] += dirZ(i)
    }
    for (s in 0 until n) for (k in 0..12) {
      val c = abs(faces.along(k, mid[3 * s], mid[3 * s + 1], mid[3 * s + 2])) / cells[s]
      if (c < .34) for (l in faces.from[k] until faces.from[k + 1]) cost[s * faces.size + l] += (5 * ((.34 - c) / .34).pow(1.5) * weight[s]).toFloat()
    }
    return cost
  }

  /** What stands on the floor: the lowest cells of a patch over bare floor should lie there. Adds that to [cost]; returns which patches have such cells. */
  private fun foot(patch: IntArray, on: BooleanArray, faces: Faces, cost: FloatArray): BooleanArray {
    val stand = BooleanArray(cost.size / faces.size)
    val to = DoubleArray(faces.size)
    for (i in 0 until patch.size - KW) if (patch[i] >= 0 && floor[i] && !on[i + KW]) {
      stand[patch[i]] = true
      faces.logs(dirX(i), dirY(i), dirZ(i), to)
      val l = ln(shell[i])
      val o = patch[i] * faces.size
      for (f in to.indices) cost[o + f] += .25f * min((abs(to[f] - l) / .08).toFloat(), 1f)
    }
    return stand
  }

  private fun borders(patch: IntArray): Borders {
    val n = patch.max() + 1L
    val number = HashMap<Long, Int>()
    val size = Ints()
    val edge = Ints()
    val cell = Ints()
    for (k in 0..1) for (i in 0 until if (k == 0) patch.size else patch.size - KW) {
      val a = patch[i]
      val b = patch[if (k == 0) right(i) else i + KW]
      if (a == b || a < 0 || b < 0) continue
      val e = number.getOrPut(min(a, b) * n + max(a, b)) { size.add(0); size.n - 1 }
      size.a[e]++
      edge.add(e)
      cell.add(i)
    }
    val a = IntArray(size.n)
    val b = IntArray(size.n)
    for ((k, e) in number) { a[e] = (k / n).toInt(); b[e] = (k % n).toInt() }
    val from = IntArray(size.n + 1)
    for (e in 0 until size.n) from[e + 1] = from[e] + size.a[e]
    val next = from.copyOf()
    val all = IntArray(cell.n)
    for (j in 0 until cell.n) all[next[edge.a[j]]++] = cell.a[j]
    return Borders(a, b, from, all)
  }

  /** The colour segment that most of a patch has. */
  private fun main(patch: IntArray, n: Int, fine: IntArray): IntArray {
    val count = HashMap<Long, Int>()
    for (i in patch.indices) if (patch[i] >= 0) count.merge(patch[i].toLong() shl 32 or fine[i].toLong(), 1, Int::plus)
    val most = IntArray(n)
    val main = IntArray(n)
    for ((k, c) in count) {
      val s = (k shr 32).toInt()
      val f = k.toInt()
      if (c > most[s] || (c == most[s] && f < main[s])) { most[s] = c; main[s] = f }
    }
    return main
  }

  /** ln(1 / distance) of each face at the middle of each border. */
  private fun meet(b: Borders, faces: Faces): FloatArray {
    val o = FloatArray(b.size * faces.size)
    crew.each(jobs(b.size)) { j ->
      check()
      val to = DoubleArray(faces.size)
      val sum = DoubleArray(faces.size)
      for (e in j * JOB until min(b.size, (j + 1) * JOB)) {
        sum.fill(0.0)
        for (c in b.from[e] until b.from[e + 1]) {
          val i = b.cell[c]
          faces.logs(dirX(i), dirY(i), dirZ(i), to)
          for (l in to.indices) sum[l] += to[l]
        }
        for (l in to.indices) o[e * faces.size + l] = (sum[l] / b.length(e)).toFloat()
      }
    }
    return o
  }

  /**
   * Neighbours should meet at their border: min-sum messages, [ROUNDS] times. The best face of each patch.
   * A message is min over k of h[k] + w * min(1, |U[k] - U[l]| / [TAU]): with the faces in the order of U two walks do that (the slope up, the slope down).
   */
  private fun agree(cost: FloatArray, b: Borders, u: FloatArray, strong: FloatArray, faces: Int): IntArray {
    val order = ShortArray(b.size * faces)
    val step = FloatArray(b.size * faces) // how much U grows to the next one in that order, / TAU
    crew.each(jobs(b.size)) { j ->
      check()
      val key = LongArray(faces)
      for (e in j * JOB until min(b.size, (j + 1) * JOB)) {
        val r = e * faces
        for (l in 0 until faces) key[l] = ((u[r + l] + 100).toRawBits().toLong() shl 32) or l.toLong()
        key.sort()
        for (l in 0 until faces) {
          order[r + l] = key[l].toShort()
          if (l > 0) step[r + l] = (u[r + key[l].toInt()] - u[r + key[l - 1].toInt()]) / TAU
        }
      }
    }
    val said = FloatArray(2 * b.size * faces)
    val belief = cost.copyOf()
    // One border after the other, [ROUNDS] times. But borders without a common patch do not see each other: they go at the same time, with the same result
    val free = IntArray(cost.size / faces)
    val turns = ArrayList<Ints>()
    for (round in 0 until ROUNDS) for (e in 0 until b.size) {
      val t = max(free[b.a[e]], free[b.b[e]])
      free[b.a[e]] = t + 1
      free[b.b[e]] = t + 1
      if (t == turns.size) turns += Ints()
      turns[t].add(e)
    }
    for (some in turns) {
      check()
      crew.each((some.n + TOGETHER - 1) / TOGETHER) { j ->
        val h = FloatArray(faces)
        for (i in j * TOGETHER until min(some.n, (j + 1) * TOGETHER)) for (forth in booleanArrayOf(true, false)) {
          tell(some.a[i], forth, faces, b, order, step, strong, said, belief, h)
        }
      }
    }
    log("things: ${turns.size} turns of messages")
    return IntArray(cost.size / faces) { s ->
      var l = 0
      for (k in 1 until faces) if (belief[s * faces + k] < belief[s * faces + l]) l = k
      l
    }
  }

  /** One message over border [e], from its first patch to the second ([forth]) or back. */
  private fun tell(e: Int, forth: Boolean, faces: Int, b: Borders, order: ShortArray, step: FloatArray, strong: FloatArray, said: FloatArray, belief: FloatArray, h: FloatArray) {
    val from = (if (forth) b.a[e] else b.b[e]) * faces
    val to = (if (forth) b.b[e] else b.a[e]) * faces
    val here = (if (forth) 2 * e else 2 * e + 1) * faces
    val back = (if (forth) 2 * e + 1 else 2 * e) * faces
    val r = e * faces
    val w = strong[e]
    var least = Float.MAX_VALUE
    for (k in 0 until faces) {
      val l = order[r + k].toInt()
      val v = belief[from + l] - said[back + l]
      h[k] = v
      if (v < least) least = v
    }
    val cap = least + w
    var best = cap
    for (k in 0 until faces) {
      best = min(best + w * step[r + k], h[k])
      h[k] = best
    }
    best = cap
    for (k in faces - 1 downTo 0) {
      best = min(best, h[k])
      val l = order[r + k].toInt()
      val was = said[here + l]
      val v = .5f * (min(best, cap) - least) + .5f * was
      belief[to + l] += v - was
      said[here + l] = v
      best += w * step[r + k]
    }
  }

  /** The outer rim of the things. */
  private fun rim(on: BooleanArray): BooleanArray = BooleanArray(on.size) { i ->
    on[i] && !(on[right(i)] && on[left(i)] && on[(i + KW) % on.size] && on[(i - KW + on.size) % on.size])
  }

  /** Patches to objects: neighbours whose faces meet belong together. But one object has at most one large level top, and a short touch does not join. */
  private inner class Group(patch: IntArray, n: Int, on: BooleanArray, faces: Faces, face: IntArray, b: Borders, rim: BooleanArray) {
    /** SHEET: 1 / distance */
    val near = shell.copyOf()
    /** SHEET: how far each face looks towards the eye, 1 = straight at it */
    val facing = FloatArray(shell.size) { 1f }
    /** m2 of each patch */
    val area = DoubleArray(n)
    /** object of each patch: one of its patches */
    val of: IntArray
    val level = BooleanArray(n) { faces.kind[face[it]] == 0 }
    /** the level top a patch belongs to, and the size of each */
    val top: IntArray
    val topArea = DoubleArray(n)

    private val meets = HashMap<Int, HashMap<Int, FloatArray>>() // the gaps along each border, sorted
    private val round = DoubleArray(n) // length of the outline
    private val tops = Array(n) { HashSet<Int>() }
    private val parent = IntArray(n) { it }
    private val wait = PriorityQueue<Gap>()

    init {
      val one = (RAD / K) * (RAD / K)
      for (i in patch.indices) if (on[i]) {
        val f = face[patch[i]]
        val c = faces.along(faces.kind[f], dirX(i), dirY(i), dirZ(i))
        val r = max(c * faces.scale[f], shell[i].toDouble())
        near[i] = r.toFloat()
        facing[i] = max(abs(c), .15).toFloat()
        area[patch[i]] += one * cosE[i / KW] / (r * r) / max(abs(c), .15)
        if (rim[i]) round[patch[i]]++
      }
      val same = IntArray(n) { it }
      for (e in 0 until b.size) {
        val fa = face[b.a[e]]
        val fb = face[b.b[e]]
        val d = FloatArray(b.length(e)) { j ->
          val i = b.cell[b.from[e] + j]
          val x = dirX(i); val y = dirY(i); val z = dirZ(i)
          val ra = max(faces.along(faces.kind[fa], x, y, z) * faces.scale[fa], 1e-3)
          val rb = max(faces.along(faces.kind[fb], x, y, z) * faces.scale[fb], 1e-3)
          abs(ln(ra / rb)).toFloat()
        }
        d.sort()
        meets.getOrPut(b.a[e]) { HashMap() }[b.b[e]] = d
        meets.getOrPut(b.b[e]) { HashMap() }[b.a[e]] = d
        round[b.a[e]] += d.size.toDouble()
        round[b.b[e]] += d.size.toDouble()
        // level patches of one height are one top
        if (level[b.a[e]] && level[b.b[e]] && part(d, .5) < .045) same[root(same, b.a[e])] = root(same, b.b[e])
      }
      for (i in 0 until n) meets.getOrPut(i) { HashMap() }
      top = IntArray(n) { root(same, it) }
      for (i in 0 until n) if (level[i]) topArea[top[i]] += area[i]
      val first = HashMap<Int, Int>()
      for (i in 0 until n) if (level[i] && topArea[top[i]] > TOP_AREA) tops[i] += top[i]
      for (i in 0 until n) if (level[i] && topArea[top[i]] > TOP_AREA) {
        val to = first.getOrPut(top[i]) { i }
        if (to != i) merge(to, i)
      }
      for (share in doubleArrayOf(.45, .3, .2)) {
        wait.clear()
        for ((i, all) in meets) for ((j, d) in all) if (i < j) wait += Gap(part(d, .65), i, j, d.size)
        while (true) {
          val g = wait.poll() ?: break
          if (g.gap > GAP) break
          if (meets[g.a]?.get(g.b)?.size != g.length) continue
          if ((tops[g.a] + tops[g.b]).size > 1 || g.length < share * min(round[g.a], round[g.b])) continue
          merge(g.a, g.b)
        }
      }
      of = IntArray(n) { root(parent, it) }
      meets.clear()
    }

    /** The large level tops. */
    fun wide(): List<Int> = top.indices.filter { topArea[it] > TOP_AREA }

    private fun merge(a: Int, b: Int) {
      val mine = meets.getValue(a)
      round[a] += round[b] - 2 * (mine[b]?.size ?: 0)
      tops[a] += tops[b]
      for ((e, d) in meets.remove(b)!!) {
        if (e == a) continue
        val both = mine[e]?.let { sorted(it, d) } ?: d
        mine[e] = both
        val theirs = meets.getValue(e)
        theirs.remove(b)
        theirs[a] = both
        wait += Gap(part(both, .65), a, e, both.size)
      }
      mine.remove(b)
      parent[b] = a
    }
  }

  private class Gap(val gap: Double, val a: Int, val b: Int, val length: Int) : Comparable<Gap> {
    override fun compareTo(other: Gap): Int {
      val c = gap.compareTo(other.gap)
      if (c != 0) return c
      if (a != other.a) return a.compareTo(other.a)
      return if (b != other.b) b.compareTo(other.b) else length.compareTo(other.length)
    }
  }

  /** Small loose pieces join the neighbour they touch most; the smallest that touch none go. */
  private fun crumbs(id: IntArray) {
    val seen = IntArray(id.size) { -1 }
    var stamp = 0
    for (round in 0 until 3) {
      check()
      val n = id.max() + 1
      val size = IntArray(n)
      for (v in id) size[v]++
      val cells = Array(n) { if (it > 0 && size[it] in 1..159) Ints() else null }
      for (i in id.indices) cells[id[i]]?.add(i)
      for (s in 1 until n) {
        val own = cells[s] ?: continue
        val touch = IntArray(n)
        stamp++
        for (j in 0 until own.n) {
          val i = own.a[j]
          for (dy in -1..1) {
            val y = i / KW + dy
            if (y !in 0 until KH) continue
            for (dx in -1..1) {
              val c = y * KW + (i % KW + dx + KW) % KW
              if (id[c] == s || seen[c] == stamp) continue
              seen[c] = stamp
              touch[id[c]]++
            }
          }
        }
        var to = 0
        for (k in 1 until n) if (touch[k] > (if (to == 0) 0 else touch[to])) to = k
        val more = if (to == 0) 0 else touch[to]
        if (more == 0 && touch[0] == 0) continue
        if (more > .15 * max(touch[0], 1)) {
          for (j in 0 until own.n) { id[own.a[j]] = to; cells[to]?.add(own.a[j]) }
          own.n = 0
        } else if (size[s] < 40) {
          for (j in 0 until own.n) id[own.a[j]] = 0
          own.n = 0
        }
      }
    }
  }

  /**
   * One thing that fell into two. The patches end on a grid, and neighbours of one height can be measured half a hand apart: then a bed has two level tops, which [Group] never
   * joins, and from above one looks through the gap at the floor. The picture knows better: where it goes on from one into the other without an edge, nothing ends.
   * There both sides are bent until they meet, and two that have a long border of that kind become one. A short one stays open where the photos measured the step too.
   */
  private fun seams(id: IntArray, f: FloatArray, near: FloatArray) {
    val n = id.max() + 1
    val length = HashMap<Int, Int>()
    val plain = HashMap<Int, Ints>() // the cells left of or above such a border, those with the border below them from KW * KH on
    fun apart(a: Int, b: Int): Boolean {
      var s = 0f
      for (k in 0..2) s += (f[3 * a + k] - f[3 * b + k]).let { it * it }
      return s >= LIKE * LIKE
    }
    for (k in 0..1) for (i in (if (k == 0) 0 else 3 * KW) until if (k == 0) id.size else id.size - 4 * KW) {
      val j = if (k == 0) right(i) else i + KW
      if (id[i] == id[j] || id[i] == 0 || id[j] == 0) continue
      val e = min(id[i], id[j]) * n + max(id[i], id[j])
      length.merge(e, 1, Int::plus)
      // three cells to each side
      var a = i
      var b = j
      var edge = apart(a, b)
      for (step in 0..1) {
        a = if (k == 0) left(a) else a - KW
        edge = edge || apart(a, b)
        b = if (k == 0) right(b) else b + KW
        edge = edge || apart(a, b)
      }
      if (!edge) plain.getOrPut(e) { Ints() }.add(k * id.size + i)
    }
    val to = IntArray(n) { it }
    val by = FloatArray(id.size) // ln
    val far = IntArray(id.size) { BEND }
    val way = Ints()
    // measured against the flat faces a little beside such a border: right at it what was measured runs from one side into the other
    fun told(i: Int, step: Int): Float {
      var c = i
      for (k in 0 until BESIDE) c = when (step) { 1 -> right(c); -1 -> left(c); else -> if (c + step in id.indices) c + step else c }
      return ln(q.rho[min(c / KW / 2, NH - 1) * NW + c % KW / 2] / near[c])
    }
    for ((e, all) in plain) {
      if (all.n < SEAM) continue
      val gap = FloatArray(all.n)
      var sum = 0f
      var real = 0f
      for (t in 0 until all.n) {
        val i = all.a[t] % id.size
        val level = all.a[t] < id.size
        val j = if (level) right(i) else i + KW
        val g = ln(near[j] / near[i])
        gap[t] = g
        sum += abs(g)
        val d = g + told(j, if (level) 1 else KW) - told(i, if (level) -1 else -KW)
        real += if (g < 0) -d else d
      }
      val some = FloatArray(all.n) { abs(gap[it]) }.also { it.sort() }
      val one = all.n >= LONG && all.n >= .4 * length.getValue(e) && part(some, .5) < MOST / 2 && part(some, .8) < .75 * MOST
      // black before black shows no edge either. But when the photos measured that step, one thing stands before the other
      if (one) to[root(to, e % n)] = root(to, e / n) else if (real > .5 * sum) continue
      for (t in 0 until all.n) {
        val i = all.a[t] % id.size
        val j = if (all.a[t] < id.size) right(i) else i + KW
        if (abs(gap[t]) > if (one) MOST else MOST / 2) continue
        for (c in intArrayOf(i, j)) if (far[c] > 0) { far[c] = 0; by[c] = if (c == i) gap[t] / 2 else -gap[t] / 2; way.add(c) }
      }
    }
    var at = 0
    while (at < way.n) {
      val i = way.a[at++]
      if (far[i] + 1 >= BEND) continue
      for (k in 0..3) {
        val j = when (k) { 0 -> left(i); 1 -> right(i); 2 -> i - KW; else -> i + KW }
        if (j !in id.indices || id[j] != id[i] || far[j] < BEND) continue
        far[j] = far[i] + 1
        by[j] = by[i]
        way.add(j)
      }
    }
    for (q in 0 until way.n) way.a[q].let { near[it] = max(near[it] * exp(by[it] * (1 - far[it].toFloat() / BEND)), shell[it]) }
    val joined = to.indices.count { to[it] != it }
    if (way.n > 0) log("things: ${plain.values.count { it.n >= SEAM }} seams, $joined joined")
    if (joined > 0) for (i in id.indices) id[i] = root(to, id[i])
  }

  /** What is measured of each object, to decide how it is drawn: [settle]. */
  private inner class Signs(id: IntArray, n: Int, g: Group, patch: IntArray) {
    val cells = IntArray(n)
    /** cells along the outline: all; under them the bare wall, the floor, something else; beside them what is no thing and yet not bare */
    val rim = IntArray(n)
    val overWall = IntArray(n)
    val overFloor = IntArray(n)
    val under = IntArray(n)
    val odd = IntArray(n)
    /** metres over the floor of its highest part, and before its wall, in the middle */
    val high = FloatArray(n)
    val before = FloatArray(n)
    /** its level surface, m2 */
    val lying = DoubleArray(n)
    /** metres from the eye on the floor: of its foot, or of its middle where it has none */
    val away = FloatArray(n)
    /** surface of its upright faces against what an upright board facing the eye would have there: large = it runs away from the eye. And their share of all cells */
    val slant = DoubleArray(n)
    val upright = DoubleArray(n)
    /** where it lies: middle, and how wide, degrees */
    val bearing = DoubleArray(n)
    val wide = DoubleArray(n)

    init {
      for (v in id) cells[v]++
      val from = IntArray(n + 1)
      for (k in 1 until n) from[k + 1] = from[k] + cells[k]
      val next = from.copyOf()
      val cell = IntArray(from[n])
      for (i in id.indices) if (id[i] > 0) cell[next[id[i]]++] = i
      val one = (RAD / K) * (RAD / K)
      val foot = Array(n) { Ints() }
      for (i in id.indices) {
        val k = id[i]
        if (k == 0) continue
        for (s in 0..3) {
          val j = when (s) { 0 -> left(i); 1 -> right(i); 2 -> i - KW; else -> i + KW }
          if (j !in id.indices || id[j] == k) continue
          rim[k]++
          if (id[j] == 0 && q.diff[j] > 1) odd[k]++
          if (s < 3) continue
          under[k]++
          if (id[j] == 0) if (floor[j]) { overFloor[k]++; foot[k].add(i) } else overWall[k]++
        }
      }
      val area = DoubleArray(n)
      val board = DoubleArray(n)
      for (k in 1 until n) if (cells[k] > 0) {
        val m = cells[k]
        val h = FloatArray(m)
        val b = FloatArray(m)
        val a = FloatArray(m)
        var x = 0.0
        var y = 0.0
        val some = HashSet<Int>()
        for (c in 0 until m) {
          val i = cell[from[k] + c]
          val r = 1 / g.near[i].toDouble()
          h[c] = (dirZ(i) * r - q.g).toFloat()
          b[c] = (0..3).minOf { q.d[it] - (dirX(i) * q.n[2 * it] + dirY(i) * q.n[2 * it + 1]) * r }.toFloat()
          a[c] = (cosE[i / KW] * r).toFloat()
          x += sinB[i % KW]
          y += cosB[i % KW]
          some += i % KW
          val p = patch[i]
          if (p < 0) continue
          val size = one * cosE[i / KW] * r * r
          if (g.level[p]) { lying[k] += size / g.facing[i]; continue }
          board[k] += size
          area[k] += size / g.facing[i]
          upright[k] += 1.0 / m
        }
        for (v in listOf(h, b, a)) v.sort()
        high[k] = part(h, .95).toFloat()
        before[k] = part(b, .5).toFloat()
        away[k] = if (foot[k].n >= 8) part(FloatArray(foot[k].n) { val e = foot[k].a[it] / KW; (q.g * cosE[e] / sinE[e]).toFloat() }.also { it.sort() }, .5).toFloat() else part(a, .5).toFloat()
        slant[k] = area[k] / max(board[k], 1e-9)
        bearing[k] = atan2(x, y)
        wide[k] = some.size / K.toDouble()
      }
    }
  }

  /**
   * What is not known well enough is drawn calmly, not torn. What lies on a wide thing and was measured nearly there becomes one with it. What hangs on a wall, or is nearly flat
   * on the floor, stays in their pictures: there the photo is whole. And an upright thing whose faces run away from the eye was not measured but guessed (black, or thin):
   * it becomes one bent board on its foot that looks at the eye, as the photo shows it.
   */
  private fun settle(id: IntArray, g: Group, patch: IntArray) {
    val n = id.max() + 1
    pieces(id, g.near, n)
    val s = Signs(id, n, g, patch)
    val flat = BooleanArray(n)
    val board = BooleanArray(n)
    for (k in 1 until n) if (s.cells[k] > 0) {
      val wall = s.overWall[k] / max(1.0, s.under[k].toDouble())
      val foot = s.overFloor[k] / max(1.0, s.under[k].toDouble())
      val hangs = s.upright[k] > .5 && foot < .1 && s.before[k] < HANGS && s.lying[k] < DESK && (wall > .5 || s.odd[k] > .6 * s.rim[k])
      flat[k] = hangs || (s.high[k] < LIES && s.cells[k] < CRUMBS)
      board[k] = !flat[k] && s.upright[k] > .6 && s.slant[k] > RUNS && s.wide[k] < BOARD && s.high[k] > TALL
    }
    // two that touch are one: the seat and the legs of a chair. The one with more feet says where it stands, the larger one where it looks
    val touch = HashMap<Int, Int>()
    for (i in id.indices) if (board[id[i]]) for (j in intArrayOf(right(i), i + KW)) if (j in id.indices && id[j] != id[i] && board[id[j]]) touch.merge(min(id[i], id[j]) * n + max(id[i], id[j]), 1, Int::plus)
    val to = IntArray(n) { it }
    for ((e, much) in touch) {
      val a = root(to, e / n)
      val b = root(to, e % n)
      if (a == b || much < TOUCH * min(s.rim[a], s.rim[b]) || cos(s.bearing[a] - s.bearing[b]) < cos(BOARD * RAD)) continue
      val (one, two) = if (s.cells[a] >= s.cells[b]) a to b else b to a
      to[two] = one
      if (s.overFloor[two] > s.overFloor[one]) { s.away[one] = s.away[two]; s.overFloor[one] = s.overFloor[two] }
    }
    // half of how wide each board is, metres
    val half = DoubleArray(n) { .05 }
    for (i in id.indices) if (board[id[i]]) root(to, id[i]).let { k -> half[k] = max(half[k], s.away[k] * abs(tan((i % KW + .5) / K * RAD - s.bearing[k]))) }
    for (i in id.indices) {
      val k = root(to, id[i])
      if (flat[k]) { id[i] = 0; g.near[i] = shell[i] }
      else if (board[k]) {
        id[i] = k
        val a = (i % KW + .5) / K * RAD - s.bearing[k]
        val x = s.away[k] * tan(a)
        val far = (s.away[k] + ROUND * x * x / half[k]) / cos(a)
        g.near[i] = max((cosE[i / KW] / far).toFloat(), shell[i])
      }
    }
    log("things: ${flat.count { it }} stay on wall or floor, ${board.count { it }} are boards")
  }

  /** Pieces that lie on a larger thing, or in it, become part of it. */
  private fun pieces(id: IntArray, near: FloatArray, n: Int) {
    var many = 0
    for (round in 0 until 3) {
      val size = IntArray(n)
      val rim = IntArray(n)
      val foot = IntArray(n)
      val gaps = HashMap<Int, Floats>()
      for (i in id.indices) {
        val k = id[i]
        if (k == 0) continue
        size[k]++
        for (s in 0..3) {
          val j = when (s) { 0 -> left(i); 1 -> right(i); 2 -> i - KW; else -> i + KW }
          if (j !in id.indices || id[j] == k) continue
          rim[k]++
          if (id[j] == 0) { if (s == 3 && floor[j]) foot[k]++ } else gaps.getOrPut(k * n + id[j]) { Floats() }.add(ln(near[j] / near[i]))
        }
      }
      val to = IntArray(n) { it }
      val by = FloatArray(n) { 1f }
      for (k in 1 until n) {
        if (size[k] == 0 || foot[k] > .1 * rim[k]) continue
        val e = gaps.filterKeys { it / n == k && size[it % n] >= 2 * size[k] }.maxByOrNull { it.value.n } ?: continue
        val gap = part(e.value.a.copyOf(e.value.n).also { it.sort() }, .5)
        val share = e.value.n / rim[k].toDouble()
        val near = abs(gap) < ONE_GAP
        if (share < (if (near) ON else IN) || (!near && size[k] > SMALL)) continue
        to[k] = e.key % n
        if (!near) by[k] = exp(gap).toFloat()
        many++
      }
      if (to.indices.all { to[it] == it }) break
      for (i in id.indices) if (to[id[i]] != id[i]) { near[i] = max(near[i] * by[id[i]], shell[i]); id[i] = root(to, id[i]) }
    }
    if (many > 0) log("things: $many pieces joined")
  }

  private class Floats(var a: FloatArray = FloatArray(16)) {
    var n = 0
    fun add(v: Float) { if (n == a.size) a = a.copyOf(2 * n); a[n++] = v }
  }

  /** The object with this top, when it is so large and high that it must never be hidden. */
  private fun large(top: Int, g: Group, patch: IntArray, id: IntArray): Int? {
    if (g.topArea[top] <= .45) return null
    val at = patch.indices.filter { patch[it] >= 0 && g.level[patch[it]] && g.top[patch[it]] == top }
    val h = FloatArray(at.size) { (dirZ(at[it]) / g.near[at[it]]).toFloat() }.also { it.sort() }
    if (part(h, .5) <= q.g + .35) return null
    return at.groupingBy { id[it] }.eachCount().filterKeys { it > 0 }.entries.minWithOrNull(compareBy({ -it.value }, { it.key }))?.key
  }

  /** Numbers that grow in place. */
  private class Ints(var a: IntArray = IntArray(16)) {
    var n = 0
    fun add(v: Int) { if (n == a.size) a = a.copyOf(2 * n); a[n++] = v }
  }

  companion object {
    /** SHEET */
    const val KW = 1440
    const val KH = 360
    /** GRID */
    const val NW = 720
    const val NH = 172
    private const val K = 4
    private const val TOP = 18.0
    private const val RAD = PI / 180
    private const val BINS = 40
    private const val JOB = 64
    private const val CELL = (1 shl 20) - 1
    /** two patches meet when their gap, ln of the distances, is smaller */
    private const val GAP = .05
    /** a level top larger than this, m2, is one of its own */
    private const val TOP_AREA = .28
    /** a border without an edge: the colours of three cells to both sides are nearer to each other than this, in as many places as [SEAM]; from [LONG] on the two are one thing */
    private const val LIKE = .35f
    private const val SEAM = 12
    private const val LONG = 60
    /** a larger gap, ln of the distances, is none that is closed, half of it between two that stay two; and so many cells far each side is bent */
    private const val MOST = .3f
    private const val BEND = 24
    /** [pieces]: a gap, ln of the distances, that is none; the share of a piece's outline that has to touch the larger thing, and where there is a gap; and the largest such piece, cells */
    private const val ONE_GAP = .12
    private const val ON = .5
    private const val IN = .75
    private const val SMALL = 900
    /**
     * [settle]: what hangs is nearer to its wall, metres, and has less level surface, m2 (.11 at most seen; a desk with a cloth on it .39); what lies on the floor is lower and smaller, metres and cells: a bag is a thing.
     * The slant from which on an upright thing is a board, and how wide one may be, degrees
     */
    private const val HANGS = .3
    private const val DESK = .2
    private const val LIES = .2
    private const val CRUMBS = 600
    private const val RUNS = 1.65
    private const val BOARD = 40
    /** and it is higher than this, metres: what is low is seen from above anyway */
    private const val TALL = .4
    /** its sides stand back by this part of half its width: a flat one is a blade from the side */
    private const val ROUND = .4
    /** two boards whose common border is this part of the shorter outline are one */
    private const val TOUCH = .12
    /** so many cells beside a border the measured distances are asked */
    private const val BESIDE = 5
    /** ln of the distances at which a gap costs all it can */
    private const val TAU = .08f
    private const val ROUNDS = 12
    private const val TOGETHER = 16
    private val LEAST = ln(1e-3)

    private fun up(y: Int) = TOP - (y + .5) / K
    private fun right(c: Int) = if (c % KW == KW - 1) c - KW + 1 else c + 1
    private fun left(c: Int) = if (c % KW == 0) c + KW - 1 else c - 1
    private fun jobs(n: Int) = (n + JOB - 1) / JOB

    private fun root(p: IntArray, i: Int): Int {
      var x = i
      while (p[x] != x) { p[x] = p[p[x]]; x = p[x] }
      return x
    }

    /** The same numbers without gaps, 0..n-1 in the same order, and how many. All are under [most]. */
    private fun ranks(a: IntArray, most: Int): Pair<IntArray, Int> {
      val to = IntArray(most)
      for (v in a) to[v] = 1
      var n = 0
      for (v in to.indices) if (to[v] > 0) to[v] = n++
      return IntArray(a.size) { to[a[it]] } to n
    }

    /** What [share] of the sorted numbers lie under. */
    private fun part(d: FloatArray, share: Double): Double {
      val t = share * (d.size - 1)
      val i = t.toInt()
      return if (i + 1 >= d.size) d[i].toDouble() else d[i] + (t - i) * (d[i + 1] - d[i])
    }

    private fun sorted(a: FloatArray, b: FloatArray): FloatArray {
      var i = 0
      var j = 0
      return FloatArray(a.size + b.size) { if (j >= b.size || (i < a.size && a[i] <= b[j])) a[i++] else b[j++] }
    }

    /** An image operation that goes round the seam, [n] cells far. Changes [m]. */
    private inline fun ring(m: Mat, n: Int, job: (Mat, Mat) -> Unit) {
      val a = Mat()
      val b = Mat()
      try {
        Core.copyMakeBorder(m, a, 0, 0, n, n, Core.BORDER_WRAP)
        job(a, b)
        val c = b.colRange(n, n + m.cols())
        try { c.copyTo(m) } finally { c.release() }
      } finally { a.release(); b.release() }
    }

    private inline fun bytes(a: ByteArray, job: (Mat) -> Unit) {
      val m = Mat(KH, KW, CvType.CV_8U)
      try { m.put(0, 0, a); job(m); m.get(0, 0, a) } finally { m.release() }
    }

    private inline fun kernel(n: Int, job: (Mat) -> Unit) {
      val k = Mat.ones(n, n, CvType.CV_8U)
      try { job(k) } finally { k.release() }
    }

    /** What hangs together over the sides of the cells: number of each cell (0 = off), and the size of each number. */
    private fun parts(on: ByteArray, w: Int): Pair<IntArray, IntArray> {
      val m = Mat(on.size / w, w, CvType.CV_8U)
      val l = Mat()
      val label = IntArray(on.size)
      val n = try {
        m.put(0, 0, on)
        Imgproc.connectedComponents(m, l, 4, CvType.CV_32S).also { l.get(0, 0, label) }
      } finally { m.release(); l.release() }
      val size = IntArray(n)
      for (v in label) size[v]++
      return label to size
    }
  }
}
