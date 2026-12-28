package expo.modules.glint

import android.opengl.GLES30
import android.os.SystemClock
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The room as a surface (docs/ROOM3D.md, 4.1 and 4.5), made from the distance map of the picture. Everything here is measured
 * from the eye: x to the right of the start of the scan, y ahead, z up, metres. The maths is copied in tools/roommesh.py, which
 * reads the constants from this text; tools/test_roomview.py checks it on a made-up room, tools/room_bench.py on real ones.
 *
 * One draw call. In the rooms of the bench: 50,000 vertices when empty, 65,000 in a hotel room, 91,000 (150,000 triangles, 3.6 MB)
 * in a full office. Built on the worker (goal: under 500 ms), sent in slices of 256 KB, one a frame. On the A52s the version before
 * the seams, the clothes and the cloth took 212 ms for 68,658 vertices; this one has not been on a phone.
 *
 * In short: gaps in the map are filled from what is round them, soft ramps between near and far become steps, small waves are
 * smoothed, the level floor evens out the size direction by direction, and what clearly is a wall, a floor or a table top becomes
 * flat. The walls with little behind them close the room; what is seen through a window lies flat on them. Neighbouring cells are
 * joined, but not over a jump in distance: there what is near ends in a quiet side. From the eye itself there is no gap at all.
 * What no picture shows has a plain tone, taken from what was seen next to it: it is recognisable, and nothing is made up.
 */
internal class RoomShape private constructor(private val topDeg: Double, private val highDeg: Double, private val gw: Int, private val gh: Int) {
  /** 1 / metres for each cell of the grid; [near] is large where the surface is close. Rows from the top edge of the band to its lower edge. */
  private val near = FloatArray(gw * gh)
  private val nx = FloatArray(gw * gh)
  private val ny = FloatArray(gw * gh)
  private val nz = FloatArray(gw * gh)
  /** the way to each cell */
  private val dx = FloatArray(gw * gh)
  private val dy = FloatArray(gw * gh)
  private val dz = FloatArray(gw * gh)
  /** the plane a cell lies on, -1 = none */
  private val flat = IntArray(gw * gh) { -1 }
  private val planes = ArrayList<Plane>()
  /** a jump in distance to the next cell on the right, and to the next one below */
  private val jumpX = BooleanArray(gw * gh)
  private val jumpY = BooleanArray(gw * gh)
  /** how far the room goes in each direction, level metres */
  private val wall = FloatArray(gw)

  /** z of both, from the eye */
  var ground = -1.5; private set
  var ceiling = 1.1; private set
  /** the corners of the room, without what is seen far off through a door */
  val lo = DoubleArray(3)
  val hi = DoubleArray(3)
  /** how far the eye may lean, for each of [LEANS] directions */
  private val leans = DoubleArray(LEANS)

  /** the upright planes that close the room, for each of [planes] */
  private var closing = BooleanArray(0)
  /** the plan of the room: level metres to its walls, the plane there (-1 = none), and where one looks out through a door */
  private val outline = FloatArray(gw)
  private val which = IntArray(gw) { -1 }
  private var open = BooleanArray(gw)
  /** the middle of the plan, and half of its diagonal: what the camera from above goes by */
  var middleX = 0.0; private set
  var middleY = 0.0; private set
  var round = 1.0; private set
  /** z where the walls are cut from above */
  var cut = 1.0; private set
  /** 1 = the picture on a wall, floor or ceiling; [THING] = on something that is also seen from behind, in a quiet tone */
  private val part = FloatArray(gw * gh) { 1f }
  /** red, green, blue (0..1), and in the last one how much light is left there, seen from above */
  private val tone = Array(4) { FloatArray(gw * gh) }
  /** the picture's own colour at each cell, softened, for the sides of things */
  private val own = Array(3) { FloatArray(gw * gh) }
  private val wallTone = Array(3) { FloatArray(gw) }
  private val topTone = FloatArray(3)
  /** the floor from above, [PLAN] x [PLAN]: its colours, and how close things stand */
  private val low = Array(4) { FloatArray(PLAN * PLAN) }
  private var boxX = 0.0
  private var boxY = 0.0
  private var boxW = 1.0
  private var boxH = 1.0

  /** For the graphics chip: x, y, z (float), the normal and the kind (4 signed bytes), tone and light (4 bytes). See [MESH_VERT]. */
  lateinit var vertices: ByteBuffer; private set
  lateinit var indices: ByteBuffer; private set
  var vertexCount = 0; private set
  var indexCount = 0; private set

  /** Points towards the eye; [far] = metres from the eye. */
  private class Plane(val x: Float, val y: Float, val z: Float, val far: Float)

  // ---------------------------------------------------------------- asking

  /** Metres to the surface in a direction, degrees. Over a jump the nearer cell counts, so nothing hangs in between. */
  fun far(rel: Double, elevation: Double): Double {
    val e = Math.toRadians(elevation)
    val row = (topDeg - elevation) / highDeg * (gh - 1)
    val col = (rel / 360 - floor(rel / 360)) * gw - 0.5
    val i = floor(col).toInt()
    val f = (col - i).toFloat()
    if (row < 0 || row > gh - 1) { // no picture there: the shell
      val out = wall[Math.floorMod(if (f < 0.5f) i else i + 1, gw)].toDouble()
      val side = out / max(cos(e), 1e-3)
      val s = sin(e)
      return min(side, if (s < 0) ground / min(s, -1e-6) else ceiling / max(s, 1e-6))
    }
    val j = min(row.toInt(), gh - 2)
    val g = (row - j).toFloat()
    val i0 = Math.floorMod(i, gw)
    val i1 = Math.floorMod(i + 1, gw)
    val a = near[j * gw + i0]
    val b = near[j * gw + i1]
    val c = near[(j + 1) * gw + i0]
    val d = near[(j + 1) * gw + i1]
    if (jumpX[j * gw + i0] || jumpX[(j + 1) * gw + i0] || jumpY[j * gw + i0] || jumpY[j * gw + i1]) {
      return 1.0 / near[(if (g < 0.5f) j else j + 1) * gw + if (f < 0.5f) i0 else i1]
    }
    return 1.0 / ((a * (1 - f) + b * f) * (1 - g) + (c * (1 - f) + d * f) * g)
  }

  /** The place of a mark: the middle one of the 5 x 5 cells round its direction. */
  fun place(rel: Double, elevation: Double): DoubleArray {
    val row = ((topDeg - elevation) / highDeg * (gh - 1))
    val r = if (row < 0 || row > gh - 1) far(rel, elevation) else {
      val j = row.roundToInt()
      val i = ((rel / 360 - floor(rel / 360)) * gw).toInt()
      val v = FloatArray(25) { k -> near[(j + k / 5 - 2).coerceIn(0, gh - 1) * gw + Math.floorMod(i + k % 5 - 2, gw)] }
      v.sort()
      1.0 / v[12]
    }
    return unit(rel, elevation).also { for (k in 0..2) it[k] *= r }
  }

  /** How far [p] is behind the surface as seen from the eye; below 0 = in front of it. */
  private fun behind(p: DoubleArray): Double {
    val level = hypot(p[0], p[1])
    return hypot(level, p[2]) - far(Math.toDegrees(atan2(p[0], p[1])), Math.toDegrees(atan2(p[2], level)))
  }

  /** Where a look from [from] along [way] (length 1) meets the surface. Null = nowhere. */
  fun hit(from: DoubleArray, way: DoubleArray): DoubleArray? {
    val p = DoubleArray(3)
    fun at(t: Double): Double { for (k in 0..2) p[k] = from[k] + way[k] * t; return behind(p) }
    var was = 0.0
    var t = 0.0
    var gap = at(0.0)
    if (gap >= 0) return null
    for (n in 0 until HIT_STEPS) {
      was = t
      t += max(0.03, -0.5 * gap)
      gap = at(t)
      if (gap >= 0) {
        var a = was
        var b = t
        repeat(12) { val m = (a + b) / 2; if (at(m) >= 0) b = m else a = m }
        at(b)
        return p
      }
    }
    return null
  }

  /**
   * Is something in front of the mark at [mark], seen from [from]? On the way to us a look leaves the solid part of the room
   * through a surface that is drawn; through a cut, or from the back of a wall that is left out, nothing is in the way. Above
   * [top] nothing is drawn.
   */
  fun hides(mark: DoubleArray, from: DoubleArray, top: Double = 1e3): Boolean {
    val way = DoubleArray(3) { from[it] - mark[it] }
    val long = sqrt(way[0] * way[0] + way[1] * way[1] + way[2] * way[2])
    if (long < 0.2) return false
    val step = HIDE_STEP / long
    var was = -1.0
    var deep = 0.0 // how far inside the solid part we have been since we went in
    var t = 0.12 / long
    val p = DoubleArray(3)
    while (t < 1) {
      for (k in 0..2) p[k] = mark[k] + way[k] * t
      // Outside the room there is nothing more to meet
      if (abs(p[0]) > hi[0] - lo[0] + 2 || abs(p[1]) > hi[1] - lo[1] + 2) return false
      if (p[2] > top) { was = -1.0; deep = 0.0; t += step; continue }
      val gap = behind(p)
      if (gap > 0) {
        // into a thing from behind: its back is drawn too
        if (was <= 0 && was > -4 * HIDE_STEP && gap < 4 * HIDE_STEP && part[cellAt(p)] < 0.92f) return true
        deep = max(deep, gap)
      } else {
        if (deep > HIDE_LEAST && was < 4 * HIDE_STEP && -gap < 4 * HIDE_STEP) return true
        deep = 0.0
      }
      was = gap
      t += step
    }
    return false
  }

  /** z the camera from above looks at, over the middle of the plan. */
  val aim get() = ground + AIM * (cut - ground)

  /** What the plan of the room covers, seen from above at a distance: left, right, down and up, for a focal length of 1. */
  fun frame(yaw: Double, pitch: Double, d: Double): DoubleArray {
    val a = Math.toRadians(yaw)
    val b = Math.toRadians(pitch)
    val out = doubleArrayOf(1e9, -1e9, 1e9, -1e9)
    for (i in 0 until gw step 4) {
      val t = (i + 0.5) * 2 * Math.PI / gw
      val x = sin(t) * outline[i] - middleX
      val y = cos(t) * outline[i] - middleY
      val right = x * cos(a) - y * sin(a)
      val ahead = x * sin(a) + y * cos(a)
      for (n in 0..1) {
        val z = (if (n == 0) ground else cut) - aim
        val far = max(0.1, d + ahead * cos(b) - z * sin(b))
        val u = right / far
        val v = (ahead * sin(b) + z * cos(b)) / far
        out[0] = min(out[0], u); out[1] = max(out[1], u); out[2] = min(out[2], v); out[3] = max(out[3], v)
      }
    }
    return out
  }

  /** How far the camera stands back so that the room fills the width as it opens, and hardly more when it is turned. */
  fun fit(yaw: Double, pitch: Double): Double {
    var near = 0.05 * round
    var far = 1.2 * round
    repeat(16) {
      val m = (near + far) / 2
      val fits = (0 until 12).all { k ->
        val b = frame(yaw + k * 15, pitch, 15.2 * m * CLOSE)
        2 * max(-b[0], b[1]) * 880 / 393 <= if (k == 0) FILL else FILL_TURNED
      }
      if (fits) far = m else near = m
    }
    return far
  }

  private fun cellAt(p: DoubleArray): Int {
    val e = Math.toDegrees(atan2(p[2], hypot(p[0], p[1])))
    val j = ((topDeg - e) / highDeg * (gh - 1)).roundToInt().coerceIn(0, gh - 1)
    val rel = Math.toDegrees(atan2(p[0], p[1])) / 360
    return j * gw + ((rel - floor(rel)) * gw).toInt().coerceIn(0, gw - 1)
  }

  /** The wall at [mark] looks away from [from], so from above it is left out. Things are not: they have a back. */
  fun turnedAway(mark: DoubleArray, from: DoubleArray): Boolean {
    val k = cellAt(mark)
    return part[k] > 0.92f && nx[k] * (from[0] - mark[0]) + ny[k] * (from[1] - mark[1]) + nz[k] * (from[2] - mark[2]) < 0
  }

  /**
   * Where the eye is when it looks at ([yaw], [tilt]), degrees: a little ahead of the place the picture was made from, as a phone
   * at the end of an arm. Turning then moves near things past far ones. What is in the middle stays in the middle, and the eye
   * stands still when the look does.
   */
  fun lean(yaw: Double, tilt: Double): DoubleArray {
    val x = (yaw / 360 - floor(yaw / 360)) * LEANS - 0.5
    val i = floor(x).toInt()
    val f = x - i
    val s = f * f * (3 - 2 * f)
    val by = leans[Math.floorMod(i, LEANS)] * (1 - s) + leans[Math.floorMod(i + 1, LEANS)] * s
    return unit(yaw, tilt).also { for (k in 0..2) it[k] *= by }
  }

  // ---------------------------------------------------------------- making it (worker)

  private fun build(d: RoomDepth, picture: Picture) {
    val w = d.w
    val h = d.h
    val soft = FloatArray(w * h) { k -> val mm = d.mm[k].toInt() and 0xFFFF; if (mm in MM_LEAST..MM_MOST) 1000f / mm else 0f }
    if (soft.count { it > 0f } < KNOWN_LEAST * soft.size) error("too little is known")
    fill(soft, w, h)
    join(soft, w, h, picture)
    val full = smooth(sharpen(soft, w, h), w, h)
    for (j in 0 until gh) {
      val e = Math.toRadians(topDeg - j * highDeg / (gh - 1))
      val y = min(j * h / (gh - 1), h - 1)
      for (i in 0 until gw) {
        val a = (i + 0.5) * 2 * Math.PI / gw
        val k = j * gw + i
        dx[k] = (sin(a) * cos(e)).toFloat()
        dy[k] = (cos(a) * cos(e)).toFloat()
        dz[k] = sin(e).toFloat()
        near[k] = full[y * w + ((i + 0.5) * w / gw).toInt()]
      }
    }
    calm()
    normals()
    even(if (d.by == "floor") d.floor.toDouble() else null)
    normals()
    findPlanes()
    snap()
    close(d.ceil?.toDouble())
    plan()
    shutWindows()
    hang()
    normals()
    findJumps()
    if (layIslands()) {
      normals()
      findJumps()
    }
    colour(picture)
    clearance()
    weave(soft, w, h)
  }

  /** The cell [r] rows down and [c] columns on: round from left to right, the last row goes on. */
  private fun at(j: Int, i: Int) = j.coerceIn(0, gh - 1) * gw + Math.floorMod(i, gw)

  /**
   * Where two views of the depth model meet, the wall steps along a line that is exactly upright, and the picture knows of no edge
   * there. Such a step is spread over the directions on both sides, row by row: the lower part of the room often fits as it is.
   */
  private fun join(q: FloatArray, w: Int, h: Int, p: Picture) {
    val l = FloatArray(w * h) { ln(q[it]) }
    val step = FloatArray(w * h) { k ->
      val row = k - k % w
      val i = k % w
      val a = l[row + Math.floorMod(i - 1, w)]
      val b = l[row + Math.floorMod(i + 2, w)]
      b - a - ((a - l[row + Math.floorMod(i - 4, w)]) + (l[row + Math.floorMod(i + 5, w)] - b)) / 2
    }
    val much = IntArray(w)
    val weight = FloatArray(w)
    val side = FloatArray(w)
    for (i in 0 until w) {
      var more = 0
      for (j in 0 until h) { val d = step[j * w + i]; if (d > SEAM) more++ else if (d < -SEAM) more-- }
      side[i] = if (more > 0) 1f else if (more < 0) -1f else 0f
      for (j in 0 until h) { val d = step[j * w + i] * side[i]; if (d > SEAM) { much[i]++; weight[i] += d } }
    }
    val found = ArrayList<Int>()
    for (i in 0 until w) {
      if (much[i] == 0 || much[i] < SEAM_TALL * h) continue
      if ((-8..8).any { weight[Math.floorMod(i + it, w)] > weight[i] }) continue
      if (found.any { abs(Math.floorMod(i - it + w / 2, w) - w / 2) <= 8 }) continue
      val x0 = Math.floorMod(i - 4, w) * p.w / w
      val x1 = Math.floorMod(i + 5, w) * p.w / w
      val off = FloatArray(much[i])
      val size = FloatArray(much[i])
      var n = 0
      for (j in 0 until h) {
        if (step[j * w + i] * side[i] <= SEAM) continue
        size[n] = step[j * w + i] * side[i]
        val y = j * p.h / h
        var d = 0f
        for (c in 0..2) d += abs(p.colour(x0, y, c) - p.colour(x1, y, c))
        off[n++] = d / 3
      }
      size.sort()
      if (size[n / 2] < SEAM_LEAST || size[n * 9 / 10] - size[n / 10] > SEAM_EVEN) continue // the side of a thing: its step changes from row to row
      off.sort()
      if (off[n / 2] < SEAM_PLAIN) found.add(i)
    }
    if (found.isEmpty()) return
    val wide = (SEAM_WIDE * w / 360).toInt()
    val move = FloatArray(w * h)
    for (c in found) {
      var d = FloatArray(h) { step[it * w + c] }
      repeat(3) {
        val was = d
        d = FloatArray(h) { j -> var sum = 0f; for (o in -3..3) sum += was[(j + o).coerceIn(0, h - 1)]; sum / 7 }
      }
      for (j in 0 until h) for (k in 0 until wide) {
        val by = d[j] / 2 * (1 - k / wide.toFloat())
        move[j * w + Math.floorMod(c - k, w)] += by
        move[j * w + Math.floorMod(c + 1 + k, w)] -= by
      }
    }
    for (k in l.indices) l[k] += move[k]
    for (c in found) for (j in 0 until h) {
      val a = l[j * w + Math.floorMod(c - 1, w)]
      val b = l[j * w + Math.floorMod(c + 2, w)]
      l[j * w + c] = (2 * a + b) / 3
      l[j * w + (c + 1) % w] = (a + 2 * b) / 3
    }
    for (k in l.indices) q[k] = exp(l[k])
    Log.i(TAG, "${found.size} seams in the distances")
  }

  /** Clothes on hooks, a bag, a shelf: what has the wall itself right below it is put onto the wall. */
  private fun hang() {
    for (i in 0 until gw) {
      if (open[i]) continue
      var last = -1 // the last row, from below, where the wall was seen
      for (j in gh - 1 downTo 0) {
        val k = j * gw + i
        val level = sqrt(1 - dz[k] * dz[k])
        val gap = outline[i] - level / near[k]
        if (gap < HANG_WALL) last = j
        else if (gap < HANG && dz[k] / near[k] > HANG_LOW && last > 0 && last - j <= 4 && dz[k] / level * outline[i] < ceiling - 0.05) { // the ceiling at a wall is no shelf
          near[k] = level / outline[i]
          last = j
        }
      }
    }
  }

  /** A small piece that is cut off all round hangs in the air: it moves along the look until it touches what is next to it. */
  private fun layIslands(): Boolean {
    val up = IntArray(gw * gh) { it }
    fun top(k: Int): Int {
      var x = k
      while (up[x] != x) { up[x] = up[up[x]]; x = up[x] }
      return x
    }
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      if (!jumpX[k]) up[top(k)] = top(at(j, i + 1))
      if (j < gh - 1 && !jumpY[k]) up[top(k)] = top(k + gw)
    }
    val size = IntArray(up.size)
    for (k in up.indices) size[top(k)]++
    if (size.none { it in 1 until ISLAND }) return false
    val steps = HashMap<Int, ArrayList<Float>>()
    fun look(k: Int, o: Int) {
      if (size[top(k)] < ISLAND && size[top(o)] >= ISLAND) steps.getOrPut(top(k)) { ArrayList() }.add(ln(near[o]) - ln(near[k]))
    }
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      if (jumpX[k]) { look(k, at(j, i + 1)); look(at(j, i + 1), k) }
      if (j < gh - 1 && jumpY[k]) { look(k, k + gw); look(k + gw, k) }
    }
    // to the nearer side
    val by = steps.mapValues { (_, v) -> v.sortBy { abs(it) }; exp(v[v.size / 4]) }
    for (k in near.indices) by[top(k)]?.let { near[k] *= it }
    return true
  }

  /** The middle one of 3 x 3: single wrong cells go. */
  private fun calm() {
    val q = near.copyOf()
    val v = FloatArray(9)
    for (j in 0 until gh) for (i in 0 until gw) {
      var n = 0
      for (y in -1..1) for (x in -1..1) v[n++] = q[at(j + y, i + x)]
      v.sort()
      near[j * gw + i] = v[4]
    }
  }

  /** The mean of [k] directions to each side, all the way round. */
  private fun around(v: DoubleArray, k: Int): DoubleArray {
    val n = v.size
    var s = 0.0
    for (o in -k..k) s += v[Math.floorMod(o, n)]
    return DoubleArray(n) { i ->
      val mean = s / (2 * k + 1)
      s += v[Math.floorMod(i + k + 1, n)] - v[Math.floorMod(i - k, n)]
      mean
    }
  }

  /** The floor is level, so it shows where the map is too large or too small: that is evened out, direction by direction. */
  private fun even(known: Double?) {
    val z = FloatArray(gw * gh) { dz[it] / near[it] }
    val on = BooleanArray(gw * gh) { nz[it] > 0.8f && z[it] < -0.9f && dz[it] < -0.2f }
    if (on.count { it } < 200) return
    var base = -1.5
    if (known != null) base = known else {
      val hist = DoubleArray(60)
      for (k in z.indices) if (on[k] && z[k] > -2.4f) hist[((z[k] + 2.4) / 0.025).toInt().coerceIn(0, 59)] += 1.0 / (near[k] * near[k])
      var best = -1.0
      for (b in 0 until 60) {
        var s = 0.0
        for (o in max(0, b - 2)..min(59, b + 2)) s += hist[o]
        if (s > best) { best = s; base = -2.4 + (b + 0.5) * 0.025 }
      }
    }
    var w = DoubleArray(gw)
    var s = DoubleArray(gw)
    val v = DoubleArray(gh)
    for (i in 0 until gw) {
      var n = 0
      for (j in 0 until gh) {
        val k = j * gw + i
        val part = z[k] / base
        if (on[k] && abs(part - 1) < 0.16) v[n++] = part
      }
      if (n < 4) continue
      v.sort(0, n)
      w[i] = min(n, 20).toDouble()
      s[i] = ln(v[n / 2])
    }
    val k = (gw * 0.03).toInt()
    repeat(3) {
      val sum = around(DoubleArray(gw) { w[it] * s[it] }, k)
      w = around(w, k)
      s = DoubleArray(gw) { sum[it] / max(w[it], 1e-9) }
    }
    for (i in 0 until gw) {
      val by = exp(s[i] * w[i] / (w[i] + 1.5)).toFloat()
      for (j in 0 until gh) near[j * gw + i] *= by
    }
  }

  /** Facing the eye. Where one side lies over a jump only the other one counts. */
  private fun normals() {
    val a = FloatArray(3)
    val b = FloatArray(3)
    fun along(k: Int, one: Int, two: Int, out: FloatArray) {
      val q = near[k]
      val p = if (abs(near[one] - q) < STEEP * q) one else k
      val m = if (abs(near[two] - q) < STEEP * q) two else k
      out[0] = dx[p] / near[p] - dx[m] / near[m]
      out[1] = dy[p] / near[p] - dy[m] / near[m]
      out[2] = dz[p] / near[p] - dz[m] / near[m]
    }
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      along(k, at(j, i + SPAN), at(j, i - SPAN), a)
      along(k, at(j + SPAN, i), at(j - SPAN, i), b)
      var x = a[1] * b[2] - a[2] * b[1]
      var y = a[2] * b[0] - a[0] * b[2]
      var z = a[0] * b[1] - a[1] * b[0]
      val l = sqrt(x * x + y * y + z * z)
      if (l > 1e-9f) { x /= l; y /= l; z /= l } else { x = -dx[k]; y = -dy[k]; z = -dz[k] }
      if (x * dx[k] + y * dy[k] + z * dz[k] > 0) { x = -x; y = -y; z = -z }
      nx[k] = x; ny[k] = y; nz[k] = z
    }
  }

  /** What is clearly flat and large: level ones (floor, table, bed, ceiling), then upright ones (walls, doors, cupboards). */
  private fun findPlanes() {
    val area = FloatArray(gw * gh)
    val cell = (2 * Math.PI / gw * Math.toRadians(highDeg) / (gh - 1)).toFloat()
    for (k in area.indices) {
      val level = sqrt(max(0f, 1 - dz[k] * dz[k]))
      val slant = max(0.2f, -(nx[k] * dx[k] + ny[k] * dy[k] + nz[k] * dz[k]))
      area[k] = cell * level / (near[k] * near[k]) / slant
    }
    for (up in intArrayOf(1, -1)) {
      val hist = DoubleArray(100)
      for (k in area.indices) {
        val z = dz[k] / near[k]
        if (nz[k] * up > 0.85f && z * up < -0.35f) {
          val b = (-z * up / 0.04f).toInt()
          if (b < 100) hist[b] += area[k].toDouble()
        }
      }
      val sum = DoubleArray(100) { k -> hist[k] + (if (k > 0) hist[k - 1] else 0.0) + if (k < 99) hist[k + 1] else 0.0 }
      while (planes.size < 24) {
        val k = sum.indices.maxByOrNull { sum[it] } ?: break
        if (sum[k] < LEVEL_AREA) break
        var s = 0.0
        for (b in max(0, k - 1)..min(99, k + 1)) s += hist[b] * (b + 0.5) * 0.04
        planes.add(Plane(0f, 0f, up.toFloat(), (s / sum[k]).toFloat()))
        for (b in max(0, k - 4)..min(99, k + 4)) sum[b] = 0.0
      }
    }
    // Upright: every second cell votes for the direction and the distance of the wall it could be on
    val free = ArrayList<Int>()
    for (j in 0 until gh step 2) for (i in 0 until gw step 2) if (abs(nz[j * gw + i]) < 0.4f) free.add(j * gw + i)
    var cells = free.toIntArray()
    val sines = DoubleArray(TURNS) { sin(2 * Math.PI * it / TURNS) }
    val cosines = DoubleArray(TURNS) { cos(2 * Math.PI * it / TURNS) }
    var axis = Double.NaN
    for (round in 0 until MOST_WALLS) {
      if (cells.size < 15) break
      val votes = DoubleArray(TURNS * DISTANCES)
      for (k in cells) {
        val b = (atan2(-nx[k], -ny[k]) * TURNS / (2 * Math.PI)).roundToInt()
        val x = dx[k] / near[k]
        val y = dy[k] / near[k]
        for (s in -4..4) {
          val t = Math.floorMod(b + s, TURNS)
          val far = x * sines[t] + y * cosines[t]
          if (far > 0.2 && far < 9.9) votes[t * DISTANCES + (far / 0.05).toInt()] += 4.0 * area[k]
        }
      }
      var best = 0.0
      var at = -1
      for (t in 0 until TURNS) for (d in 1 until DISTANCES - 1) {
        val k = t * DISTANCES + d
        val v = votes[k - 1] + votes[k] + votes[k + 1]
        if (v > best) { best = v; at = k }
      }
      if (best < WALL_AREA) break
      var turn = 2 * Math.PI * (at / DISTANCES) / TURNS
      var far = (at % DISTANCES + 0.5) * 0.05
      var on = IntArray(0)
      for (again in 0 until 4) {
        val ux = sin(turn)
        val uy = cos(turn)
        val found = cells.filter { k ->
          abs((dx[k] * ux + dy[k] * uy) / near[k] - far) < 0.05 + 0.04 / near[k] && -(nx[k] * ux + ny[k] * uy) > 0.85
        }.toIntArray()
        if (found.size < 8) break
        on = found
        var xx = 1e-9; var xy = 0.0; var yy = 1e-9; var x1 = 0.0; var y1 = 0.0
        for (k in on) {
          val x = (dx[k] / near[k]).toDouble()
          val y = (dy[k] / near[k]).toDouble()
          val a = area[k].toDouble()
          xx += a * x * x; xy += a * x * y; yy += a * y * y; x1 += a * x; y1 += a * y
        }
        val det = xx * yy - xy * xy
        if (abs(det) < 1e-9) break
        val gx = (x1 * yy - y1 * xy) / det
        val gy = (y1 * xx - x1 * xy) / det
        far = 1 / max(hypot(gx, gy), 1e-3)
        turn = atan2(gx, gy)
      }
      // Rooms are square: what is nearly at a right angle to the largest wall is made so
      if (axis.isNaN()) axis = turn
      val quarter = Math.PI / 2
      val off = Math.floorMod(((turn - axis + quarter / 2) * 1e6).toLong(), (quarter * 1e6).toLong()) / 1e6 - quarter / 2
      if (abs(off) < SQUARE) turn -= off
      val ux = sin(turn)
      val uy = cos(turn)
      if (on.isNotEmpty()) {
        var s = 0.0
        var n = 0.0
        for (k in on) { s += area[k] * (dx[k] * ux + dy[k] * uy) / near[k]; n += area[k] }
        far = s / n
      }
      if (far > 0.2) planes.add(Plane(-ux.toFloat(), -uy.toFloat(), 0f, far.toFloat()))
      val left = cells.filter { k ->
        !(abs((dx[k] * ux + dy[k] * uy) / near[k] - far) < 0.08 + 0.06 / near[k] && -(nx[k] * ux + ny[k] * uy) > 0.8)
      }.toIntArray()
      if (left.size == cells.size) break // it would be found again and again
      cells = left
    }
  }

  /** Metres to a plane along the way to cell [k]. */
  private fun reach(p: Plane, k: Int): Float {
    val c = -(dx[k] * p.x + dy[k] * p.y + dz[k] * p.z)
    return if (c > 0.05f) p.far / c else 1000f
  }

  /** How badly cell [k] fits a plane: 1 = at the limit. */
  private fun miss(p: Plane, k: Int): Float {
    val r = 1 / near[k]
    return abs(reach(p, k) - r) / (SNAP + SNAP_FAR * r)
  }

  /** Cells close to a plane move onto it, along the way to the eye: the picture stays as it is. */
  private fun snap() {
    val best = FloatArray(gw * gh) { 9f }
    for ((n, p) in planes.withIndex()) for (k in best.indices) {
      if (nx[k] * p.x + ny[k] * p.y + nz[k] * p.z <= 0.8f) continue
      val m = miss(p, k)
      if (m < min(best[k], 1f)) { best[k] = m; flat[k] = n }
    }
    // In a corner the normal says nothing, but the neighbours know
    repeat(4) {
      val was = flat.copyOf()
      for (j in 0 until gh) for (i in 0 until gw) {
        val k = j * gw + i
        if (was[k] >= 0) continue
        for (o in intArrayOf(at(j, i + 1), at(j, i - 1), at(j + 1, i), at(j - 1, i))) {
          val n = was[o]
          if (n < 0) continue
          val m = miss(planes[n], k)
          if (m < min(best[k], 0.8f)) { best[k] = m; flat[k] = n }
        }
      }
    }
    for (k in best.indices) if (flat[k] >= 0) {
      val part = ((1 - best[k]) * SNAP_SOFT).coerceIn(0f, 1f)
      near[k] += (1 / reach(planes[flat[k]], k) - near[k]) * part
    }
  }

  /** Floor, ceiling and the outline of the room; nothing is left outside of them. */
  private fun close(known: Double?) {
    val z = FloatArray(gw * gh) { dz[it] / near[it] }
    z.sort()
    var low = z[(z.size * 0.01).toInt()].toDouble()
    var high = Double.NaN
    for (p in planes) if (p.z > 0.5f) low = min(low, -p.far.toDouble())
    // the lowest level that is about there
    planes.filter { it.z > 0.5f && abs(-it.far - low) < 0.25 }.maxOfOrNull { it.far }?.let { low = -it.toDouble() }
    if (known != null) high = known else for (p in planes) {
      if (p.z < -0.5f) high = if (high.isNaN()) p.far.toDouble() else max(high, p.far.toDouble())
    }
    if (high.isNaN()) high = z[(z.size * 0.995).toInt()].toDouble()
    ground = low.coerceIn(-2.2, -0.9)
    ceiling = high.coerceIn(0.5, 3.5)
    val level = FloatArray(gh) { cos(Math.toRadians(topDeg - it * highDeg / (gh - 1))).toFloat() }
    val out = FloatArray(gw) { i ->
      val column = FloatArray(gh) { j -> level[j] / near[j * gw + i] }
      column.sort()
      column[gh - 3] // not the largest: that can be one bad cell
    }
    for (i in 0 until gw) {
      val v = FloatArray(7) { out[Math.floorMod(i + it - 3, gw)] }
      v.sort()
      wall[i] = v[3]
    }
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      val s = dz[k]
      val end = if (s < 0) ground.toFloat() / min(s, -1e-6f) else ceiling.toFloat() / max(s, 1e-6f)
      near[k] = 1 / min(1 / near[k], min(wall[i] / level[j], end))
    }
    lo[2] = ground
    hi[2] = ceiling
  }

  /** The walls that close the room, its outline and its middle, and how high it is cut from above. */
  private fun plan() {
    val level = FloatArray(gh) { cos(Math.toRadians(topDeg - it * highDeg / (gh - 1))).toFloat() }
    val sines = DoubleArray(gw) { sin((it + 0.5) * 2 * Math.PI / gw) }
    val cosines = DoubleArray(gw) { cos((it + 0.5) * 2 * Math.PI / gw) }
    closing = BooleanArray(planes.size)
    val reach = DoubleArray(gw) { 1e3 }
    val rest = ArrayList<Int>()
    fun farOf(p: Plane, i: Int): Double {
      val c = -(sines[i] * p.x + cosines[i] * p.y)
      return if (c > 0.05) p.far / c else 1e3
    }
    var axis = Double.NaN
    for ((n, p) in planes.withIndex()) {
      if (p.z != 0f) continue
      // A wall has little behind it: a door, a window. What stands in the room has a lot
      var on = 0.0
      var behind = 0.0
      for (j in 0 until gh) for (i in 0 until gw) {
        val k = j * gw + i
        if (flat[k] == n) on += level[j]
        val out = -(dx[k] * p.x + dy[k] * p.y) / near[k]
        if (out > p.far + 0.3f && dz[k] / near[k] > -0.9f) behind += level[j]
      }
      if (behind >= WALL_BEHIND * on) { rest.add(n); continue }
      closing[n] = true
      if (axis.isNaN()) axis = atan2(-p.x.toDouble(), -p.y.toDouble())
      for (i in 0 until gw) {
        val far = farOf(p, i)
        if (far < reach[i]) { reach[i] = far; which[i] = n }
      }
    }
    // A wall that is mostly glass or mirror: it is there at both of its ends, and what is seen in it is deeper than any alcove
    for (n in rest) {
      val p = planes[n]
      var t0 = 1e9; var t1 = -1e9 // along the wall, between the walls next to it
      var h0 = 1e9; var h1 = -1e9 // and where it was really seen
      var past = 0
      var deep = 0
      for (i in 0 until gw) {
        val far = farOf(p, i)
        if (far >= reach[i]) continue
        val t = far * (sines[i] * p.y - cosines[i] * p.x)
        t0 = min(t0, t); t1 = max(t1, t)
        var held = 0
        for (j in 0 until gh) {
          val k = j * gw + i
          if (flat[k] == n && dz[k] / near[k] > -0.3f) held++
          val out = -(dx[k] * p.x + dy[k] * p.y) / near[k] - p.far
          if (out > 0.3f) past++
          if (out > ALCOVE) deep++
        }
        if (held >= 2) { h0 = min(h0, t); h1 = max(h1, t) }
      }
      if (h0 > h1 || h0 > t0 + WALL_END || h1 < t1 - WALL_END || deep <= 0.3 * past) continue
      closing[n] = true
      if (axis.isNaN()) axis = atan2(-p.x.toDouble(), -p.y.toDouble())
      for (i in 0 until gw) {
        val far = farOf(p, i)
        if (far < reach[i]) { reach[i] = far; which[i] = n }
      }
    }
    // Where a part of the room is behind such a wall, it closes nothing
    val room = alcoves(sines, cosines)
    if (room.any { it >= 0 }) {
      reach.fill(1e3)
      which.fill(-1)
      for ((n, p) in planes.withIndex()) {
        if (!closing[n]) continue
        for (i in 0 until gw) {
          val far = if (room[i] == n) 1e3 else farOf(p, i)
          if (far < reach[i]) { reach[i] = far; which[i] = n }
        }
      }
    }
    val line = DoubleArray(gw) { min(reach[it], wall[it].toDouble()) }
    val soft = around(line, 4)
    for (i in 0 until gw) {
      val real = reach[i] < wall[i] * 1.02 + 0.1
      if (!real) which[i] = -1
      outline[i] = (if (real) line[i] else soft[i]).toFloat()
    }
    // Where no wall was found it is not the end of the view that counts: that can be the other side of the street
    // A wall goes no further than one sees it
    val held = BooleanArray(gw) { i -> which[i] >= 0 && outline[i] < WALL_MOST && (0 until gh).count { j -> flat[j * gw + i] == which[i] } >= 2 }
    val real = (0 until gw).filter { held[it] }.map { outline[it] }.sorted()
    if (real.size > gw / 4) {
      val most = OPEN_MOST * real[real.size / 2]
      val k = (gw * 0.02).toInt()
      for (i in 0 until gw) {
        if (outline[i] <= most || room[i] >= 0) continue
        if ((0..k).any { held[Math.floorMod(i - it, gw)] } && (0..k).any { held[Math.floorMod(i + it, gw)] }) continue // small gaps are bridged
        outline[i] = most
        which[i] = -1
      }
    }
    // its middle, measured along its own walls
    val quarter = Math.PI / 2
    val turn = if (axis.isNaN()) 0.0 else axis - quarter * floor(axis / quarter)
    val c = cos(turn)
    val s = sin(turn)
    var u0 = 1e9; var u1 = -1e9; var v0 = 1e9; var v1 = -1e9
    for (k in 0..1) { lo[k] = 1e9; hi[k] = -1e9 }
    for (i in 0 until gw) {
      val x = sines[i] * outline[i]
      val y = cosines[i] * outline[i]
      lo[0] = min(lo[0], x); hi[0] = max(hi[0], x)
      lo[1] = min(lo[1], y); hi[1] = max(hi[1], y)
      val u = x * c - y * s
      val v = x * s + y * c
      u0 = min(u0, u); u1 = max(u1, u); v0 = min(v0, v); v1 = max(v1, v)
    }
    val u = (u0 + u1) / 2
    val v = (v0 + v1) / 2
    middleX = u * c + v * s
    middleY = -u * s + v * c
    round = hypot(u1 - u0, v1 - v0) / 2
    val tops = DoubleArray(gw) { outline[it] * tan(Math.toRadians(topDeg)) }
    tops.sort()
    cut = tops[(gw * 0.7).toInt()].coerceIn(CUT_LEAST, max(CUT_LEAST, ceiling - 0.07))
  }

  /**
   * The directions where a closing wall has a part of the room behind it: an alcove, or the short side of an L. There nothing of
   * the wall itself is seen, the hole is wider than a door, and what is behind ends within [ALCOVE] and is no wider than the hole:
   * beside a wall that ends at a glass front there is only the open. The plane, or -1.
   */
  private fun alcoves(sines: DoubleArray, cosines: DoubleArray): IntArray {
    val room = IntArray(gw) { -1 }
    val behind = IntArray(gw)
    val along = DoubleArray(gw)
    for ((n, p) in planes.withIndex()) {
      if (!closing[n]) continue
      val hole = BooleanArray(gw) { i ->
        behind[i] = 0
        var on = 0
        var foot = 0
        var top = -1
        for (j in 0 until gh) {
          val k = j * gw + i
          val z = dz[k] / near[k]
          if (z <= -0.9f) continue // lower down the front of a bed lies on the wall and hides what is behind
          val past = -(dx[k] * p.x + dy[k] * p.y) / near[k] - p.far
          if (past > 0.3f) behind[i]++
          if (flat[k] != n) continue
          if (abs(z) < 0.4f) on++ else if (z < 0) { foot++; if (top < 0) top = j }
        }
        // A desk goes on behind the wall, at one height; a window sill doesn't
        if (top >= 0 && (2..3).any { r -> val k = max(0, top - r) * gw + i; abs(dz[k] / near[k] - dz[top * gw + i] / near[top * gw + i]) > 0.12f }) on += foot
        along[i] = p.far / max(-(sines[i] * p.x + cosines[i] * p.y), 0.05) * (sines[i] * p.y - cosines[i] * p.x)
        which[i] == n && behind[i] >= 3 && on < 3
      }
      for (s in 0 until gw) {
        if (!hole[s] || hole[Math.floorMod(s - 1, gw)]) continue
        var run = 0
        var all = 0
        var t0 = 1e9
        var t1 = -1e9
        while (run < gw && hole[(s + run) % gw]) {
          val i = (s + run++) % gw
          all += behind[i]
          t0 = min(t0, along[i])
          t1 = max(t1, along[i])
        }
        if (t1 - t0 <= ALCOVE_WIDE) continue
        var out = 0
        for (c in 0 until run) for (j in 0 until gh) {
          val k = j * gw + (s + c) % gw
          if (dz[k] / near[k] <= -0.9f) continue
          val past = -(dx[k] * p.x + dy[k] * p.y) / near[k] - p.far
          val side = (dx[k] * p.y - dy[k] * p.x) / near[k]
          if (past > ALCOVE + MAP_OFF / near[k] || past > 0.3f && (side < t0 - WALL_END || side > t1 + WALL_END)) out++
        }
        if (out <= 0.1 * all) for (k in 0 until run) room[(s + k) % gw] = n
      }
    }
    return room
  }

  /** What is seen through a window or in a mirror lies flat on the wall. Only where the floor goes on, one can go on. */
  private fun shutWindows() {
    val level = FloatArray(gh) { cos(Math.toRadians(topDeg - it * highDeg / (gh - 1))).toFloat() }
    val out = BooleanArray(gw) { i ->
      (0 until gh).count { j ->
        val k = j * gw + i
        val r = level[j] / near[k]
        // right behind the wall: the ground far outside is also seen through a window
        r > outline[i] * 1.03f + 0.15f && r < outline[i] + 1.1f && dz[k] / near[k] < ground + 0.2
      } >= 3
    }
    // small gaps in a door are part of it, and narrow doors are none
    fun even(want: Boolean, least: Double) {
      for (k in 0 until gw) {
        if (out[k] != want || out[Math.floorMod(k - 1, gw)] == want) continue
        var run = 0
        var long = 0.0
        while (run < gw && out[(k + run) % gw] == want) { long += outline[(k + run) % gw] * 2 * Math.PI / gw; run++ }
        if (long < least) for (t in 0 until run) out[(k + t) % gw] = !want
      }
    }
    even(false, 0.25)
    even(true, DOOR)
    open = out
    for (i in 0 until gw) {
      val most = outline[i] + if (out[i]) OUT_MOST else 0f
      for (j in 0 until gh) {
        val k = j * gw + i
        if (level[j] / near[k] > outline[i] * 1.02f + 0.06f) near[k] = max(near[k], level[j] / most)
      }
      wall[i] = min(wall[i], most) * 1.03f + 0.12f // the shell stays behind the picture
    }
  }

  /**
   * Edges of things: a step in distance that neither side was already on its way to. A floor seen at a flat angle has large steps
   * too, but even ones. Two cells of one plane are never apart. Short edges, and in a full room all but the longest, are not cut:
   * what then hangs between near and far is left out by the shader, from above.
   */
  private fun findJumps() {
    val low = BooleanArray(gw * gh) { dz[it] / near[it] < ground + 0.12 && nz[it] > 0.7f }
    fun jump(k: Int, o: Int, before: Int, after: Int): Boolean {
      if (flat[k] >= 0 && flat[k] == flat[o] || low[k] && low[o]) return false
      val step = abs(near[o] - near[k])
      if (step <= JUMP_PART * max(near[o], near[k])) return false
      if (abs(1 / near[o] - 1 / near[k]) <= JUMP + JUMP_FAR / max(near[o], near[k])) return false
      return step > JUMP_CALM * min(abs(near[k] - near[before]), abs(near[after] - near[o]))
    }
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      jumpX[k] = jump(k, at(j, i + 1), at(j, i - 1), at(j, i + 2))
      jumpY[k] = j < gh - 1 && jump(k, at(j + 1, i), at(j - 1, i), at(j + 2, i))
    }
    // Which cuts hang together: they join the corners between the cells
    val up = IntArray((gh + 1) * gw) { it }
    fun top(k: Int): Int {
      var x = k
      while (up[x] != x) { up[x] = up[up[x]]; x = up[x] }
      return x
    }
    fun before(k: Int) = k + gw - k % gw + Math.floorMod(k % gw - 1, gw) // the lower left corner of a cell
    for (k in jumpX.indices) {
      if (jumpX[k]) up[top(k)] = top(k + gw)
      if (jumpY[k]) up[top(before(k))] = top(k + gw)
    }
    val size = IntArray(up.size)
    for (k in jumpX.indices) {
      if (jumpX[k]) size[top(k + gw)]++
      if (jumpY[k]) size[top(k + gw)]++
    }
    var least = TEAR_LEAST
    while (size.sumOf { if (it >= least) it else 0 } > TEARS_MOST) least *= TEAR_MORE
    for (k in jumpX.indices) {
      if (jumpX[k] && size[top(k + gw)] < least) jumpX[k] = false
      if (jumpY[k] && size[top(k + gw)] < least) jumpY[k] = false
    }
  }

  // ---------------------------------------------------------------- the tone of what no picture shows

  /** The small picture (RGBA, top row first) and where it was seen. */
  class Picture(val pixels: ByteBuffer, val w: Int, val h: Int, val seen: BooleanArray, val seenW: Int, val seenH: Int) {
    fun colour(x: Int, y: Int, c: Int) = (pixels.get((y * w + x) * 4 + c).toInt() and 0xFF) / 255f
    /** At its very edge the picture is mixed with nothing: only where it is also seen all round. */
    private val well = BooleanArray(seenW * seenH) { k ->
      val y = k / seenW
      y > 0 && y < seenH - 1 && (-1..1).all { v -> (-1..1).all { u -> seen[(y + v) * seenW + Math.floorMod(k % seenW + u, seenW)] } }
    }
    fun sees(x: Int, y: Int) = well[y * seenH / h * seenW + x * seenW / w]
  }

  private fun quiet(c: FloatArray) {
    val g = c[0] * 0.3f + c[1] * 0.6f + c[2] * 0.1f
    for (k in 0..2) c[k] = (g + (c[k] - g) * QUIET_COLOUR) * QUIET
  }

  /** The floor at (x, y): three colours, and how close things stand. */
  private fun floorAt(x: Double, y: Double, out: FloatArray) {
    val u = ((x - boxX) / boxW * PLAN - 0.5).coerceIn(0.0, PLAN - 1.001)
    val v = ((y - boxY) / boxH * PLAN - 0.5).coerceIn(0.0, PLAN - 1.001)
    val a = u.toInt()
    val b = v.toInt()
    val f = (u - a).toFloat()
    val g = (v - b).toFloat()
    val k = b * PLAN + a
    for (c in 0..3) {
      val m = low[c]
      out[c] = (m[k] * (1 - f) + m[k + 1] * f) * (1 - g) + (m[k + PLAN] * (1 - f) + m[k + PLAN + 1] * f) * g
    }
  }

  /** Nothing is made up here: a plain tone, taken from what was seen next to it, a little darker and with less colour. */
  private fun colour(p: Picture) {
    // 128 x 32, only from what was seen
    val small = Array(3) { FloatArray(SMALL_W * SMALL_H) }
    val n = IntArray(SMALL_W * SMALL_H)
    for (y in 0 until p.h step 4) for (x in 0 until p.w step 4) {
      if (!p.sees(x, y)) continue
      val k = y * SMALL_H / p.h * SMALL_W + x * SMALL_W / p.w
      n[k]++
      for (c in 0..2) small[c][k] += p.colour(x, y, c)
    }
    for (c in 0..2) {
      for (k in n.indices) if (n[k] > 0) small[c][k] = max(small[c][k] / n[k], 1e-3f)
      fill(small[c], SMALL_W, SMALL_H)
    }
    // the picture at each cell
    val known = BooleanArray(gw * gh)
    for (j in 0 until gh) for (i in 0 until gw) {
      val y = min(j * p.h / (gh - 1), p.h - 1)
      val x = ((i + 0.5) * p.w / gw).toInt()
      known[j * gw + i] = p.sees(x, y)
      for (c in 0..2) own[c][j * gw + i] = p.colour(x, y, c)
    }
    // the floor, from above
    boxX = min(lo[0], middleX - round) - 0.1
    boxY = min(lo[1], middleY - round) - 0.1
    boxW = max(hi[0], middleX + round) + 0.1 - boxX
    boxH = max(hi[1], middleY + round) + 0.1 - boxY
    val count = IntArray(PLAN * PLAN)
    for (k in near.indices) {
      val x = ((dx[k] / near[k] - boxX) / boxW * PLAN).toInt().coerceIn(0, PLAN - 1)
      val y = ((dy[k] / near[k] - boxY) / boxH * PLAN).toInt().coerceIn(0, PLAN - 1)
      val z = dz[k] / near[k] - ground
      if (z < 0.09 && known[k]) { count[y * PLAN + x]++; for (c in 0..2) low[c][y * PLAN + x] += own[c][k] }
      if (z > 0.15 && z < 1.3) low[3][y * PLAN + x] = 1f
    }
    val enough = count.count { it > 0 } > 12
    for (c in 0..2) {
      if (enough) {
        for (k in count.indices) if (count[k] > 0) low[c][k] = max(low[c][k] / count[k], 1e-3f)
        fill(low[c], PLAN, PLAN)
      } else {
        val first = (SMALL_H - 6) * SMALL_W
        low[c].fill((first until SMALL_H * SMALL_W).sumOf { small[c][it].toDouble() }.toFloat() / (6 * SMALL_W))
      }
      repeat(3) { low[c] = soften(low[c], PLAN, PLAN) }
    }
    repeat(2) { low[3] = soften(low[3], PLAN, PLAN) }
    // each cell
    val g = FloatArray(4)
    val t = FloatArray(3)
    val sums = Array(4) { DoubleArray(gw) }
    val soft = Array(3) { soften(soften(own[it], gw, gh), gw, gh) }
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      val x = dx[k] / near[k]
      val y = dy[k] / near[k]
      val z = (dz[k] / near[k] - ground).toFloat()
      floorAt(x.toDouble(), y.toDouble(), g)
      val at = (i + 0.5f) * SMALL_W / gw - 0.5f
      val a = floor(at).toInt()
      val f = at - a
      val row = j * SMALL_H / gh * SMALL_W
      val down = (1 - z / 0.25f).coerceIn(0f, 1f)
      for (c in 0..2) {
        val v = small[c][row + Math.floorMod(a, SMALL_W)] * (1 - f) + small[c][row + Math.floorMod(a + 1, SMALL_W)] * f
        t[c] = v * (1 - down) + g[c] * down
      }
      val gap = outline[i] - hypot(x, y)
      val wallish = flat[k] >= 0 && closing[flat[k]] || gap < 0.25f || gap < TALL_NEAR && z > TALL
      if (gap < 0.2f && z > 0.3f && abs(nz[k]) < 0.4f && known[k]) {
        sums[3][i] += 1.0
        for (c in 0..2) sums[c][i] += own[c][k].toDouble()
      }
      if (!wallish && nz[k] > -0.8f && z >= 0.09f) part[k] = THING
      for (c in 0..2) soft[c][k] = if (known[k]) soft[c][k] else t[c]
      quiet(t)
      for (c in 0..2) tone[c][k] = t[c]
      val lift = (z / 0.7f).coerceIn(0f, 1f)
      tone[3][k] = if (z < 0.09f) 1 - CONTACT * g[3] else LOW_LIGHT + (1 - LOW_LIGHT) * lift * (2 - lift)
    }
    for (c in 0..2) soft[c].copyInto(own[c])
    // the walls, by direction
    for (c in 0..3) repeat(3) { sums[c] = around(sums[c], (gw * 0.02).toInt()) }
    val all = sums[3].sum()
    for (c in 0..2) {
      val mean = if (all > 1) sums[c].sum() / all else small[c].sumOf { it.toDouble() } / small[c].size
      for (i in 0 until gw) wallTone[c][i] = ((sums[c][i] + mean * 0.5) / (sums[3][i] + 0.5)).toFloat()
    }
    // Nobody saw the ceiling: the walls go on
    for (c in 0..2) topTone[c] = (wallTone[c].sumOf { it.toDouble() } / gw).toFloat()
    quiet(topTone)
    // Past the edge of the pictures it goes over into the plain wall and floor
    for (j in 0 until gh) {
      val top = (1 - j * highDeg / (gh - 1) / FADE_OUT).coerceIn(0.0, 1.0).toFloat()
      val down = (1 - (gh - 1 - j) * highDeg / (gh - 1) / FADE_OUT).coerceIn(0.0, 1.0).toFloat()
      if (top == 0f && down == 0f) continue
      for (i in 0 until gw) {
        val k = j * gw + i
        val far = ground / min(dz[k], -0.05f)
        floorAt(dx[k] * far, dy[k] * far, g)
        quiet(g)
        for (c in 0..2) t[c] = wallTone[c][i]
        quiet(t)
        for (c in 0..2) {
          val v = tone[c][k] * (1 - top) + t[c] * top
          tone[c][k] = v * (1 - down) + g[c] * down
        }
      }
    }
  }

  /** The eye keeps away from what is close, and never moves by a step when the look turns. */
  private fun clearance() {
    val closest = DoubleArray(LEANS) { 1e3 }
    for (j in 0 until gh) for (i in 0 until gw) {
      val b = i * LEANS / gw
      closest[b] = min(closest[b], 1.0 / near[j * gw + i])
    }
    val round = DoubleArray(LEANS) { b -> (-7..7).minOf { closest[Math.floorMod(b + it, LEANS)] } }
    for (b in 0 until LEANS) {
      var s = 0.0
      for (k in -4..4) s += min(LEAN, LEAN_PART * round[Math.floorMod(b + k, LEANS)])
      leans[b] = s / 9
    }
  }

  // ---------------------------------------------------------------- triangles

  private class Points {
    var at = FloatArray(3 * 65_536)
    /** x, y, z of the normal and the kind, a signed byte each */
    var more = IntArray(65_536)
    /** red, green, blue and light, a byte each */
    var tone = IntArray(65_536)
    var n = 0
    fun add(x: Float, y: Float, z: Float, nx: Float, ny: Float, nz: Float, kind: Float, colour: Int): Int {
      if (n == more.size) { more = more.copyOf(n * 2); tone = tone.copyOf(n * 2); at = at.copyOf(n * 6) }
      at[n * 3] = x; at[n * 3 + 1] = y; at[n * 3 + 2] = z
      more[n] = byte(nx) or (byte(ny) shl 8) or (byte(nz) shl 16) or (byte(kind) shl 24)
      tone[n] = colour
      return n++
    }
    private fun byte(v: Float) = (v * 127).roundToInt().coerceIn(-127, 127) and 0xFF
  }

  private class Triangles {
    var at = IntArray(3 * 131_072)
    var n = 0
    fun add(a: Int, b: Int, c: Int) {
      if (n + 3 > at.size) at = at.copyOf(at.size * 2)
      at[n++] = a; at[n++] = b; at[n++] = c
    }
  }

  private fun mix(r: Float, g: Float, b: Float, light: Float): Int {
    fun byte(v: Float) = (v * 255).roundToInt().coerceIn(0, 255)
    return byte(r) or (byte(g) shl 8) or (byte(b) shl 16) or (byte(light) shl 24)
  }

  private fun toneOf(k: Int) = mix(tone[0][k], tone[1][k], tone[2][k], tone[3][k])

  private fun weave(soft: FloatArray, w: Int, h: Int) {
    val p = Points()
    val t = Triangles()
    for (k in near.indices) p.add(dx[k] / near[k], dy[k] / near[k], dz[k] / near[k], nx[k], ny[k], nz[k], part[k], toneOf(k))
    // which way things get closer, over some cells
    var wide = near
    repeat(5) {
      val was = wide
      wide = FloatArray(gw * gh) { k ->
        var s = 0f
        for (y in -1..1) for (x in -1..1) s += was[at(k / gw + y, k % gw + x)]
        s / 9
      }
    }
    for (j in 0 until gh - 1) for (i in 0 until gw) {
      val a = j * gw + i
      val b = at(j, i + 1)
      val c = at(j + 1, i + 1)
      val d = at(j + 1, i)
      val cuts = (if (jumpX[a]) 1 else 0) + (if (jumpY[b]) 1 else 0) + (if (jumpX[d]) 1 else 0) + if (jumpY[a]) 1 else 0
      if (cuts >= 2) { split(p, t, soft, w, h, wide, j, i); continue }
      // The diagonal that bends less
      if (abs(near[a] - near[c]) < abs(near[b] - near[d])) { t.add(a, d, c); t.add(a, c, b) } else { t.add(a, d, b); t.add(b, d, c) }
    }
    shell(p, t)
    vertexCount = p.n
    indexCount = t.n
    val v = ByteBuffer.allocateDirect(p.n * STRIDE).order(ByteOrder.LITTLE_ENDIAN)
    for (k in 0 until p.n) {
      v.putFloat(p.at[k * 3]); v.putFloat(p.at[k * 3 + 1]); v.putFloat(p.at[k * 3 + 2])
      v.putInt(p.more[k]); v.putInt(p.tone[k])
    }
    v.position(0)
    vertices = v
    val x = ByteBuffer.allocateDirect(t.n * 4).order(ByteOrder.nativeOrder())
    x.asIntBuffer().put(t.at, 0, t.n)
    indices = x
  }

  /**
   * A cell with a jump in it: each corner keeps the quarter next to it, at its own distance. The quarters meet along the same
   * ways from the eye, so from there the picture has no gap. What is near then goes on a little as a quiet side, see [back].
   */
  private fun split(p: Points, t: Triangles, soft: FloatArray, w: Int, h: Int, wide: FloatArray, j: Int, i: Int) {
    val corner = intArrayOf(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j + 1, i))
    val rows = intArrayOf(j, j, j + 1, j + 1)
    val columns = intArrayOf(i, i + 1, i + 1, i)
    // the sides in the order of the corners: above, right, below, left
    val cut = booleanArrayOf(jumpX[corner[0]], jumpY[corner[1]], jumpX[corner[3]], jumpY[corner[0]])
    val group = intArrayOf(0, 1, 2, 3)
    for (s in 0..3) if (!cut[s]) {
      val x = group[s]
      val y = group[(s + 1) % 4]
      for (k in 0..3) if (group[k] == x || group[k] == y) group[k] = min(x, y)
    }
    // Where each side is cut, always counted from its left or upper end, so that both cells next to it agree
    val row = DoubleArray(4)
    val column = DoubleArray(4)
    for (s in 0..3) {
      val part = if (!cut[s]) 0.5 else when (s) {
        0 -> crossing(soft, w, h, j, i, 0, 1)
        1 -> crossing(soft, w, h, j, i + 1, 1, 0)
        2 -> crossing(soft, w, h, j + 1, i, 0, 1)
        else -> crossing(soft, w, h, j, i, 1, 0)
      }
      row[s] = when (s) { 0 -> j.toDouble(); 2 -> j + 1.0; else -> j + part }
      column[s] = when (s) { 1 -> i + 1.0; 3 -> i.toDouble(); else -> i + part }
    }
    val midRow = (row[0] + row[1] + row[2] + row[3]) / 4
    val midColumn = (column[0] + column[1] + column[2] + column[3]) / 4
    val middle = way(midRow, midColumn)
    val mean = FloatArray(4) { c ->
      var q = 0f
      var n = 0
      for (k in 0..3) if (group[k] == group[c]) { q += near[corner[k]]; n++ }
      q / n
    }
    val v = FloatArray(3)
    /** The middle of side [s], or where it is cut, as corner [c] sees it, into [v]. */
    fun side(s: Int, c: Int) {
      val o = if (c == s) (s + 1) % 4 else s
      val a = corner[c]
      val b = corner[o]
      if (!cut[s]) {
        v[0] = (dx[a] / near[a] + dx[b] / near[b]) / 2
        v[1] = (dy[a] / near[a] + dy[b] / near[b]) / 2
        v[2] = (dz[a] / near[a] + dz[b] / near[b]) / 2
        return
      }
      val on = way(row[s], column[s])
      // It goes on as it came
      val back = near[at(rows[c] * 2 - rows[o], columns[c] * 2 - columns[o])]
      val grows = near[a] - back
      val part = abs(row[s] - rows[c]) + abs(column[s] - columns[c])
      val q = near[a] + if (abs(grows) < 0.06f * near[a]) (part * grows).toFloat() else 0f
      for (k in 0..2) v[k] = on[k] / q
    }
    fun add(k: Int, kind: Float, colour: Int) = p.add(v[0], v[1], v[2], nx[k], ny[k], nz[k], kind, colour)
    val centre = IntArray(4) { -1 }
    val ends = IntArray(20) { -1 }
    fun end(s: Int, c: Int): Int {
      val key = s * 5 + if (cut[s]) c else 4
      if (ends[key] < 0) { side(s, c); ends[key] = add(corner[c], part[corner[c]], toneOf(corner[c])) }
      return ends[key]
    }
    for (c in 0..3) {
      val g = group[c]
      if (centre[g] < 0) {
        for (k in 0..2) v[k] = middle[k] / mean[c]
        centre[g] = add(corner[c], part[corner[c]], toneOf(corner[c]))
      }
      t.add(corner[c], end((c + 3) % 4, c), centre[g])
      t.add(corner[c], centre[g], end(c, c))
    }
    // What is near ends in a quiet side, not in the air
    val cloth = IntArray(4) { -1 }
    val first = IntArray(4) { -1 }
    val second = IntArray(4) { -1 }
    for (s in 0..3) {
      if (!cut[s]) continue
      val other = (s + 1) % 4
      val c = if (mean[s] > mean[other]) s else other
      val far = 1 / mean[if (c == s) other else s]
      if (group[s] == group[other]) continue
      val k = corner[c]
      val kind = if (part[k] < 0.9f) SIDE_OF_THING else SIDE_OF_WALL
      val light = tone[3][k] * SIDE_TONE
      val here = mix(own[0][k], own[1][k], own[2][k], light)
      val there = mix(own[0][k], own[1][k], own[2][k], light * 0.85f)
      val g = group[c]
      // From inside, where the eye leans, a plain cloth from the near edge to the far one: the colours of both
      val o = if (c == s) other else s
      val tones = IntArray(2) { n -> val m = corner[if (n == 0) c else o]; mix(own[0][m], own[1][m], own[2][m], tone[3][m]) }
      for (n in 0..1) {
        val e = if (n == 0) c else o
        if (cloth[group[e]] >= 0) continue
        for (m in 0..2) v[m] = middle[m] / mean[e]
        cloth[group[e]] = add(corner[e], CLOTH, tones[n])
      }
      side(s, c)
      val from = add(k, CLOTH, tones[0])
      side(s, o)
      val to = add(corner[o], CLOTH, tones[1])
      t.add(from, cloth[g], cloth[group[o]])
      t.add(from, cloth[group[o]], to)
      if (first[g] < 0) {
        for (n in 0..2) v[n] = middle[n] / mean[c]
        first[g] = add(k, kind, here)
        back(v, midRow, midColumn, 1 / mean[c], far, wide)
        second[g] = add(k, kind, there)
      }
      side(s, c)
      val one = add(k, kind, here)
      back(v, row[s], column[s], sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]), far, wide)
      val two = add(k, kind, there)
      t.add(one, first[g], second[g])
      t.add(one, second[g], two)
    }
  }

  /**
   * Where the side of a thing ends that begins at [v], into [v]: straight back at its left and right, level above the eye, and down
   * where one looks over it. At most [SIDE] back and [DROP] down: how deep a thing really is, nobody saw.
   */
  private fun back(v: FloatArray, row: Double, column: Double, near: Float, behind: Float, wide: FloatArray) {
    val j = row.roundToInt().coerceIn(0, gh - 1)
    val i = column.roundToInt()
    val across = abs(wide[at(j, i + 2)] - wide[at(j, i - 2)])
    val along = wide[at(j + 2, i)] - wide[at(j - 2, i)]
    val r = sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    val level = max(hypot(v[0], v[1]), 1e-6f)
    val long = min(SIDE, behind - near).coerceAtLeast(0f)
    val ray = FloatArray(3) { v[it] / r * long }
    val floor = ground.toFloat()
    var other = ray
    if (along > 0 && v[2] <= 0) { // what is behind is seen over it. A thing on a table goes down to the table, not to the floor
      val below = v[2] / r * behind
      val end = if (below < v[2] - 0.03f) max(below, floor) else floor
      other = floatArrayOf(0f, 0f, -min(max(0f, v[2] - end), DROP))
    } else if (along > 0 || v[2] <= 0) {
      other = floatArrayOf(v[0] / level * long, v[1] / level * long, 0f)
    }
    val part = across / max(across + abs(along), 1e-9f)
    val x = v[0] + ray[0] * part + other[0] * (1 - part)
    val y = v[1] + ray[1] * part + other[1] * (1 - part)
    val z = max(v[2] + ray[2] * part + other[2] * (1 - part), floor)
    // From the eye it must stay hidden behind the thing itself
    val flat = hypot(x, y)
    val all = hypot(flat, z)
    if (far(Math.toDegrees(atan2(x, y).toDouble()), Math.toDegrees(atan2(z, flat).toDouble())) > all - 0.02) {
      for (k in 0..2) v[k] += ray[k]
    } else { v[0] = x; v[1] = y; v[2] = z }
  }

  /** The way to a place between the cells. */
  private fun way(row: Double, column: Double): FloatArray {
    val a = (column + 0.5) * 2 * Math.PI / gw
    val e = Math.toRadians(topDeg - row * highDeg / (gh - 1))
    return floatArrayOf((sin(a) * cos(e)).toFloat(), (cos(a) * cos(e)).toFloat(), sin(e).toFloat())
  }

  /** How far along from (j, i) to the next cell the unsharpened map passes the middle of both distances: finer than its pixels, so edges aren't stairs. */
  private fun crossing(soft: FloatArray, w: Int, h: Int, j: Int, i: Int, down: Int, right: Int): Double {
    fun look(row: Double, column: Double): Float {
      val y = (row * h / (gh - 1) - 0.5).coerceIn(0.0, h - 1.001)
      val x = (column + 0.5) * w / gw - 0.5
      val b = y.toInt()
      val a = floor(x).toInt()
      val g = (y - b).toFloat()
      val f = (x - a).toFloat()
      val l = Math.floorMod(a, w)
      val r = Math.floorMod(a + 1, w)
      return (soft[b * w + l] * (1 - f) + soft[b * w + r] * f) * (1 - g) + (soft[(b + 1) * w + l] * (1 - f) + soft[(b + 1) * w + r] * f) * g
    }
    val from = near[at(j, i)]
    val to = near[at(j + down, i + right)]
    val half = (from + to) / 2
    val up = if (to > from) 1f else -1f
    var was = (look(j.toDouble(), i.toDouble()) - half) * up
    if (was > 0) return 0.1
    for (k in 1..4) {
      val v = (look(j + down * k / 4.0, i + right * k / 4.0) - half) * up
      if (v > 0) return ((k - 1 + was / min(was - v, -1e-9f)) / 4.0).coerceIn(0.1, 0.9)
      was = v
    }
    return 0.9
  }

  /**
   * What is behind everything. For inside: floor, walls and ceiling as far as anything was seen. From above: the same floor, the
   * walls where no picture is, their cut edge, and the plate it all stands on.
   */
  private fun shell(p: Points, t: Triangles) {
    val step = gw / SIDES
    val far = Array(2) { FloatArray(SIDES) }
    val line = Array(2) { FloatArray(SIDES) }
    val plane = IntArray(SIDES)
    val side = Array(3) { FloatArray(SIDES) }
    val out = BooleanArray(SIDES)
    for (s in 0 until SIDES) {
      var most = 0f
      var sum = 0f
      for (k in s * step until (s + 1) * step) {
        most = max(most, wall[k])
        sum += outline[k]
        for (c in 0..2) side[c][s] += wallTone[c][k] / step
        if (open[k]) out[s] = true
      }
      val a = (s + 0.5) * 2 * Math.PI / SIDES
      far[0][s] = (sin(a) * most).toFloat(); far[1][s] = (cos(a) * most).toFloat()
      line[0][s] = (sin(a) * sum / step).toFloat(); line[1][s] = (cos(a) * sum / step).toFloat()
      plane[s] = which[s * step + step / 2]
      val c = FloatArray(3) { side[it][s] }
      quiet(c)
      for (k in 0..2) side[k][s] = c[k]
    }
    // Its corners exactly where two walls meet
    for (s in 0 until SIDES) {
      val o = (s + 1) % SIDES
      if (plane[s] == plane[o] || plane[s] < 0 || plane[o] < 0) continue
      val a = planes[plane[s]]
      val b = planes[plane[o]]
      val det = a.x * b.y - a.y * b.x
      if (abs(det) < 0.3f) continue
      val x = (-a.far * b.y + b.far * a.y) / det
      val y = (-b.far * a.x + a.far * b.x) / det
      val one = hypot(x - line[0][s], y - line[1][s])
      val two = hypot(x - line[0][o], y - line[1][o])
      if (min(one, two) < 0.3f) { val k = if (one < two) s else o; line[0][k] = x; line[1][k] = y }
    }
    fun inwards(m: Array<FloatArray>) = Array(SIDES) { s ->
      val b = (s + 1) % SIDES
      val a = (s + SIDES - 1) % SIDES
      val u = -(m[1][b] - m[1][a])
      val v = m[0][b] - m[0][a]
      val l = max(hypot(u, v), 1e-6f) * if (u * m[0][s] + v * m[1][s] > 0) -1f else 1f
      floatArrayOf(u / l, v / l)
    }
    /** Rows of points, joined, with all sides or only those in [keep]. */
    fun strip(rows: Int, keep: BooleanArray?, ring: (Int, Int) -> Int) {
      var was = IntArray(SIDES) { ring(0, it) }
      for (r in 1 until rows) {
        val now = IntArray(SIDES) { ring(r, it) }
        for (s in 0 until SIDES) {
          if (keep != null && !keep[s]) continue
          val o = (s + 1) % SIDES
          t.add(was[s], now[s], now[o])
          t.add(was[s], now[o], was[o])
        }
        was = now
      }
    }
    val low = ground.toFloat()
    val high = ceiling.toFloat()
    val rings = floatArrayOf(0f, 0.15f, 0.3f, 0.45f, 0.6f, 0.75f, 0.88f, 1f)
    val g = FloatArray(4)
    strip(rings.size, null) { r, s ->
      val x = line[0][s] * rings[r]
      val y = line[1][s] * rings[r]
      floorAt(x.toDouble(), y.toDouble(), g)
      quiet(g)
      p.add(x, y, low, 0f, 0f, 1f, FLOOR, mix(g[0], g[1], g[2], 1 - CONTACT * g[3]))
    }
    fun wallColour(s: Int, part: Float, light: Float) = mix(side[0][s] * part, side[1][s] * part, side[2][s] * part, light)
    val farIn = inwards(far)
    strip(2, null) { r, s ->
      p.add(far[0][s], far[1][s], if (r == 0) low else high, farIn[s][0], farIn[s][1], 0f, INSIDE_ONLY, wallColour(s, 1f, if (r == 0) 0.8f else 1f))
    }
    strip(3, null) { r, s ->
      val f = r * 0.6f - max(0, r - 1) * 0.2f
      val u = if (r == 1) 0.4f else f // the tone of the walls, on the way to one for the whole ceiling
      val colour = mix(topTone[0] * (1 - u) + side[0][s] * u, topTone[1] * (1 - u) + side[1][s] * u, topTone[2] * (1 - u) + side[2][s] * u, 1f)
      p.add(far[0][s] * f, far[1][s] * f, high, 0f, 0f, -1f, INSIDE_ONLY, colour)
    }
    strip(2, null) { r, s ->
      val m = if (r == 0) line else far
      p.add(m[0][s], m[1][s], low, 0f, 0f, 1f, INSIDE_ONLY, wallColour(s, 0.8f, 1f))
    }
    // From above only
    val shut = BooleanArray(SIDES) { !out[it] && !out[(it + 1) % SIDES] }
    for (s in 0 until SIDES) { // no lonely posts
      if (!shut[s] || shut[(s + SIDES - 1) % SIDES]) continue
      var run = 0
      while (run < SIDES && shut[(s + run) % SIDES]) run++
      val o = (s + run) % SIDES
      if (run < SIDES && hypot(line[0][o] - line[0][s], line[1][o] - line[1][s]) < POST) for (k in 0 until run) shut[(s + k) % SIDES] = false
    }
    val lineIn = inwards(line)
    val edge = cut.toFloat()
    strip(3, shut) { r, s ->
      p.add(line[0][s], line[1][s], when (r) { 0 -> low; 1 -> low + 0.7f; else -> edge }, lineIn[s][0], lineIn[s][1], 0f, ABOVE_ONLY,
        wallColour(s, 1f, if (r == 0) LOW_LIGHT else 1f))
    }
    fun outX(s: Int, r: Int) = line[0][s] - lineIn[s][0] * WALL_THICK * r
    fun outY(s: Int, r: Int) = line[1][s] - lineIn[s][1] * WALL_THICK * r
    val cap = mix(CAP, CAP * 1.02f, CAP, 1f)
    strip(2, shut) { r, s -> p.add(outX(s, r), outY(s, r), edge, lineIn[s][0], lineIn[s][1], 0f, WALL_EDGE, cap) }
    val rim = mix(PLATE * 1.5f, PLATE * 1.62f, PLATE * 1.56f, 1f)
    strip(2, null) { r, s -> p.add(outX(s, r), outY(s, r), low, 0f, 0f, 1f, GROUND_PLATE, rim) }
    val plate = mix(PLATE, PLATE * 1.08f, PLATE * 1.04f, 1f)
    strip(2, null) { r, s -> p.add(outX(s, 1), outY(s, 1), low - PLATE_THICK * r, -lineIn[s][0], -lineIn[s][1], 0f, GROUND_PLATE, plate) }
  }

  companion object {
    private const val TAG = "GlintMesh"
    const val STRIDE = 20

    /** Columns of the grid: 0.7 degrees, 3.7 cm at 3 m. More shows no more shape: the depth model doesn't know it. */
    private const val COLUMNS = 512
    private const val COLUMNS_FEW = 256
    /** Corners of the plan of the room, and of the shell behind. */
    private const val SIDES = 128
    /**
     * A step in the map between two views of the depth model: ln(distance) over one column, on this part of the rows, all in the
     * same column, where the picture is the same on both sides (0..1). It is spread over so many degrees to each side. In the first
     * room of a phone the steps were .17 to .31 and even along their line, to .06; the sides of things in the bench differ by .09
     * and more. Few examples: to be looked at again with more rooms.
     */
    private const val SEAM = 0.07f
    private const val SEAM_TALL = 0.3f
    private const val SEAM_LEAST = 0.1f
    private const val SEAM_EVEN = 0.08f
    private const val SEAM_PLAIN = 0.07f
    private const val SEAM_WIDE = 30.0
    /** What hangs on a wall: at most this far in front of it, higher than that, with the wall itself (so close to its plane) below. */
    private const val HANG = 0.5f
    private const val HANG_LOW = -0.5f
    private const val HANG_WALL = 0.1f
    /** Cells: a smaller piece that touches nothing is laid onto what is next to it. 90 = about 6 x 7 degrees. */
    private const val ISLAND = 90
    /** Degrees at the upper and lower end of the picture where its plain tone goes over into that of the wall and the floor. */
    private const val FADE_OUT = 8.0
    /** Metres x 1000 that can be a distance in a room. */
    private const val MM_LEAST = 200
    private const val MM_MOST = 15_000
    /** With less than this part of the map there is no room to show. */
    private const val KNOWN_LEAST = 0.3
    /** A step of this part within 3 pixels, most of what there is within 7, is an edge and not a slope. */
    private const val EDGE = 0.10f
    private const val EDGE_SHARE = 0.62f
    /** Neighbours that differ by more than this part don't smooth each other. */
    private const val SMOOTH = 0.05f
    /** Cells to each side for a normal, and the step that is no longer the same surface. */
    private const val SPAN = 3
    private const val STEEP = 0.15f
    /** m2 of a level and of an upright surface that is worth making flat. */
    private const val LEVEL_AREA = 0.5
    private const val WALL_AREA = 0.8
    private const val MOST_WALLS = 10
    private const val TURNS = 120
    private const val DISTANCES = 200
    /** 7 degrees: nearer than this to a right angle is one. */
    private const val SQUARE = 0.122
    /** Metres, and part of the distance, a cell may be off a plane and still be on it: some percent is what the depth model is off. */
    private const val SNAP = 0.05f
    private const val SNAP_FAR = 0.06f
    /** Only in the last fifth of that it bends towards the plane instead of lying on it. */
    private const val SNAP_SOFT = 5f
    /** An upright plane closes the room when what is seen behind it is less than this part of itself. */
    private const val WALL_BEHIND = 0.7
    /** Metres: so close to both of its ends a wall of glass or mirror is seen as a wall, and no alcove for a bed is deeper than this. */
    private const val WALL_END = 0.6
    private const val ALCOVE = 2.3f
    /** Part of the distance: so much too far the map may well be. */
    private const val MAP_OFF = 0.06f
    /** Metres: a hole in a wall that is wider than this is no door. */
    private const val ALCOVE_WIDE = 1.2
    /** Where no wall was found, the room ends at so many times the middle distance of the walls that were. */
    private const val OPEN_MOST = 1.6f
    /** Metres: what is flat further off than this is the house across the street, seen through a window. */
    private const val WALL_MOST = 9f
    /** Metres above the eye the walls are cut at least: 2.1 m above the floor, over a door. */
    private const val CUT_LEAST = 0.6
    /** Metres an opening is wide at least, and how far one sees into it. */
    private const val DOOR = 0.55
    private const val OUT_MOST = 1.2f
    /** Cells of the floor's colours: about 10 cm. */
    private const val PLAN = 48
    private const val SMALL_W = 128
    private const val SMALL_H = 32
    /** Seen from above: how much darker the floor is next to things, and how light the foot of a wall is. */
    private const val CONTACT = 0.45f
    private const val LOW_LIGHT = 0.82f
    /** What nobody saw: this light, and this part of the colour. */
    private const val QUIET = 0.86f
    private const val QUIET_COLOUR = 0.7f
    /** What reaches higher than this above the floor and stands closer than that to a wall is left out together with it. */
    private const val TALL = 1.35f
    private const val TALL_NEAR = 0.8f
    /** Metres: the quiet side of a thing. */
    private const val SIDE = 0.35f
    private const val DROP = 0.8f
    private const val SIDE_TONE = 0.8f
    /** A piece of wall shorter than this between two openings is not drawn. */
    private const val POST = 0.5f
    private const val WALL_THICK = 0.08f
    private const val CAP = 0.66f
    private const val PLATE = 0.12f
    private const val PLATE_THICK = 0.09f
    /** Cells an edge is long at least, and how many are cut in all: 9 vertices each. */
    private const val TEAR_LEAST = 12.0
    private const val TEARS_MOST = 1200
    private const val TEAR_MORE = 1.25
    /** The camera from above: where it looks between floor and cut, how far back it stands for its half diagonal, how steep. */
    private const val AIM = 0.36
    /** The room as it opens covers this part of the width, and turned to its longest side at most that much, a little over the edge. */
    private const val FILL = 0.95
    private const val FILL_TURNED = 1.12
    /** The nearest the page puts the camera, as a factor (roomPose in stage.ts). */
    private const val CLOSE = 1.034
    const val PITCH = 54.0

    /** Kinds of surface, see [MESH_FRAG]. */
    private const val THING = 0.85f
    private const val CLOTH = 0.72f
    private const val SIDE_OF_WALL = 0.68f
    private const val SIDE_OF_THING = 0.6f
    private const val FLOOR = 0.45f
    private const val INSIDE_ONLY = 0.35f
    private const val ABOVE_ONLY = 0.25f
    private const val WALL_EDGE = 0.15f
    private const val GROUND_PLATE = 0.05f

    /** Metres, part of the distance, and part of 1 / distance from which a step is a jump; and how much larger than the step next to it. */
    private const val JUMP = 0.16f
    private const val JUMP_FAR = 0.05f
    private const val JUMP_PART = 0.05f
    private const val JUMP_CALM = 2.5f
    /** Metres the eye leans at most, and the part of the way to the closest thing. The plan allows 0.4. */
    private const val LEAN = 0.35
    private const val LEAN_PART = 0.35
    private const val LEANS = 72
    private const val HIT_STEPS = 96
    /** Metres. */
    private const val HIDE_STEP = 0.05
    private const val HIDE_LEAST = 0.04

    /** On the worker. Throws when there is no room in it: the picture is then shown on the assumed box, as before. */
    fun of(s: PanoSource, d: RoomDepth, picture: Picture): RoomShape {
      if (d.w < 64 || d.h < 16 || d.mm.size < d.w * d.h) error("damaged")
      val t = SystemClock.elapsedRealtime()
      val gw = if (d.w >= COLUMNS) COLUMNS else COLUMNS_FEW
      val gh = ((s.heightDeg * gw / 360f).roundToInt() + 1).coerceIn(16, 257)
      val shape = RoomShape(s.topDeg.toDouble(), s.heightDeg.toDouble(), gw, gh)
      shape.build(d, picture)
      Log.i(TAG, "${shape.vertexCount} vertices, ${shape.indexCount / 3} triangles, ${shape.planes.size} planes, built in ${SystemClock.elapsedRealtime() - t} ms")
      return shape
    }

    fun unit(rel: Double, elevation: Double): DoubleArray {
      val a = Math.toRadians(rel)
      val e = Math.toRadians(elevation)
      return doubleArrayOf(sin(a) * cos(e), cos(a) * cos(e), sin(e))
    }

    /** Where nothing is known (0): what is round it, from coarse to fine. */
    private fun fill(q: FloatArray, w: Int, h: Int) {
      if (w == 1 && h == 1) return
      val w2 = (w + 1) / 2
      val h2 = (h + 1) / 2
      val sum = FloatArray(w2 * h2)
      val n = IntArray(w2 * h2)
      for (j in 0 until h) for (i in 0 until w) {
        val v = q[j * w + i]
        if (v > 0f) { val k = j / 2 * w2 + i / 2; sum[k] += v; n[k]++ }
      }
      for (k in sum.indices) if (n[k] > 0) sum[k] /= n[k]
      if (n.any { it == 0 }) fill(sum, w2, h2)
      for (j in 0 until h) for (i in 0 until w) {
        val k = j * w + i
        if (q[k] > 0f) continue
        val y = ((j + 0.5f) / 2 - 0.5f).coerceIn(0f, h2 - 1f)
        val x = (i + 0.5f) / 2 - 0.5f
        val b = min(y.toInt(), max(0, h2 - 2))
        val a = floor(x).toInt()
        val g = y - b
        val f = x - a
        val l = Math.floorMod(a, w2)
        val r = Math.floorMod(a + 1, w2)
        val c = min(b + 1, h2 - 1)
        q[k] = (sum[b * w2 + l] * (1 - f) + sum[b * w2 + r] * f) * (1 - g) + (sum[c * w2 + l] * (1 - f) + sum[c * w2 + r] * f) * g
      }
    }

    /** 1 2 1 in both directions. Not round: past an edge comes the same again. */
    private fun soften(q: FloatArray, w: Int, h: Int): FloatArray {
      val a = FloatArray(w * h) { k -> (q[max(k - w, k % w)] + 2 * q[k] + q[if (k + w < w * h) k + w else k]) / 4 }
      return FloatArray(w * h) { k -> (a[if (k % w > 0) k - 1 else k] + 2 * a[k] + a[if (k % w < w - 1) k + 1 else k]) / 4 }
    }

    /** The smallest (or largest) within [n] pixels. */
    private fun within(q: FloatArray, w: Int, h: Int, n: Int, largest: Boolean): FloatArray {
      val a = FloatArray(w * h)
      for (j in 0 until h) for (i in 0 until w) {
        var v = q[j * w + i]
        for (k in -n..n) { val o = q[j * w + Math.floorMod(i + k, w)]; if (if (largest) o > v else o < v) v = o }
        a[j * w + i] = v
      }
      val b = FloatArray(w * h)
      for (j in 0 until h) for (i in 0 until w) {
        var v = a[j * w + i]
        for (k in max(0, j - n)..min(h - 1, j + n)) { val o = a[k * w + i]; if (if (largest) o > v else o < v) v = o }
        b[j * w + i] = v
      }
      return b
    }

    /** From what is within 3 pixels to what is within 7. */
    private fun wider(q: FloatArray, w: Int, h: Int, largest: Boolean): FloatArray {
      val a = FloatArray(w * h)
      for (j in 0 until h) for (i in 0 until w) {
        val l = q[j * w + Math.floorMod(i - 4, w)]
        val m = q[j * w + i]
        val r = q[j * w + Math.floorMod(i + 4, w)]
        a[j * w + i] = if (largest) max(m, max(l, r)) else min(m, min(l, r))
      }
      val b = FloatArray(w * h)
      for (j in 0 until h) for (i in 0 until w) {
        val l = a[max(0, j - 4) * w + i]
        val m = a[j * w + i]
        val r = a[min(h - 1, j + 4) * w + i]
        b[j * w + i] = if (largest) max(m, max(l, r)) else min(m, min(l, r))
      }
      return b
    }

    /** A soft ramp between near and far becomes a step. A slope stays: what it covers grows with the window. */
    private fun sharpen(soft: FloatArray, w: Int, h: Int): FloatArray {
      var q = soft
      repeat(2) {
        val lo = within(q, w, h, 3, false)
        val hi = within(q, w, h, 3, true)
        val low = wider(lo, w, h, false)
        val high = wider(hi, w, h, true)
        val out = q.copyOf()
        for (k in out.indices) {
          val step = hi[k] - lo[k]
          if (step > EDGE * hi[k] && step > EDGE_SHARE * (high[k] - low[k])) out[k] = if (q[k] - lo[k] < hi[k] - q[k]) lo[k] else hi[k]
        }
        q = out
      }
      return q
    }

    /** Small waves away, edges stay. */
    private fun smooth(sharp: FloatArray, w: Int, h: Int): FloatArray {
      var q = sharp
      for (step in intArrayOf(1, 2, 4)) {
        val out = FloatArray(w * h)
        for (j in 0 until h) for (i in 0 until w) {
          val v = q[j * w + i]
          var s = v
          var n = 1f
          for (y in -1..1) for (x in -1..1) if (x != 0 || y != 0) {
            val o = q[(j + y * step).coerceIn(0, h - 1) * w + Math.floorMod(i + x * step, w)]
            val e = (o - v) / (SMOOTH * v)
            val c = max(0f, 1 - e * e)
            s += o * c * c
            n += c * c
          }
          out[j * w + i] = s / n
        }
        q = out
      }
      return q
    }
  }
}

/**
 * A [RoomShape] on the graphics chip. It is drawn into a picture of its own first, because it needs to know what is in front,
 * and the view itself has no depth. GL thread.
 */
internal class RoomSurface {
  private var program: GlProgram? = null
  private var copy: GlProgram? = null
  private var vao = 0
  private var empty = 0
  private var points = 0
  private var order = 0
  private var frame = 0
  private var colour = 0
  private var depth = 0
  private var w = 0
  private var h = 0
  private var shape: RoomShape? = null
  private var sent = 0
  private var sendNs = 0L

  /** All of it is there. */
  val ready get() = shape.let { it != null && sent >= it.vertices.capacity() + it.indices.capacity() }

  /** A new context. Throws when this phone can't draw it. */
  fun created() {
    forget()
    val p = GlProgram(MESH_VERT, MESH_FRAG)
    val c = GlProgram(LAST_VERT, LAST_FRAG)
    val a = IntArray(2)
    GLES30.glGenVertexArrays(2, a, 0)
    vao = a[0]
    empty = a[1]
    program = p
    copy = c
  }

  /** The context has gone, and everything in it. */
  fun gone() {
    program = null
    copy = null
    forget()
  }

  private fun forget() {
    points = 0; order = 0; frame = 0; colour = 0; depth = 0; w = 0; h = 0
    shape = null
    sent = 0
  }

  /** Another room, or none: lets go of the last one. */
  fun drop() {
    if (program != null) {
      if (points != 0) GLES30.glDeleteBuffers(2, intArrayOf(points, order), 0)
      dropFrame()
    }
    points = 0
    order = 0
    shape = null
    sent = 0
  }

  private fun dropFrame() {
    if (frame == 0) return
    GLES30.glDeleteFramebuffers(1, intArrayOf(frame), 0)
    GLES30.glDeleteTextures(1, intArrayOf(colour), 0)
    GLES30.glDeleteRenderbuffers(1, intArrayOf(depth), 0)
    frame = 0; colour = 0; depth = 0; w = 0; h = 0
  }

  /** One slice of [s]. True = there is more. Throws when there is no memory for it. */
  fun send(s: RoomShape): Boolean {
    if (program == null) error("no program")
    val t = System.nanoTime()
    val size = s.vertices.capacity()
    val all = size + s.indices.capacity()
    if (shape !== s) {
      drop()
      var n = 0
      while (GLES30.glGetError() != GLES30.GL_NO_ERROR && n < 16) n++
      val a = IntArray(2)
      GLES30.glGenBuffers(2, a, 0)
      points = a[0]
      order = a[1]
      GLES30.glBindVertexArray(vao)
      GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, points)
      GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, size, null, GLES30.GL_STATIC_DRAW)
      GLES30.glEnableVertexAttribArray(0)
      GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, RoomShape.STRIDE, 0)
      GLES30.glEnableVertexAttribArray(1)
      GLES30.glVertexAttribPointer(1, 4, GLES30.GL_BYTE, true, RoomShape.STRIDE, 12)
      GLES30.glEnableVertexAttribArray(2)
      GLES30.glVertexAttribPointer(2, 4, GLES30.GL_UNSIGNED_BYTE, true, RoomShape.STRIDE, 16)
      GLES30.glBindBuffer(GLES30.GL_ELEMENT_ARRAY_BUFFER, order)
      GLES30.glBufferData(GLES30.GL_ELEMENT_ARRAY_BUFFER, s.indices.capacity(), null, GLES30.GL_STATIC_DRAW)
      GLES30.glBindVertexArray(0)
      val bad = GLES30.glGetError()
      if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
      shape = s
      sent = 0
      sendNs = 0L
    }
    if (sent >= all) return false
    GLES30.glBindVertexArray(vao)
    val inPoints = sent < size
    val from = if (inPoints) sent else sent - size
    val data = if (inPoints) s.vertices else s.indices
    val n = min(SLICE, data.capacity() - from)
    data.position(from)
    val target = if (inPoints) GLES30.GL_ARRAY_BUFFER else GLES30.GL_ELEMENT_ARRAY_BUFFER
    GLES30.glBindBuffer(target, if (inPoints) points else order)
    GLES30.glBufferSubData(target, from, n, data)
    data.position(0)
    GLES30.glBindVertexArray(0)
    sent += n
    sendNs += System.nanoTime() - t
    if (sent >= all) Log.i(TAG, "sent ${all / 1024} KB in ${sendNs / 1_000_000} ms")
    return sent < all
  }

  /** The picture of its own, as large as the view. Throws when this phone can't make one. */
  private fun frameOf(width: Int, height: Int) {
    if (frame != 0 && w == width && h == height) return
    dropFrame()
    val a = IntArray(1)
    GLES30.glGenTextures(1, a, 0)
    colour = a[0]
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, colour)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST)
    GLES30.glTexStorage2D(GLES30.GL_TEXTURE_2D, 1, GLES30.GL_RGBA8, width, height)
    GLES30.glGenRenderbuffers(1, a, 0)
    depth = a[0]
    GLES30.glBindRenderbuffer(GLES30.GL_RENDERBUFFER, depth)
    GLES30.glRenderbufferStorage(GLES30.GL_RENDERBUFFER, GLES30.GL_DEPTH_COMPONENT24, width, height)
    GLES30.glGenFramebuffers(1, a, 0)
    frame = a[0]
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, frame)
    GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, colour, 0)
    GLES30.glFramebufferRenderbuffer(GLES30.GL_FRAMEBUFFER, GLES30.GL_DEPTH_ATTACHMENT, GLES30.GL_RENDERBUFFER, depth)
    val state = GLES30.glCheckFramebufferStatus(GLES30.GL_FRAMEBUFFER)
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
    w = width
    h = height
    if (state != GLES30.GL_FRAMEBUFFER_COMPLETE) error("frame $state")
  }

  /** Draws into the view, which has been wiped. [set] fills in the uniforms and textures of [MESH_FRAG]. */
  fun draw(width: Int, height: Int, set: (GlProgram) -> Unit) {
    val p = program ?: return
    val c = copy ?: return
    val s = shape ?: return
    if (!ready) return
    frameOf(width, height)
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, frame)
    GLES30.glViewport(0, 0, width, height)
    GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glEnable(GLES30.GL_DEPTH_TEST)
    GLES30.glDepthFunc(GLES30.GL_LEQUAL)
    GLES30.glDepthMask(true)
    GLES30.glClearColor(0f, 0f, 0f, 0f)
    GLES30.glClearDepthf(1f)
    GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT or GLES30.GL_DEPTH_BUFFER_BIT)
    p.use()
    set(p)
    GLES30.glBindVertexArray(vao)
    GLES30.glDrawElements(GLES30.GL_TRIANGLES, s.indexCount, GLES30.GL_UNSIGNED_INT, 0)
    GLES30.glDisable(GLES30.GL_DEPTH_TEST)
    // The depth is not needed again: it never has to leave the chip
    GLES30.glInvalidateFramebuffer(GLES30.GL_FRAMEBUFFER, 1, intArrayOf(GLES30.GL_DEPTH_ATTACHMENT), 0)
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
    GLES30.glViewport(0, 0, width, height)
    c.use()
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, colour)
    GLES30.glUniform1i(c.at("T"), 0)
    c.set("Al", 1.0)
    GLES30.glBindVertexArray(empty)
    GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    GLES30.glBindVertexArray(0)
  }

  private companion object {
    const val TAG = "GlintMesh"
    const val SLICE = 256 * 1024
  }
}

/**
 * Names as in [PANO_VERT]. A = the place, from the eye; N = the normal, and in w the kind; X = the tone and the light there.
 * Kinds: 1 the picture on walls, floor and ceiling, .85 on things, .72 the plain cloth over a jump, only for inside, .68 and .6
 * their quiet sides, only from above, .45 the floor behind, .35 the
 * shell for inside, .25 the walls for above, .15 their cut edge (it rides on the cut, Ce), .05 the plate. What is behind is pushed
 * back by 6 cm in depth only, so it never shows through what lies on it.
 */
internal const val MESH_VERT = """#version 300 es
precision highp float;precision highp int;
uniform vec3 P0,Rc;uniform vec2 Yp,Ro,Vw;uniform float Fo,Cy,Ce;
layout(location=0) in vec3 A;layout(location=1) in vec4 N;layout(location=2) in vec4 X;out vec3 vD;out vec3 vN;out float vK;out vec4 vX;
void main(){vD=A;vN=N.xyz;vK=N.w;vX=X;if(abs(vK-.15)<.03)vD.z=Ce;
 vec3 v=vD+Rc-P0;float ca=cos(Yp.x),sa=sin(Yp.x),cb=cos(Yp.y),sb=sin(Yp.y);
 vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);
 vec2 s=vec2(q.x*Ro.x-q.z*Ro.y,q.x*Ro.y+q.z*Ro.x);
 float back=vK<.5?.006/(max(q.y,.05)+.06):0.;
 gl_Position=vec4(2.*Fo/Vw.x*s.x,(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.1+back,q.y);}"""

/**
 * The picture by direction, as in [PANO_FRAG], on the surface. Cl = how much is left out from above (0 inside, 1 from above): what
 * faces away from us, but things keep a quiet back; and what hangs between a near and a far thing. Ce = the height above which
 * nothing is drawn. Where nobody saw anything there is the tone of X, no detail.
 */
internal const val MESH_FRAG = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
in vec3 vD;in vec3 vN;in float vK;in vec4 vX;uniform sampler2D Pv,Sh,Se;uniform vec3 P0,Rc;uniform vec2 Bd;
uniform float Eg,Fd,Rv,Ex,Ly,Cu,Ab,Op,Cl,Ce,Cv[72];out vec4 O;
const float TAU=6.2831853;
float cov(float a){float x=fract(a+1.)*72.,f=fract(x);int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
void main(){vec3 d=vD;d.y+=1e-6;float a=atan(d.x,d.y)/TAU,u1=fract(a),u2=fract(a+.5)-.5;
 float v=(Bd.x-atan(d.z,length(d.xy)))/Bd.y;
 vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;
 vec2 at=vec2(u1,v),gx=vec2(g.x,dFdx(v)),gy=vec2(g.y,dFdy(v));
 vec3 n=normalize(vN+vec3(0.,0.,1e-5));
 float to=dot(n,normalize(P0-Rc-vD));bool pic=vK>.75,thing=pic?vK<.92:vK>.5&&vK<.64;
 if(vD.z>Ce+.001||(vK>.3&&vK<.4&&Cl>.02)||(vK<.3&&Cl<.5)||(vK>.7&&vK<.745&&Cl>.02)||(vK>.5&&vK<.7&&Cl<=.02)||(!thing&&to<mix(-1.01,.04,Cl)))discard;
 if(pic&&thing&&Cl>0.){vec3 e=cross(dFdx(vD),dFdy(vD));if(abs(dot(normalize(e+vec3(0.,0.,1e-12)),normalize(vD)))<.16*Cl)discard;}
 float s=pic?textureLod(Se,at,0.).r*step(0.,v)*step(v,1.):0.;if(to<mix(-1.01,-.02,Cl))s=0.;s=s*s*(3.-2.*s);
 vec3 c=vec3(0);if(s>0.){if(Fd<1.)c=textureGrad(Pv,at,gx,gy).rgb;if(Fd>0.)c=mix(c,textureGrad(Sh,at,gx,gy).rgb,Fd);}
 vec3 pl=vX.rgb;
 c=pow(mix(pl,c,s),vec3(Ex));
 float cv=cov(a),L=dot(c,vec3(.3,.6,.1)),k=smoothstep(.52,.86,cv);vec3 am=vec3(1.,.60,.18),t=mix(am,vec3(.15,.80,.49),k);
 c=mix(c,mix(mix(c,t,.35),t*(.16+L*1.25),Ab),Ly*(pic?1.:0.));
 c=mix(pow(pl,vec3(Ex)),c,mix(1.,smoothstep(.2,.9,cv),Cu));
 c*=mix(1.,vX.a*(.82+.18*max(n.z,0.)+.12*abs(dot(n.xy,vec2(.88,.48)))),Ab);
 float f=1.-smoothstep(Rv-.9,Rv,length(d)),fr=smoothstep(0.,.5,f)*(1.-smoothstep(.5,1.,f))*step(Rv,30.),al=smoothstep(0.,.25,f);
 c=mix(c,vec3(.18,.95,.56),clamp(fr*1.4,0.,1.)*.85);
 O=vec4(clamp(c,0.,1.)*al*Op,al);}"""
