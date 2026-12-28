package expo.modules.glint

import android.opengl.GLES30
import android.os.SystemClock
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The room as a surface (docs/ROOM3D.md, 4.1 and 4.5), made from the distance map of the picture. Everything here is measured
 * from the eye: x to the right of the start of the scan, y ahead, z up, metres. The maths is copied in tools/test_roomview.py,
 * which reads the constants from this text and draws a made-up room with them.
 *
 * Budget: at most about 65,000 vertices and 120,000 triangles in one draw call (2.5 MB), built in under 400 ms on the worker,
 * sent in slices of 256 KB, one a frame. Tried on no phone yet.
 *
 * In short: gaps in the map are filled from what is round them, soft ramps between near and far become steps, small waves are
 * smoothed, and what clearly is a wall, a floor or a table top becomes flat. Neighbouring cells are joined, but not over a jump
 * in distance: there each side ends on its own. From the eye itself there is then no gap at all; from anywhere else one sees,
 * in the gap, a closed dark shell of floor, walls and ceiling.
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

  /** For the graphics chip: x, y, z (float), then the normal and the kind (4 signed bytes). See [MESH_VERT]. */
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
   * through a surface that is drawn; through a cut, or from the back of a wall that is left out, nothing is in the way.
   */
  fun hides(mark: DoubleArray, from: DoubleArray): Boolean {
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
      val gap = behind(p)
      if (gap > 0) deep = max(deep, gap) else {
        if (deep > HIDE_LEAST && was < 4 * HIDE_STEP && -gap < 4 * HIDE_STEP) return true
        deep = 0.0
      }
      was = gap
      t += step
    }
    return false
  }

  /** The surface at [mark] looks away from [from], so from above it is left out. */
  fun turnedAway(mark: DoubleArray, from: DoubleArray): Boolean {
    val e = Math.toDegrees(atan2(mark[2], hypot(mark[0], mark[1])))
    val j = ((topDeg - e) / highDeg * (gh - 1)).roundToInt().coerceIn(0, gh - 1)
    val rel = Math.toDegrees(atan2(mark[0], mark[1])) / 360
    val k = j * gw + ((rel - floor(rel)) * gw).toInt().coerceIn(0, gw - 1)
    return nx[k] * (from[0] - mark[0]) + ny[k] * (from[1] - mark[1]) + nz[k] * (from[2] - mark[2]) < 0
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

  private fun build(d: RoomDepth) {
    val w = d.w
    val h = d.h
    val soft = FloatArray(w * h) { k -> val mm = d.mm[k].toInt() and 0xFFFF; if (mm in MM_LEAST..MM_MOST) 1000f / mm else 0f }
    if (soft.count { it > 0f } < KNOWN_LEAST * soft.size) error("too little is known")
    fill(soft, w, h)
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
    normals()
    findPlanes()
    snap()
    close()
    normals()
    findJumps()
    clearance()
    weave(soft, w, h)
  }

  /** The cell [r] rows down and [c] columns on: round from left to right, the last row goes on. */
  private fun at(j: Int, i: Int) = j.coerceIn(0, gh - 1) * gw + Math.floorMod(i, gw)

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
      val part = (2 - 2 * best[k]).coerceIn(0f, 1f)
      near[k] += (1 / reach(planes[flat[k]], k) - near[k]) * part
    }
  }

  /** Floor, ceiling and the outline of the room; nothing is left outside of them. */
  private fun close() {
    val z = FloatArray(gw * gh) { dz[it] / near[it] }
    z.sort()
    var low = z[(z.size * 0.01).toInt()].toDouble()
    var high = Double.NaN
    for (p in planes) {
      if (p.z > 0.5f) low = min(low, -p.far.toDouble())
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
    // The corners of the room. A door that stands open must not make the room itself small on the screen
    val xs = FloatArray(gw) { (sin((it + 0.5) * 2 * Math.PI / gw) * wall[it]).toFloat() }
    val ys = FloatArray(gw) { (cos((it + 0.5) * 2 * Math.PI / gw) * wall[it]).toFloat() }
    xs.sort()
    ys.sort()
    val a = (gw * 0.03).toInt()
    val b = gw - 1 - a
    lo[0] = xs[a].toDouble(); lo[1] = ys[a].toDouble(); lo[2] = ground
    hi[0] = xs[b].toDouble(); hi[1] = ys[b].toDouble(); hi[2] = ceiling
  }

  /**
   * A jump is a step in distance that neither side was already on its way to: a floor seen at a flat angle has large steps too,
   * but even ones. Two cells of one plane are never apart.
   */
  private fun findJumps() {
    fun jump(k: Int, o: Int, before: Int, after: Int): Boolean {
      if (flat[k] >= 0 && flat[k] == flat[o]) return false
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
    var at = FloatArray(4 * 65_536)
    /** x, y, z of the normal and the kind, a signed byte each */
    var more = IntArray(65_536)
    var n = 0
    fun add(x: Float, y: Float, z: Float, nx: Float, ny: Float, nz: Float, kind: Float): Int {
      if (n == more.size) { more = more.copyOf(n * 2); at = at.copyOf(n * 8) }
      at[n * 3] = x; at[n * 3 + 1] = y; at[n * 3 + 2] = z
      more[n] = byte(nx) or (byte(ny) shl 8) or (byte(nz) shl 16) or (byte(kind) shl 24)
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

  private fun weave(soft: FloatArray, w: Int, h: Int) {
    val p = Points()
    val t = Triangles()
    for (k in near.indices) p.add(dx[k] / near[k], dy[k] / near[k], dz[k] / near[k], nx[k], ny[k], nz[k], 1f)
    for (j in 0 until gh - 1) for (i in 0 until gw) {
      val a = j * gw + i
      val b = at(j, i + 1)
      val c = at(j + 1, i + 1)
      val d = at(j + 1, i)
      val cuts = (if (jumpX[a]) 1 else 0) + (if (jumpY[b]) 1 else 0) + (if (jumpX[d]) 1 else 0) + if (jumpY[a]) 1 else 0
      if (cuts >= 2) { split(p, t, soft, w, h, j, i); continue }
      // The diagonal that bends less
      if (abs(near[a] - near[c]) < abs(near[b] - near[d])) { t.add(a, d, c); t.add(a, c, b) } else { t.add(a, d, b); t.add(b, d, c) }
    }
    shell(p, t)
    below(p, t)
    vertexCount = p.n
    indexCount = t.n
    val v = ByteBuffer.allocateDirect(p.n * STRIDE).order(ByteOrder.LITTLE_ENDIAN)
    for (k in 0 until p.n) { v.putFloat(p.at[k * 3]); v.putFloat(p.at[k * 3 + 1]); v.putFloat(p.at[k * 3 + 2]); v.putInt(p.more[k]) }
    v.position(0)
    vertices = v
    val x = ByteBuffer.allocateDirect(t.n * 4).order(ByteOrder.nativeOrder())
    x.asIntBuffer().put(t.at, 0, t.n)
    indices = x
  }

  /**
   * A cell with a jump in it: each corner keeps the quarter next to it, at its own distance. The quarters meet along the same
   * ways from the eye, so from there the picture has no gap.
   */
  private fun split(p: Points, t: Triangles, soft: FloatArray, w: Int, h: Int, j: Int, i: Int) {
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
    val middle = way((row[0] + row[1] + row[2] + row[3]) / 4, (column[0] + column[1] + column[2] + column[3]) / 4)
    val v = FloatArray(3)
    fun add(k: Int) = p.add(v[0], v[1], v[2], nx[k], ny[k], nz[k], 1f)
    /** The middle of side [s], or where it is cut, as corner [c] sees it. */
    fun side(s: Int, c: Int): Int {
      val o = if (c == s) (s + 1) % 4 else s
      val a = corner[c]
      val b = corner[o]
      if (!cut[s]) {
        v[0] = (dx[a] / near[a] + dx[b] / near[b]) / 2
        v[1] = (dy[a] / near[a] + dy[b] / near[b]) / 2
        v[2] = (dz[a] / near[a] + dz[b] / near[b]) / 2
        return add(a)
      }
      val on = way(row[s], column[s])
      // It goes on as it came
      val back = near[at(rows[c] * 2 - rows[o], columns[c] * 2 - columns[o])]
      val grows = near[a] - back
      val part = abs(row[s] - rows[c]) + abs(column[s] - columns[c])
      val q = near[a] + if (abs(grows) < 0.06f * near[a]) (part * grows).toFloat() else 0f
      for (k in 0..2) v[k] = on[k] / q
      return add(a)
    }
    for (c in 0..3) {
      var q = 0f
      var n = 0
      for (k in 0..3) if (group[k] == group[c]) { q += near[corner[k]]; n++ }
      val before = side((c + 3) % 4, c)
      for (k in 0..2) v[k] = middle[k] / (q / n)
      val centre = add(corner[c])
      val after = side(c, c)
      t.add(corner[c], before, centre)
      t.add(corner[c], centre, after)
    }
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

  /** What is behind everything: floor, walls and ceiling as far as the room goes. Kind up to 0.5 = twice its light. */
  private fun shell(p: Points, t: Triangles) {
    val step = gw / SIDES
    val x = FloatArray(SIDES)
    val y = FloatArray(SIDES)
    for (s in 0 until SIDES) {
      var far = 0f
      for (k in 0 until step) far = max(far, wall[s * step + k])
      val a = (s + 0.5) * 2 * Math.PI / SIDES
      x[s] = (sin(a) * far).toFloat()
      y[s] = (cos(a) * far).toFloat()
    }
    val inX = FloatArray(SIDES)
    val inY = FloatArray(SIDES)
    for (s in 0 until SIDES) {
      val b = (s + 1) % SIDES
      val a = (s + SIDES - 1) % SIDES
      var u = -(y[b] - y[a])
      var v = x[b] - x[a]
      val l = max(hypot(u, v), 1e-6f) * if (u * x[s] + v * y[s] > 0) -1f else 1f
      u /= l; v /= l
      inX[s] = u; inY[s] = v
    }
    fun strip(rows: Int, ring: (Int, Int) -> Int) {
      var was = IntArray(SIDES) { ring(0, it) }
      for (r in 1 until rows) {
        val now = IntArray(SIDES) { ring(r, it) }
        for (s in 0 until SIDES) {
          val o = (s + 1) % SIDES
          t.add(was[s], now[s], now[o])
          t.add(was[s], now[o], was[o])
        }
        was = now
      }
    }
    val out = floatArrayOf(0f, 0.4f, 0.7f, 0.9f, 1f)
    val floorLight = floatArrayOf(1f, 1f, 1f, 0.85f, 0.55f)
    val topLight = floatArrayOf(0.9f, 0.9f, 0.9f, 0.8f, 0.6f)
    val up = floatArrayOf(0f, 0.1f, 0.5f, 0.9f, 1f)
    val wallLight = floatArrayOf(0.55f, 0.85f, 0.95f, 0.9f, 0.75f)
    val low = ground.toFloat()
    val high = ceiling.toFloat()
    strip(5) { r, s -> p.add(x[s] * out[r], y[s] * out[r], low, 0f, 0f, 1f, floorLight[r] / 2) }
    strip(5) { r, s -> p.add(x[s], y[s], low + (high - low) * up[r], inX[s], inY[s], 0f, wallLight[r] / 2) }
    strip(5) { r, s -> p.add(x[s] * out[r], y[s] * out[r], high, 0f, 0f, -1f, topLight[r] / 2) }
  }

  /** Things that go on below the picture: straight down to the floor, in the tone of the shell. */
  private fun below(p: Points, t: Triangles) {
    val last = (gh - 1) * gw
    val first = p.n
    for (i in 0 until gw) {
      val k = last + i
      val x = dx[k] / near[k]
      val y = dy[k] / near[k]
      val l = max(hypot(x, y), 1e-6f)
      p.add(x, y, dz[k] / near[k], -x / l, -y / l, 0f, 0.47f)
      p.add(x, y, ground.toFloat(), -x / l, -y / l, 0f, 0.3f)
    }
    val end = ground.toFloat() + 0.06f
    for (i in 0 until gw) {
      val o = (i + 1) % gw
      if (jumpX[last + i] || dz[last + i] / near[last + i] <= end || dz[last + o] / near[last + o] <= end) continue
      t.add(first + 2 * i, first + 2 * i + 1, first + 2 * o + 1)
      t.add(first + 2 * i, first + 2 * o + 1, first + 2 * o)
    }
  }

  companion object {
    private const val TAG = "GlintMesh"
    const val STRIDE = 16

    /** Columns of the grid: 0.7 degrees, 3.7 cm at 3 m. More shows no more shape: the depth model doesn't know it. */
    private const val COLUMNS = 512
    /** Sides of the shell behind. */
    private const val SIDES = 256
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
    private const val SNAP_FAR = 0.05f
    /** Metres, part of the distance, and part of 1 / distance from which a step is a jump; and how much larger than the step next to it. */
    private const val JUMP = 0.12f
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
    fun of(s: PanoSource, d: RoomDepth): RoomShape {
      if (d.w < 64 || d.h < 16 || d.mm.size < d.w * d.h) error("damaged")
      val t = SystemClock.elapsedRealtime()
      val gw = if (d.w >= COLUMNS) COLUMNS else SIDES
      val gh = ((s.heightDeg * gw / 360f).roundToInt() + 1).coerceIn(16, 257)
      val shape = RoomShape(s.topDeg.toDouble(), s.heightDeg.toDouble(), gw, gh)
      shape.build(d)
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
 * Names as in [PANO_VERT]. A = the place, from the eye; N = the normal, and in w the kind: 1 = the picture, up to 0.5 = the
 * shell behind it. The shell is pushed back by 6 cm in depth only, so it never shows through what lies on it.
 */
internal const val MESH_VERT = """#version 300 es
precision highp float;precision highp int;
uniform vec3 P0,Rc;uniform vec2 Yp,Ro,Vw;uniform float Fo,Cy;
layout(location=0) in vec3 A;layout(location=1) in vec4 N;out vec3 vD;out vec3 vN;out float vK;
void main(){vD=A;vN=N.xyz;vK=N.w;vec3 v=A+Rc-P0;float ca=cos(Yp.x),sa=sin(Yp.x),cb=cos(Yp.y),sb=sin(Yp.y);
 vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);
 vec2 s=vec2(q.x*Ro.x-q.z*Ro.y,q.x*Ro.y+q.z*Ro.x);
 float back=N.w<.75?.006/(max(q.y,.05)+.06):0.;
 gl_Position=vec4(2.*Fo/Vw.x*s.x,(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.1+back,q.y);}"""

/**
 * The picture by direction, as in [PANO_FRAG], on the surface. Cl = how much what faces away from us is left out (0 inside, 1 from
 * above), Ce = the ceiling (from above the room is cut just below it), Lo = the level of the small picture that is a blur of
 * about 11 rows. What nobody saw, and the shell, have the dark blurred tone of what is next to them: no detail is made up.
 */
internal const val MESH_FRAG = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
in vec3 vD;in vec3 vN;in float vK;uniform sampler2D Pv,Sh,Se;uniform vec3 P0,Rc;uniform vec2 Bd;
uniform float Eg,Fd,Rv,Ex,Ly,Cu,Ab,Op,Cl,Ce,Lo,Cv[72];out vec4 O;
const float TAU=6.2831853;
float cov(float a){float x=fract(a+1.)*72.,f=fract(x);int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
void main(){vec3 d=vD;d.y+=1e-6;float a=atan(d.x,d.y)/TAU,u1=fract(a),u2=fract(a+.5)-.5;
 float v=(Bd.x-atan(d.z,length(d.xy)))/Bd.y;
 vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;
 vec2 at=vec2(u1,v),gx=vec2(g.x,dFdx(v)),gy=vec2(g.y,dFdy(v));
 vec3 n=normalize(vN+vec3(0.,0.,1e-5));
 if(dot(n,normalize(P0-Rc-vD))<mix(-1.01,.04,Cl)||vD.z>Ce-.07+(1.-Ab)*.6)discard;
 float s=textureLod(Se,at,0.).r*step(0.,v)*step(v,1.)*step(.75,vK);s=s*s*(3.-2.*s);
 vec3 c=vec3(0);if(s>0.){if(Fd<1.)c=textureGrad(Pv,at,gx,gy).rgb;if(Fd>0.)c=mix(c,textureGrad(Sh,at,gx,gy).rgb,Fd);c=pow(c,vec3(Ex));}
 float cv=cov(a),L=dot(c,vec3(.3,.6,.1)),k=smoothstep(.52,.86,cv);vec3 am=vec3(1.,.60,.18),t=mix(am,vec3(.15,.80,.49),k);
 c=mix(c,mix(mix(c,t,.35),t*(.16+L*1.25),Ab),Ly);
 float o=clamp(max(v-1.,-v)*Bd.y/.61,0.,1.);
 vec3 b=mix(textureLod(Pv,vec2(u1,clamp(v,.04,.96)),Lo).rgb,textureLod(Pv,vec2(.5,.9),Lo+2.).rgb*.9,o);
 vec3 pl=(vec3(.043,.063,.055)+pow(b,vec3(Ex)))*.5*(vK>.75?.9:vK*2.);
 pl=mix(pl,am,.30*Ly*(1.-k)*smoothstep(0.,Eg,v)*smoothstep(0.,Eg,1.-v));
 c=mix(pl,c,s*mix(1.,smoothstep(.2,.9,cv),Cu));
 c*=mix(1.,.80+.22*max(n.z,0.)+.10*abs(dot(n.xy,vec2(.88,.48))),Ab);
 float f=1.-smoothstep(Rv-.9,Rv,length(d)),fr=smoothstep(0.,.5,f)*(1.-smoothstep(.5,1.,f))*step(Rv,30.),al=smoothstep(0.,.25,f);
 c=mix(c,vec3(.18,.95,.56),clamp(fr*1.4,0.,1.)*.85);
 O=vec4(clamp(c,0.,1.)*al*Op,al);}"""
