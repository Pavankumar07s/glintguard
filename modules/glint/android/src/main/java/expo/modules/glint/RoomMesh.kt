package expo.modules.glint

import android.opengl.GLES30
import android.os.SystemClock
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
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
 * One draw call: 34,000 vertices in the first rooms of a phone, up to 88,000 in a full office. Built on the worker (goal: under
 * 600 ms), sent in slices of 256 KB, one a frame. This version has not been on a phone.
 *
 * In short: gaps in the map are filled from what is round them, soft ramps between near and far become steps, small waves are
 * smoothed, the level floor evens out the size direction by direction, and what clearly is a wall, a floor or a table top is found.
 * The walls with little behind them close the room; where they nearly are at right angles they are made so. The room itself is then
 * drawn as what it is: a floor, walls of one height and a ceiling, all flat and closed. What stands in it has surfaces of its own:
 * for inside as it is seen ([layers]), for above as blocks on the floor ([blocks]). The shader puts the picture on whatever the
 * distance says it belongs to. What no picture shows has a plain tone, taken from what was seen next to it: nothing is made up.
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
  /** the plan of the room: level metres to its walls, as they were [found] and as they are drawn, and the plane there (-1 = none) */
  private val outline = FloatArray(gw)
  private val found = FloatArray(gw)
  private val which = IntArray(gw) { -1 }
  /** the direction of its walls, 0 to 90 degrees, in radians */
  private var axis = 0.0
  /** its true corners when it was made [square], else none; those that the eye can't see; and the others by themselves */
  private var cornerX = DoubleArray(0)
  private var cornerY = DoubleArray(0)
  private var cornerHid = BooleanArray(0)
  private var freeX = DoubleArray(0)
  private var freeY = DoubleArray(0)
  /** the line of the walls that is drawn: [ring] */
  private var lineX = DoubleArray(0)
  private var lineY = DoubleArray(0)
  private var lineHid = BooleanArray(0)
  /** the outer edge of the walls as they are drawn from above, a point for each of the line: [SmallCamera] frames it */
  var rimX = FloatArray(0); private set
  var rimY = FloatArray(0); private set
  /** the middle of the plan, and half of its diagonal: what the camera from above goes by */
  var middleX = 0.0; private set
  var middleY = 0.0; private set
  var round = 1.0; private set
  /** z where the walls are cut from above */
  var cut = 1.0; private set
  /** 1 = a wall, the floor or the ceiling; [THING] = something in the room, that is also seen from behind */
  private val part = FloatArray(gw * gh) { 1f }
  /** what stands or lies in the room, and what hangs on a wall and is laid onto it */
  private val thing = BooleanArray(gw * gh)
  private val hung = BooleanArray(gw * gh)
  /** a picture shows this cell. Where none does the distance is only a guess from the sides: nothing is said to stand there */
  private val shown = BooleanArray(gw * gh)
  /** how much [even] changed each direction */
  private val sizes = FloatArray(gw) { 1f }
  /** the surfaces of things, ln(1 / metres), not a number = none; and where there are two of them */
  private val front = FloatArray(gw * gh)
  private val rear = FloatArray(gw * gh)
  private val twice = BooleanArray(gw * gh)
  /** metres to what is seen at each place of the map, and whether that is a thing */
  private var metres = FloatArray(0)
  private var standing = BooleanArray(0)
  /** things from above, in cells of [BLOCK] along the walls, from (planU, planV) on */
  private var planU = 0.0
  private var planV = 0.0
  private var planW = 0
  private var planH = 0
  private var blockOn = BooleanArray(0)
  private var blockHigh = FloatArray(0)
  private val blockTone = Array(3) { FloatArray(0) }
  /** the picture's own colour at each cell, softened */
  private val own = Array(3) { FloatArray(gw * gh) }
  /** the plain tone of the walls, [WALL_ROWS] from the floor up x [SIDES] */
  private val wallTone = Array(3) { FloatArray(WALL_ROWS * SIDES) }
  /** the floor from above, [PLAN] x [PLAN]: its colours, and how close things stand */
  private val low = Array(4) { FloatArray(PLAN * PLAN) }
  private var boxX = 0.0
  private var boxY = 0.0
  private var boxW = 1.0
  private var boxH = 1.0

  /** For the graphics chip: x, y, z (float), the normal and the kind (4 signed bytes), tone and light (4 bytes). See [MESH_VERT]. */
  lateinit var vertices: ByteBuffer; private set
  lateinit var indices: ByteBuffer; private set
  /** For [MESH_FRAG]: the distance of what is seen, (ln(metres) + 2) / 5 as 16 bits, [truthW] x [truthH] on the whole band. */
  lateinit var truthMap: ByteBuffer; private set
  var truthW = 0; private set
  var truthH = 0; private set
  /** And what is likely behind a thing, RGBA, [besideW] x [besideH] on the whole band: the tone of the wall and the floor next to it. */
  lateinit var beside: ByteBuffer; private set
  val besideW get() = gw
  val besideH get() = gh
  /** For [RoomFloor]: level metres to the walls all the way round, and metres to what is seen, as [truthMap] has them. */
  fun walls(): FloatArray = outline.copyOf()
  fun seenAt(): FloatArray {
    val m = truthMap.duplicate().order(ByteOrder.nativeOrder()).also { it.position(0) }.asShortBuffer()
    return FloatArray(truthW * truthH) { exp((m.get(it).toInt() and 0xFFFF) / 65535f * 5 - 2) }
  }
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

  /**
   * Do the [blocks], as things are drawn from above, stand between the mark at [mark] and [from]? They are fuller than what was seen of
   * the thing, which is all that [hides] knows. A mark on a thing begins a little inside its own block: that covers nothing.
   */
  fun covered(mark: DoubleArray, from: DoubleArray): Boolean {
    val c = cos(axis)
    val s = sin(axis)
    val way = DoubleArray(3) { from[it] - mark[it] }
    val long = sqrt(way[0] * way[0] + way[1] * way[1] + way[2] * way[2])
    var inside = 0
    var t = COVER_STEP / 2
    while (t < min(long, COVER_FAR)) {
      val x = mark[0] + way[0] / long * t
      val y = mark[1] + way[1] / long * t
      val i = floor((x * c - y * s - planU) / BLOCK).toInt()
      val j = floor((x * s + y * c - planV) / BLOCK).toInt()
      if (i in 0 until planW && j in 0 until planH && blockOn[j * planW + i] && mark[2] + way[2] / long * t - ground < blockHigh[j * planW + i]) {
        if (++inside * COVER_STEP > COVER_MOST + 1e-9) return true
      }
      t += COVER_STEP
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
   * For a picture from above, where nothing higher than [cut] is drawn: the place at the cut straight below a mark that is higher, on
   * the ceiling or at the top of a wall. Any other mark stays where it is.
   */
  fun underCut(mark: DoubleArray) = if (mark[2] <= cut) mark else doubleArrayOf(mark[0], mark[1], cut)

  /** [turnedAway] for a place at the cut: on a wall that is left out, or [inTheAir]. */
  fun cutAway(place: DoubleArray, from: DoubleArray): Boolean {
    val k = cellAt(place)
    val gap = outline[k % gw] - hypot(place[0], place[1])
    if (inTheAir(place, from, gap)) return true
    val wall = part[k] > 0.92f && hypot(nx[k], ny[k]) > UPRIGHT && gap < NEAR_WALL
    return wall && nx[k] * (from[0] - place[0]) + ny[k] * (from[1] - place[1]) < 0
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
        shown[k] = picture.sees(((i + 0.5) * picture.w / gw).toInt(), min(j * picture.h / (gh - 1), picture.h - 1))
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
    square()
    sortOut()
    normals()
    findJumps()
    colour(picture)
    clearance()
    layers()
    truth(full, w, h)
    blocks()
    weave()
    metres = FloatArray(0) // only needed until here
    standing = BooleanArray(0)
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
      sizes[i] = by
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
    if (high.isNaN()) high = max(z[(z.size * 0.995).toInt()] + 0.1, CEILING) // nobody saw it: a usual one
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
    this.axis = turn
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

  /** How far from the eye a level look along ([ox], [oy]) meets the closed line of walls. */
  private fun crossing(xs: DoubleArray, ys: DoubleArray, ox: Double, oy: Double): Double {
    var best = 1e3
    for (k in xs.indices) {
      val o = (k + 1) % xs.size
      val ex = xs[o] - xs[k]
      val ey = ys[o] - ys[k]
      val det = ox * ey - oy * ex
      if (abs(det) < 1e-9) continue
      val t = (xs[k] * ey - ys[k] * ex) / det
      val s = (xs[k] * oy - ys[k] * ox) / det
      if (t > 0 && s > -1e-6 && s < 1 + 1e-6) best = min(best, t)
    }
    return best
  }

  /** A piece of the walls: the way it lies, metres to it, and the directions that see it. */
  private class Run(val x: Double, val y: Double, var far: Double, var first: Int, var long: Int) {
    fun same(o: Run) = x * o.x + y * o.y > 0.99 && abs(far - o.far) < OFF_SAME
    /** [o] comes right after this one. */
    fun take(o: Run) {
      far = (far * long + o.far * o.long) / (long + o.long)
      long += o.long
    }
  }

  /**
   * Beside a built-in wardrobe the wall is further back than its front: there the plan goes as far as one sees, up to the top. Under
   * the top of a door, and in the middle of a wall unless it is wide, it doesn't.
   */
  private fun deepen() {
    val deep = FloatArray(gw)
    val v = FloatArray(gh)
    for (i in 0 until gw) {
      var all = 0
      var n = 0
      var on = 0
      for (j in 0 until gh) {
        val k = j * gw + i
        val z = dz[k] / near[k]
        if (z <= -0.3f || z >= ceiling - 0.15) continue
        all++
        val level = sqrt(1 - dz[k] * dz[k]) / near[k]
        if (level <= outline[i] + 0.3f) continue
        v[n++] = level
        if (flat[k] >= 0 && planes[flat[k]].z == 0f) on++
      }
      if (n < 3 || n < 0.9 * all || on < 0.5 * n) continue
      v.sort(0, n)
      if (v[n / 2] < outline[i] + ALCOVE) deep[i] = v[n / 2]
    }
    val was = outline.copyOf()
    for (s in 0 until gw) {
      if (deep[s] == 0f || deep[Math.floorMod(s - 1, gw)] != 0f) continue
      var run = 0
      var wide = 0.0
      while (run < gw && deep[(s + run) % gw] > 0f) wide += was[(s + run++) % gw] * 2 * Math.PI / gw // of the hole itself, not of what is seen through it
      // straight into the wall
      val back = FloatArray(run) { val i = (s + it) % gw; if (which[i] >= 0) (deep[i] / was[i] - 1) * planes[which[i]].far else 0f }
      back.sort()
      if (back[run / 2] !in NICHE..NICHE_MOST) continue
      val end = (s + run - 1) % gw
      val gap = min(abs(deep[s] - was[Math.floorMod(s - 1, gw)]), abs(deep[end] - was[(end + 1) % gw]))
      if (wide > ALCOVE_WIDE || wide > NICHE_WIDE && gap < 0.3f) for (k in 0 until run) outline[(s + k) % gw] = deep[(s + k) % gw]
    }
  }

  /**
   * Rooms have right angles: the plan becomes a line of walls along two directions, when most of it nearly is one already. Each
   * direction gets the wall it fits best, and every change of wall costs something. A wall at another angle stays when it was found
   * as one, and a room that doesn't fit stays as it is.
   */
  private fun square() {
    deepen()
    outline.copyInto(found)
    val sines = DoubleArray(gw) { sin((it + 0.5) * 2 * Math.PI / gw) }
    val cosines = DoubleArray(gw) { cos((it + 0.5) * 2 * Math.PI / gw) }
    val steps = ceil((WALL_MOST - OFF_LEAST) / OFF_STEP - 1e-6).toInt()
    val quarter = Math.PI / 2
    val slanted = planes.indices.filter { n ->
      val t = (atan2(-planes[n].x.toDouble(), -planes[n].y.toDouble()) - axis + quarter / 2) / quarter
      closing[n] && abs((t - floor(t)) * quarter - quarter / 2) > SQUARE
    }
    val all = 4 * steps + slanted.size
    val lx = DoubleArray(all) { if (it < 4 * steps) sin(axis + it / steps * quarter) else -planes[slanted[it - 4 * steps]].x.toDouble() }
    val ly = DoubleArray(all) { if (it < 4 * steps) cos(axis + it / steps * quarter) else -planes[slanted[it - 4 * steps]].y.toDouble() }
    val lf = DoubleArray(all) { if (it < 4 * steps) OFF_LEAST + it % steps * OFF_STEP else planes[slanted[it - 4 * steps]].far.toDouble() }
    // the cheapest way round, twice, so that its end fits its beginning
    val cost = DoubleArray(all)
    val was = ShortArray(2 * gw * all)
    for (c in 0 until 2 * gw) {
      val i = c % gw
      var best = 0
      for (n in 1 until all) if (cost[n] < cost[best]) best = n
      val other = cost[best] + OFF_TURN
      val scale = 1 / (OFF_NEAR + OFF_FAR * outline[i])
      var least = 1e18
      for (n in 0 until all) {
        val change = cost[n] > other
        was[c * all + n] = (if (change) best else n).toShort()
        val k = lx[n] * sines[i] + ly[n] * cosines[i]
        val reach = if (k > 0.05) lf[n] / k else 1e3
        cost[n] = (if (change) other else cost[n]) + min(abs(reach - outline[i]) * scale, OFF_MOST) * 512 / gw
        least = min(least, cost[n])
      }
      for (n in 0 until all) cost[n] -= least
    }
    var at = 0
    for (n in 1 until all) if (cost[n] < cost[at]) at = n
    val on = IntArray(gw)
    for (c in 2 * gw - 1 downTo gw) { on[c - gw] = at; at = was[c * all + at].toInt() }
    val starts = (0 until gw).filter { on[it] != on[Math.floorMod(it - 1, gw)] }
    if (starts.size < 3) return ring()
    val runs = ArrayList<Run>()
    for ((n, c) in starts.withIndex()) {
      val long = (if (n + 1 < starts.size) starts[n + 1] else starts[0] + gw) - c
      val l = on[c]
      val d = DoubleArray(long) { val i = (c + it) % gw; outline[i] * (sines[i] * lx[l] + cosines[i] * ly[l]) }
      d.sort()
      val next = Run(lx[l], ly[l], if (l < 4 * steps) d[long / 2] else lf[l], c, long)
      if (runs.isNotEmpty() && runs.last().same(next)) runs.last().take(next) else runs.add(next) // the same wall after all
    }
    if (runs.size > 1 && runs.last().same(runs[0])) {
      val last = runs.removeAt(runs.size - 1)
      last.take(runs[0])
      runs[0] = last
    }
    // a slit is no part of the room: its two neighbours meet there
    runs.removeAll { r ->
      val d = FloatArray(r.long) { outline[(r.first + it) % gw] }
      d.sort()
      r.long * 2 * Math.PI / gw * (if (r.long % 2 == 1) d[r.long / 2] else (d[r.long / 2 - 1] + d[r.long / 2]) / 2) < OFF_SHORT
    }
    val xs = ArrayList<Double>()
    val ys = ArrayList<Double>()
    val hid = ArrayList<Boolean>()
    while (true) {
      if (runs.size < 3) return ring()
      val ends = corners(runs, sines, cosines, xs, ys, hid)
      // a piece whose end comes before its beginning is hidden by the ones next to it: without it they meet
      val back = runs.indices.filter { n ->
        val b = Math.floorMod(ends[n] - 1, xs.size)
        val t = atan2(xs[ends[n]], ys[ends[n]]) - atan2(xs[b], ys[b])
        (t + Math.PI).mod(2 * Math.PI) - Math.PI < -0.01
      }
      runs.removeAt(back.minByOrNull { runs[it].long } ?: break)
    }
    val free = xs.indices.filter { !hid[it] }
    val fx = DoubleArray(free.size) { xs[free[it]] }
    val fy = DoubleArray(free.size) { ys[free[it]] }
    val line = DoubleArray(gw) { crossing(fx, fy, sines[it], cosines[it]) }
    var fits = 0.0
    var whole = 0.0
    for (i in 0 until gw) { whole += outline[i]; if (abs(line[i] - outline[i]) < OFF_FITS) fits += outline[i] }
    if (fits < OFF_PART * whole || line.any { it >= 1e2 }) return ring()
    for (i in 0 until gw) outline[i] = line[i].toFloat()
    cornerX = xs.toDoubleArray()
    cornerY = ys.toDoubleArray()
    cornerHid = hid.toBooleanArray()
    freeX = fx
    freeY = fy
    ring()
  }

  /** The corners where each of [runs] meets the next one, clockwise, and whether the eye can't see them. Returns where in the list each meeting begins. */
  private fun corners(runs: List<Run>, sines: DoubleArray, cosines: DoubleArray, xs: ArrayList<Double>, ys: ArrayList<Double>, hid: ArrayList<Boolean>): IntArray {
    xs.clear()
    ys.clear()
    hid.clear()
    val ends = IntArray(runs.size)
    fun add(x: Double, y: Double, h: Boolean) { xs.add(x); ys.add(y); hid.add(h) }
    for ((n, a) in runs.withIndex()) {
      ends[n] = xs.size
      val b = runs[(n + 1) % runs.size]
      val end = (a.first + a.long - 1) % gw
      var wx = sines[end] + sines[b.first]
      var wy = cosines[end] + cosines[b.first]
      val l = max(hypot(wx, wy), 1e-9)
      wx /= l; wy /= l
      val r1 = a.far / max(wx * a.x + wy * a.y, 0.05)
      val r2 = b.far / max(wx * b.x + wy * b.y, 0.05)
      val det = a.x * b.y - a.y * b.x
      if (abs(det) > 0.3) {
        val x = (a.far * b.y - b.far * a.y) / det
        val y = (b.far * a.x - a.far * b.x) / det
        if (abs(r1 - r2) < OFF_FITS || x * wx + y * wy > cos(Math.toRadians(OFF_CORNER)) * hypot(x, y)) { add(x, y, false); continue }
      }
      // The wall steps back there: at a right angle, and where the nearer part hides the corner it is drawn all the same
      val w = if (r1 < r2) a else b
      val from = min(r1, r2)
      val by = (max(r1, r2) - from) * (wx * w.x + wy * w.y)
      val x = wx * from + w.x * by
      val y = wy * from + w.y * by
      val turned = (x * wy - y * wx) * if (r1 < r2) 1 else -1
      if (abs(det) <= 0.3 && turned > 0) { // that piece of wall is seen
        if (r1 < r2) { add(wx * r1, wy * r1, false); add(x, y, false) } else { add(x, y, false); add(wx * r2, wy * r2, false) }
      } else {
        add(wx * r1, wy * r1, false); add(x, y, true); add(wx * r2, wy * r2, false)
      }
    }
    return ends
  }

  /** The line of the walls, clockwise: a point for each few degrees, and the true corners. Then what the camera goes by. */
  private fun ring() {
    val xs = ArrayList<Double>()
    val ys = ArrayList<Double>()
    val hid = ArrayList<Boolean>()
    if (cornerX.isEmpty()) {
      val step = gw / SIDES
      for (k in 0 until SIDES) {
        val t = k * 2 * Math.PI / SIDES
        val r = (outline[k * step] + outline[Math.floorMod(k * step - 1, gw)]) / 2.0
        xs.add(sin(t) * r); ys.add(cos(t) * r); hid.add(false)
      }
    } else {
      val round = 2 * Math.PI
      val turn = DoubleArray(cornerX.size) { val t = atan2(cornerX[it], cornerY[it]); if (t < 0) t + round else t }
      for (k in turn.indices) { // each corner, and what lies between it and the next one
        val o = (k + 1) % turn.size
        xs.add(cornerX[k]); ys.add(cornerY[k]); hid.add(cornerHid[k])
        if (cornerHid[k] || cornerHid[o]) continue
        val wide = (turn[o] - turn[k]).mod(round)
        if (wide > Math.PI) continue
        val first = (turn[k] / round * SIDES).toInt() + 1
        for (i in first until first + SIDES) {
          val past = (i * round / SIDES - turn[k]).mod(round)
          if (past > wide - 0.01) break
          if (past <= 0.01) continue
          val t = i % SIDES * round / SIDES
          val r = crossing(freeX, freeY, sin(t), cos(t))
          xs.add(sin(t) * r); ys.add(cos(t) * r); hid.add(false)
        }
      }
    }
    lineX = xs.toDoubleArray()
    lineY = ys.toDoubleArray()
    lineHid = hid.toBooleanArray()
    val c = cos(axis)
    val s = sin(axis)
    val u = DoubleArray(lineX.size) { lineX[it] * c - lineY[it] * s }
    val v = DoubleArray(lineX.size) { lineX[it] * s + lineY[it] * c }
    val mu = (u.min() + u.max()) / 2
    val mv = (v.min() + v.max()) / 2
    middleX = mu * c + mv * s
    middleY = -mu * s + mv * c
    round = hypot(u.max() - u.min(), v.max() - v.min()) / 2
    lo[0] = lineX.min(); hi[0] = lineX.max()
    lo[1] = lineY.min(); hi[1] = lineY.max()
  }

  /** 1 / metres to the walls, the floor or the ceiling: nothing is behind them. [z] = the way up, [level] = the rest of it, [out] = to the wall. */
  private fun shellAt(z: Double, level: Double, out: Double) = max(level / out, if (z < 0) z / ground else z / ceiling)

  /** The pieces of [on] that hang together, as the first cell of each; -1 elsewhere. And how many cells each has. [round]: the last column meets the first. */
  private fun pieces(on: BooleanArray, w: Int, round: Boolean): Pair<IntArray, IntArray> {
    val up = IntArray(on.size) { it }
    fun top(k: Int): Int {
      var x = k
      while (up[x] != x) { up[x] = up[up[x]]; x = up[x] }
      return x
    }
    for (k in on.indices) {
      if (!on[k]) continue
      val right = if (k % w < w - 1) k + 1 else if (round) k - w + 1 else k
      if (on[right]) up[top(k)] = top(right)
      if (k + w < on.size && on[k + w]) up[top(k)] = top(k + w)
    }
    val size = IntArray(on.size)
    for (k in on.indices) if (on[k]) size[top(k)]++
    return IntArray(on.size) { if (on[it]) top(it) else -1 } to size
  }

  /** What is a wall, the floor or the ceiling, and what stands or lies in the room. Only that gets a surface of its own. */
  private fun sortOut() {
    val maybe = BooleanArray(gw * gh)
    for (i in 0 until gw) {
      val out = outline[i].toDouble()
      val close = ON_WALL + ON_WALL_FAR * out
      var last = -99
      for (j in gh - 1 downTo 0) {
        val k = j * gw + i
        val r = 1.0 / near[k]
        val z = dz[k] * r
        val gap = min(out, found[i].toDouble()) - sqrt(1.0 - dz[k] * dz[k]) * r // what lay on the wall before it was made straight still does
        val wall = gap < close || flat[k] >= 0 && closing[flat[k]] && gap < ON_PLANE
        val low = z < ground + ON_FLOOR + ON_FLOOR_FAR * r
        val top = z > ceiling - ON_FLOOR - ON_FLOOR_FAR * r
        // clothes on hooks, a bag, a shelf: the wall itself is right below it
        if (wall) last = j
        else if (last > 0 && last - j <= 4 && gap < HANG && z > HANG_LOW && !top) { hung[k] = true; last = j }
        maybe[k] = !(wall || low || top || hung[k])
      }
    }
    // Single cells don't count, and what is small would hang in the air: it is laid onto the wall
    for (j in 0 until gh) for (i in 0 until gw) {
      var n = 0
      for (y in -1..1) for (x in -1..1) if (maybe[at(j + y, i + x)]) n++
      thing[j * gw + i] = n >= 5 && shown[j * gw + i]
    }
    val (piece, size) = pieces(thing, gw, true)
    for (k in thing.indices) {
      if (thing[k] && size[piece[k]] < ISLAND) thing[k] = false
      val shell = shellAt(dz[k].toDouble(), sqrt(1.0 - dz[k] * dz[k]), outline[k % gw].toDouble()).toFloat()
      near[k] = if (thing[k]) max(near[k], shell) else shell
    }
    for (k in thing.indices) if (thing[k]) part[k] = THING
    outline.copyInto(wall)
  }

  /**
   * The surfaces of things as ln(1 / metres), one in front and one behind it where two meet. At its edge each goes on for two
   * cells, so that the edge itself can be drawn finer than the cells: the shader ends it where [truth] says that something else is seen.
   */
  private fun layers() {
    var q = FloatArray(gw * gh) { if (thing[it]) ln(near[it]) else Float.NaN }
    for (step in intArrayOf(1, 2, 4, 1)) { // calm, but not over an edge
      val was = q
      q = FloatArray(gw * gh) { Float.NaN }
      for (j in 0 until gh) for (i in 0 until gw) {
        val k = j * gw + i
        if (!thing[k]) continue
        val v = was[k]
        var s = v
        var n = 1f
        for (y in -1..1) for (x in -1..1) if (x != 0 || y != 0) {
          val o = was[at(j + y * step, i + x * step)]
          if (o.isNaN()) continue
          val e = (o - v) / CALM
          val c = max(0f, 1 - e * e)
          s += o * c * c
          n += c * c
        }
        q[k] = s / n
      }
    }
    val side = 2 * PAST + 1
    val value = FloatArray(side * side)
    val weight = FloatArray(side * side)
    val sorted = FloatArray(side * side)
    front.fill(Float.NaN)
    rear.fill(Float.NaN)
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      var n = 0
      for (y in -PAST..PAST) for (x in -PAST..PAST) {
        val o = q[at(j + y, i + x)]
        if (o.isNaN()) continue
        value[n] = o
        val w = 1 / (0.3f + y * y + x * x)
        weight[n++] = w * w
      }
      if (n == 0) continue
      value.copyInto(sorted, 0, 0, n)
      sorted.sort(0, n)
      // the largest step between the nearest and the furthest parts them
      var most = APART
      var edge = sorted[0]
      for (a in n - 1 downTo 1) if (sorted[a] - sorted[a - 1] > most) { most = sorted[a] - sorted[a - 1]; edge = sorted[a] }
      var s1 = 0f; var w1 = 0f; var s2 = 0f; var w2 = 0f
      for (a in 0 until n) if (value[a] >= edge) { s1 += value[a] * weight[a]; w1 += weight[a] } else { s2 += value[a] * weight[a]; w2 += weight[a] }
      var one = s1 / w1
      var two = if (w2 > 0) s2 / w2 else Float.NaN
      // where it was seen itself, it is what was seen
      if (thing[k]) { if (two.isNaN() || abs(q[k] - one) < abs(q[k] - two)) one = q[k] else two = q[k] }
      front[k] = one
      rear[k] = if (two.isNaN()) one else two
      twice[k] = !two.isNaN()
    }
  }

  /** The cell from (j, i) to the next row and column is part of the sheet [x]. The one behind is only there where there are two. */
  private fun whole(x: FloatArray, j: Int, i: Int): Boolean {
    if (j >= gh - 1) return false
    val a = j * gw + i
    val b = at(j, i + 1)
    val c = b + gw
    val d = a + gw
    if (x === rear && !(twice[a] || twice[b] || twice[c] || twice[d])) return false
    val hi = max(max(x[a], x[b]), max(x[c], x[d])) // not a number stays one
    return hi - min(min(x[a], x[b]), min(x[c], x[d])) < APART
  }

  /** For each place of the map: how far what one sees there is, on one of the surfaces that are drawn. For the shader, and for [blocks]. */
  private fun truth(full: FloatArray, w: Int, h: Int) {
    val could = Array(3) { FloatArray(w * h) }
    val most = Array(3) { FloatArray(w * h) }
    val which = ByteArray(w * h)
    val line = DoubleArray(w)
    val left = IntArray(w)
    val part = FloatArray(w)
    for (x in 0 until w) {
      val a = (x + 0.5) * 2 * Math.PI / w
      val c = (x + 0.5) * gw / w - 0.5
      left[x] = Math.floorMod(floor(c).toInt(), gw)
      part[x] = (c - floor(c)).toFloat()
      line[x] = if (freeX.isNotEmpty()) crossing(freeX, freeY, sin(a), cos(a)) else (outline[left[x]] * (1 - part[x]) + outline[(left[x] + 1) % gw] * part[x]).toDouble()
    }
    for (y in 0 until h) {
      val e = Math.toRadians(topDeg - (y + 0.5) * highDeg / h)
      val v = ((y + 0.5) * (gh - 1) / h).coerceIn(0.0, gh - 1.001)
      val j = v.toInt()
      val g = (v - j).toFloat()
      for (x in 0 until w) {
        val k = y * w + x
        val shell = ln(shellAt(sin(e), cos(e), line[x])).toFloat()
        val seen = ln(full[k] * sizes[((x + 0.5) * gw / w).toInt()])
        could[0][k] = shell
        most[0][k] = abs(shell - seen) - SHELL_FIRST
        val a = j * gw + left[x]
        val b = j * gw + (left[x] + 1) % gw
        for (n in 1..2) {
          val m = if (n == 1) front else rear
          most[n][k] = 9f
          if (!whole(m, j, left[x])) continue
          val f = part[x]
          val q = (m[a] * (1 - f) + m[b] * f) * (1 - g) + (m[a + gw] * (1 - f) + m[b + gw] * f) * g
          could[n][k] = q
          if (q > shell) most[n][k] = abs(q - seen)
        }
        var best = 0
        for (n in 1..2) if (most[n][k] < most[best][k]) best = n
        which[k] = best.toByte()
      }
    }
    // What most of its neighbours are: no single dots
    truthW = w
    truthH = h
    metres = FloatArray(w * h)
    standing = BooleanArray(w * h)
    val votes = IntArray(3)
    val out = ByteBuffer.allocateDirect(w * h * 2).order(ByteOrder.nativeOrder())
    for (y in 0 until h) for (x in 0 until w) {
      val k = y * w + x
      votes.fill(0)
      for (v in -1..1) for (u in -1..1) votes[which[(y + v).coerceIn(0, h - 1) * w + Math.floorMod(x + u, w)].toInt()]++
      var best = -1
      for (n in 0..2) if (most[n][k] < 9f && (best < 0 || votes[n] > votes[best])) best = n
      val q = could[max(best, 0)][k]
      metres[k] = exp(-q)
      standing[k] = q > could[0][k] + SHELL_FIRST
      out.putShort(((2 - q) / 5 * 65535).roundToInt().coerceIn(0, 65535).toShort())
    }
    out.position(0)
    truthMap = out
  }

  /** Grown by one cell, or, with [every], shrunk by one. Outside of the plan counts as full. */
  private fun next(on: BooleanArray, w: Int, h: Int, every: Boolean, corners: Boolean) = BooleanArray(on.size) { k ->
    val x = k % w
    val y = k / w
    var all = true
    var any = false
    for (v in -1..1) for (u in -1..1) {
      if (!corners && u != 0 && v != 0) continue
      if (x + u < 0 || x + u >= w || y + v < 0 || y + v >= h || on[k + v * w + u]) any = true else all = false
    }
    if (every) all else any
  }

  /**
   * Things from above. Only the side that faces the eye was seen, so each stands there as a block on the floor: as high as what
   * was seen of it, closed where one thing hides a piece of another, with the picture where it fits and a plain tone elsewhere.
   * Where no picture looked there is none.
   */
  private fun blocks() {
    val c = cos(axis)
    val s = sin(axis)
    val u = DoubleArray(lineX.size) { lineX[it] * c - lineY[it] * s }
    val v = DoubleArray(lineX.size) { lineX[it] * s + lineY[it] * c }
    planU = u.min()
    planV = v.min()
    val w = ((u.max() - planU) / BLOCK).toInt() + 1
    val h = ((v.max() - planV) / BLOCK).toInt() + 1
    planW = w
    planH = h
    var high = FloatArray(w * h)
    val low = BooleanArray(w * h)
    val sum = Array(3) { FloatArray(w * h) }
    val n = IntArray(w * h)
    val sines = DoubleArray(truthW) { sin((it + 0.5) * 2 * Math.PI / truthW) }
    val cosines = DoubleArray(truthW) { cos((it + 0.5) * 2 * Math.PI / truthW) }
    for (y in 0 until truthH) {
      val e = Math.toRadians(topDeg - (y + 0.5) * highDeg / truthH)
      val up = sin(e)
      val level = cos(e)
      val row = min(((y + 0.5) * (gh - 1) / truthH + 0.5).toInt(), gh - 1)
      for (x in 0 until truthW) {
        val k = y * truthW + x
        val m = row * gw + ((x + 0.5) * gw / truthW).toInt()
        if (!shown[m]) continue
        val r = metres[k]
        val z = (up * r - ground).toFloat()
        val rises = standing[k] && z > BLOCK_LOW
        if (!rises && (standing[k] || z >= 0.03f)) continue
        val px = sines[x] * level * r
        val py = cosines[x] * level * r
        val i = ((px * c - py * s - planU) / BLOCK).toInt().coerceIn(0, w - 1)
        val o = ((px * s + py * c - planV) / BLOCK).toInt().coerceIn(0, h - 1) * w + i
        if (!rises) { low[o] = true; continue }
        high[o] = max(high[o], z)
        n[o]++
        for (t in 0..2) sum[t][o] += own[t][m]
      }
    }
    // Closed over what is hidden; the walls count as full, so what stands at a wall reaches it
    val inside = BooleanArray(w * h) { k ->
      val a = (k % w + 0.5) * BLOCK + planU
      val b = (k / w + 0.5) * BLOCK + planV
      val x = a * c + b * s
      val y = -a * s + b * c
      val t = atan2(x, y) / (2 * Math.PI)
      hypot(x, y) < outline[((t - floor(t)) * gw).toInt() % gw]
    }
    var full = BooleanArray(w * h) { high[it] > 0f || !inside[it] }
    for (a in 0 until BLOCK_CLOSE) full = next(full, w, h, false, a % 2 == 0)
    for (a in 0 until BLOCK_CLOSE) full = next(full, w, h, true, a % 2 == 0)
    val on = BooleanArray(w * h) { inside[it] && (high[it] > 0f || full[it] && !low[it]) }
    val (piece, size) = pieces(on, w, false)
    for (k in on.indices) if (on[k] && size[piece[k]] < BLOCK_LEAST) on[k] = false
    // Heights: known ones calm, the others from round them
    val known = BooleanArray(w * h) { on[it] && high[it] > 0f }
    val near9 = FloatArray(9)
    repeat(2) {
      val was = high
      high = FloatArray(w * h) { k ->
        if (!known[k]) 0f else {
          var m = 0
          for (y in -1..1) for (x in -1..1) {
            if (k % w + x < 0 || k % w + x >= w || k / w + y < 0 || k / w + y >= h) continue
            if (known[k + y * w + x]) near9[m++] = was[k + y * w + x]
          }
          near9.sort(0, m)
          near9[(m - 1) / 2]
        }
      }
    }
    if (known.any { it }) fillFlat(high, w, h)
    // No pits: one can't look into what stands there
    var pit = FloatArray(w * h) { if (on[it]) high[it] else 0f }
    for (grow in booleanArrayOf(true, false)) for (a in 0 until BLOCK_PIT) {
      val was = pit
      pit = FloatArray(w * h) { k ->
        var m = was[k]
        for (y in -1..1) for (x in -1..1) {
          if (a % 2 == 1 && x != 0 && y != 0 || k % w + x < 0 || k % w + x >= w || k / w + y < 0 || k / w + y >= h) continue
          val o = was[k + y * w + x]
          m = if (grow) max(m, o) else min(m, o)
        }
        m
      }
    }
    for (k in on.indices) if (on[k] && !known[k]) high[k] = max(high[k], pit[k])
    repeat(BLOCK_CALM) {
      val was = high
      high = FloatArray(w * h) { k ->
        var t = was[k]
        var m = 1f
        fun look(o: Int) {
          if (!on[o]) return
          val e = (was[o] - was[k]) / BLOCK_STEP
          val by = max(0f, 1 - e * e)
          t += was[o] * by
          m += by
        }
        if (k % w < w - 1) look(k + 1)
        if (k % w > 0) look(k - 1)
        if (k + w < on.size) look(k + w)
        if (k >= w) look(k - w)
        t / m
      }
    }
    val most = (cut - ground - 0.05).toFloat()
    blockOn = on
    blockHigh = FloatArray(w * h) { if (on[it]) min(high[it], most) else 0f }
    // Its tone: that of what was seen there
    val mean = FloatArray(3) { t ->
      var a = 0.0
      var m = 0
      for (k in thing.indices) if (thing[k]) { a += own[t][k]; m++ }
      if (m > 0) (a / m).toFloat() else 0.4f
    }
    for (t in 0..2) {
      plainOf(sum[t], n, w, h, mean[t])
      var m = sum[t]
      repeat(6) { m = soften(m, w, h) }
      blockTone[t] = m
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

  /** The middle one of the first [n]. */
  private fun median(v: FloatArray, n: Int): Float {
    if (n == 0) return 0f
    v.sort(0, n)
    return if (n % 2 == 1) v[n / 2] else (v[n / 2 - 1] + v[n / 2]) / 2
  }

  /** Nothing is made up here: a plain tone, taken from the wall or the floor next to it, without any detail. */
  private fun colour(p: Picture) {
    val cells = gw * gh
    // the picture at each cell
    val fine = Array(3) { FloatArray(cells) }
    val known = shown
    val light = FloatArray(cells)
    for (j in 0 until gh) for (i in 0 until gw) {
      val y = min(j * p.h / (gh - 1), p.h - 1)
      val x = ((i + 0.5) * p.w / gw).toInt()
      val k = j * gw + i
      for (c in 0..2) { fine[c][k] = p.colour(x, y, c); light[k] += fine[c][k] / 3 }
    }
    val height = FloatArray(cells) { (dz[it] / near[it] - ground).toFloat() }
    val some = FloatArray(cells)
    fun usual(c: Int, on: BooleanArray): Float {
      var n = 0
      for (k in 0 until cells) if (on[k]) some[n++] = fine[c][k]
      if (n <= 12) { n = 0; for (k in 0 until cells) if (known[k]) some[n++] = fine[c][k] }
      return if (n == 0) 0.4f else median(some, n)
    }
    // the floor, from above. What is much darker than most of it gives no tone to places that nobody saw
    boxX = min(lo[0], middleX - round) - 0.1
    boxY = min(lo[1], middleY - round) - 0.1
    boxW = max(hi[0], middleX + round) + 0.1 - boxX
    boxH = max(hi[1], middleY + round) + 0.1 - boxY
    var m = 0
    for (k in 0 until cells) if (!thing[k] && height[k] < 0.02f && known[k]) some[m++] = light[k]
    val floorLight = median(some, m)
    val count = IntArray(PLAN * PLAN)
    val ok = BooleanArray(cells)
    fun planAt(k: Int) =
      ((dy[k] / near[k] - boxY) / boxH * PLAN).toInt().coerceIn(0, PLAN - 1) * PLAN + ((dx[k] / near[k] - boxX) / boxW * PLAN).toInt().coerceIn(0, PLAN - 1)
    for (k in 0 until cells) {
      val px = dx[k] / near[k]
      val py = dy[k] / near[k]
      val at = planAt(k)
      ok[k] = !thing[k] && height[k] < 0.02f && known[k] && light[k] > DARK * floorLight && hypot(px, py) < outline[k % gw] * 0.95f &&
        (-FLOOR_AWAY..FLOOR_AWAY).all { y -> (-FLOOR_AWAY..FLOOR_AWAY).all { x -> !thing[at(k / gw + y, k % gw + x)] } }
      if (ok[k]) { count[at]++; for (c in 0..2) low[c][at] += fine[c][k] }
      if (thing[k] && height[k] > 0.15f && height[k] < 1.3f) low[3][at] = 1f
    }
    // A map can put the real floor a little too high, and then nearly nothing is at its height: what is flat and low counts as well
    val raised = count.count { it > 0 } * boxW * boxH / count.size < FLOOR_AREA
    if (raised) {
      for (k in 0 until cells) {
        if (!known[k] || nz[k] <= FLOOR_FLAT || height[k] < 0.02f || height[k] >= FLOOR_RAISED) continue
        val at = planAt(k)
        count[at]++
        for (c in 0..2) low[c][at] += fine[c][k]
      }
    }
    val none = BooleanArray(cells)
    floorTone(count, FloatArray(3) { usual(it, none) }, raised)
    for (c in 0..2) repeat(3) { low[c] = soften(low[c], PLAN, PLAN) }
    repeat(2) { low[3] = soften(low[3], PLAN, PLAN) }
    // the walls, by direction and height. A dark thing on them, or a window at night, doesn't go on beyond itself
    m = 0
    for (k in 0 until cells) {
      val level = sqrt(1 - dz[k] * dz[k])
      ok[k] = !thing[k] && !hung[k] && height[k] > 0.12f && dz[k] / near[k] < ceiling - 0.05 && known[k] && level / near[k] > outline[k % gw] * 0.98f
      if (ok[k]) some[m++] = light[k]
    }
    val wallLight = median(some, m)
    val seen = IntArray(WALL_ROWS * SIDES)
    val high = (ceiling - ground).toFloat()
    for (k in 0 until cells) {
      if (!ok[k]) continue
      if (light[k] <= DARK * wallLight) { ok[k] = false; continue }
      val at = (height[k] / high * WALL_ROWS).toInt().coerceIn(0, WALL_ROWS - 1) * SIDES + k % gw * SIDES / gw
      seen[at]++
      for (c in 0..2) wallTone[c][at] += fine[c][k]
    }
    val every = FloatArray(3) { usual(it, ok) }
    // High above everything that was seen it becomes the tone of all walls
    val top = IntArray(SIDES) { s -> max(0, (WALL_ROWS - 1 downTo 0).firstOrNull { seen[it * SIDES + s] > 0 } ?: 0) }
    for (c in 0..2) {
      plainOf(wallTone[c], seen, SIDES, WALL_ROWS, every[c])
      for (k in seen.indices) {
        val rise = ((k / SIDES - top[k % SIDES]) / (WALL_PLAIN / high * WALL_ROWS)).coerceIn(0f, 1f)
        wallTone[c][k] = wallTone[c][k] * (1 - rise) + every[c] * rise
      }
      repeat(WALL_SOFT) {
        val t = wallTone[c]
        val a = FloatArray(t.size) { k -> (t[if (k >= SIDES) k - SIDES else k] + 2 * t[k] + t[if (k + SIDES < t.size) k + SIDES else k]) / 4 }
        wallTone[c] = FloatArray(t.size) { k ->
          val row = k - k % SIDES
          (a[row + Math.floorMod(k % SIDES - 1, SIDES)] + 2 * a[k] + a[row + (k + 1) % SIDES]) / 4
        }
      }
    }
    // The wall and the floor next to a thing go on behind it: for the narrow strip one sees when the eye leans
    val free = IntArray(cells)
    for (j in 0 until gh) for (i in 0 until gw) {
      val k = j * gw + i
      if (!known[k] || hung[k] || light[k] <= DARK * (if (height[k] < 0.02f) floorLight else wallLight)) continue
      if ((-2..2).all { y -> (-2..2).all { x -> !thing[at(j + y, i + x)] } }) free[k] = 1
    }
    val out = ByteBuffer.allocateDirect(cells * 4).order(ByteOrder.nativeOrder())
    for (c in 0..2) {
      val b = FloatArray(cells) { if (free[it] > 0) fine[c][it] else 0f }
      plainOf(b, free, gw, gh, every[c])
      var t = b
      repeat(4) { t = soften(t, gw, gh) }
      for (k in 0 until cells) out.put(k * 4 + c, ((if (free[k] > 0) b[k] else t[k]) * 255).roundToInt().coerceIn(0, 255).toByte())
    }
    for (k in 0 until cells) out.put(k * 4 + 3, -1)
    beside = out
    // Things: their own colour, softened, for where the picture ends
    var w = FloatArray(cells) { if (known[it]) 1f else 0f }
    repeat(4) { w = soften(w, gw, gh) }
    for (c in 0..2) {
      var t = FloatArray(cells) { if (known[it]) fine[c][it] else 0f }
      repeat(4) { t = soften(t, gw, gh) }
      for (k in 0 until cells) own[c][k] = t[k] / max(w[k], 1e-3f) * min(1f, w[k] * 1e3f)
    }
  }

  /**
   * The plain tone of the floor, from the sums in [low] and how many cells are in each. A floor has one colour and shows it in many
   * places: so that colour counts that most places of the plan agree on, a calm one rather than a loud one, and what differs from it is
   * something that lies there. The front of a bed that the map puts at the height of the floor is such a thing: until 29 December 2026
   * its red went on over the whole floor, because next to nothing of the real one was seen. The less floor was seen, and the less it
   * agrees, the more it becomes [every], the middle tone of the whole picture, darker and with little colour. [raised]: flat places above the
   * floor were counted too. That can be the top of a bed, so a colour that cloth has and floors hardly ever, red, violet or blue, is not believed.
   */
  private fun floorTone(count: IntArray, every: FloatArray, raised: Boolean) {
    val g = every[0] * 0.3f + every[1] * 0.6f + every[2] * 0.1f
    val other = FloatArray(3) { (g + (every[it] - g) * FLOOR_CALM) * DARK }
    val at = count.indices.filter { count[it] > 0 }.toIntArray()
    if (at.isEmpty()) { for (c in 0..2) low[c].fill(other[c]); return }
    val c = Array(3) { m -> FloatArray(at.size) { low[m][at[it]] / count[at[it]] } }
    val light = FloatArray(at.size) { (c[0][it] + c[1][it] + c[2][it]) / 3 }
    val warm = FloatArray(at.size) { (c[0][it] - c[1][it]) / max(light[it], 0.02f) }
    val cold = FloatArray(at.size) { (c[1][it] - c[2][it]) / max(light[it], 0.02f) }
    fun off(a: Int, b: Int): Float {
      val x = warm[a] - warm[b]
      val y = cold[a] - cold[b]
      return (x * x + y * y) / (FLOOR_SAME * FLOOR_SAME)
    }
    var best = 0
    var most = -1f
    for (a in at.indices) {
      var votes = 0f
      for (b in at.indices) votes += max(0f, 1 - off(a, b))
      val top = max(c[0][a], max(c[1][a], c[2][a]))
      votes *= 1 - FLOOR_MILD * (top - min(c[0][a], min(c[1][a], c[2][a]))) / max(top, 0.02f)
      if (votes > most) { most = votes; best = a }
    }
    val mine = at.indices.filter { off(best, it) < 1 }
    val some = FloatArray(mine.size)
    fun middle(v: FloatArray): Float { for (k in mine.indices) some[k] = v[mine[k]]; return median(some, mine.size) }
    val one = FloatArray(3) { middle(c[it]) }
    val usual = middle(light)
    val area = (mine.size * boxW * boxH / count.size).toFloat()
    val cloth = if (raised) ((one[0] + one[2]) / 2 - one[1]) / max(one.max(), 0.02f) else 0f
    val sure = min(1f, area / FLOOR_AREA) * ((mine.size / at.size.toFloat() - FLOOR_LEAST) / (FLOOR_MOST - FLOOR_LEAST)).coerceIn(0f, 1f) *
      (2 - cloth / FLOOR_CLOTH).coerceIn(0f, 1f)
    val use = mine.filter { light[it] > DARK * usual && light[it] < usual / DARK }
    val kept = IntArray(count.size)
    for (k in use) kept[at[k]] = 1
    for (m in 0..2) {
      low[m].fill(0f)
      for (k in use) low[m][at[k]] = c[m][k]
      plainOf(low[m], kept, PLAN, PLAN, one[m])
      for (k in low[m].indices) low[m][k] = (low[m][k] + one[m]) / 2 * sure + other[m] * (1 - sure)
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

  private fun mix(c: FloatArray, light: Float) = mix(c[0], c[1], c[2], light)

  private fun weave() {
    val p = Points()
    val t = Triangles()
    shell(p, t)
    blockFaces(p, t)
    sheet(p, t, front)
    sheet(p, t, rear)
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

  /** The surfaces of things, for inside: [layers]. */
  private fun sheet(p: Points, t: Triangles, x: FloatArray) {
    val place = Array(3) { c -> val d = if (c == 0) dx else if (c == 1) dy else dz; FloatArray(gw * gh) { d[it] / exp(x[it]) } }
    val sum = Array(3) { FloatArray(gw * gh) }
    val index = IntArray(gw * gh) { -1 }
    val cells = ArrayList<Int>()
    for (j in 0 until gh - 1) for (i in 0 until gw) {
      if (!whole(x, j, i)) continue
      val a = j * gw + i
      val b = at(j, i + 1)
      cells.add(a)
      val c = b + gw
      val d = a + gw
      val ux = place[0][b] - place[0][d]; val uy = place[1][b] - place[1][d]; val uz = place[2][b] - place[2][d]
      val vx = place[0][a] - place[0][c]; val vy = place[1][a] - place[1][c]; val vz = place[2][a] - place[2][c]
      for (k in intArrayOf(a, b, c, d)) {
        sum[0][k] += uy * vz - uz * vy
        sum[1][k] += uz * vx - ux * vz
        sum[2][k] += ux * vy - uy * vx
      }
    }
    fun point(k: Int): Int {
      if (index[k] >= 0) return index[k]
      val s = sum[0][k] * place[0][k] + sum[1][k] * place[1][k] + sum[2][k] * place[2][k]
      val l = max(sqrt(sum[0][k] * sum[0][k] + sum[1][k] * sum[1][k] + sum[2][k] * sum[2][k]), 1e-12f) * if (s > 0) -1 else 1
      val lift = ((place[2][k] - ground.toFloat()) / 0.7f).coerceIn(0f, 1f)
      val light = LOW_LIGHT + (1 - LOW_LIGHT) * lift * (2 - lift)
      index[k] = p.add(place[0][k], place[1][k], place[2][k], sum[0][k] / l, sum[1][k] / l, sum[2][k] / l, THING, mix(own[0][k], own[1][k], own[2][k], light))
      return index[k]
    }
    for (a in cells) {
      val b = at(a / gw, a % gw + 1)
      val c = b + gw
      val d = a + gw
      // The diagonal that bends less
      if (abs(exp(x[a]) - exp(x[c])) < abs(exp(x[b]) - exp(x[d]))) {
        t.add(point(a), point(d), point(c)); t.add(point(a), point(c), point(b))
      } else {
        t.add(point(a), point(d), point(b)); t.add(point(b), point(d), point(c))
      }
    }
  }

  /** The tops and the sides of the [blocks], for above. */
  private fun blockFaces(p: Points, t: Triangles) {
    val w = planW
    val h = planH
    fun on(y: Int, x: Int) = y in 0 until h && x in 0 until w && blockOn[y * w + x]
    fun high(y: Int, x: Int) = if (y in 0 until h && x in 0 until w) blockHigh[y * w + x] else 0f
    // The outline is drawn round, not in steps. Corners: row y, column x of the lines between the cells
    val wide = w + 1
    var gx = FloatArray(wide * (h + 1)) { (it % wide).toFloat() }
    var gy = FloatArray(wide * (h + 1)) { (it / wide).toFloat() }
    val rim = (0 until wide * (h + 1)).filter { k ->
      val y = k / wide
      val x = k % wide
      val n = (if (on(y - 1, x - 1)) 1 else 0) + (if (on(y - 1, x)) 1 else 0) + (if (on(y, x - 1)) 1 else 0) + if (on(y, x)) 1 else 0
      n in 1..3
    }
    repeat(BLOCK_ROUND) {
      val ox = gx.copyOf()
      val oy = gy.copyOf()
      for (k in rim) {
        val y = k / wide
        val x = k % wide
        var sx = gx[k] * 2
        var sy = gy[k] * 2
        var n = 2f
        fun take(o: Int) { sx += gx[o]; sy += gy[o]; n++ }
        if (on(y - 1, x) != on(y, x)) take(k + 1)
        if (on(y - 1, x - 1) != on(y, x - 1)) take(k - 1)
        if (on(y, x - 1) != on(y, x)) take(k + wide)
        if (on(y - 1, x - 1) != on(y - 1, x)) take(k - wide)
        ox[k] = sx / n
        oy[k] = sy / n
      }
      gx = ox
      gy = oy
    }
    // Which way the outline looks: how full it is round each place, three times the mean of 3 x 3, with 3 empty cells round the plan
    val sw = w + 6
    var full = FloatArray(sw * (h + 6)) { if (on(it / sw - 3, it % sw - 3)) 1f else 0f }
    repeat(3) {
      val was = full
      full = FloatArray(was.size) { k ->
        var s = 0f
        for (y in -1..1) for (x in -1..1) if (k % sw + x in 0 until sw && k + y * sw in was.indices) s += was[k + y * sw + x]
        s / 9
      }
    }
    fun slope(y: Int, x: Int, across: Boolean): Float {
      val k = (y + 2) * sw + x + 2
      val a = full[k] - full[k + sw + 1]
      val b = full[k + sw] - full[k + 1]
      return if (across) a + b else a - b
    }
    val cs = cos(axis).toFloat()
    val sn = sin(axis).toFloat()
    val foot = ground.toFloat()
    fun add(k: Int, z: Float, nu: Float, nv: Float, nz: Float, colour: Int): Int {
      val u = (gx[k] * BLOCK + planU).toFloat()
      val v = (gy[k] * BLOCK + planV).toFloat()
      return p.add(u * cs + v * sn, -u * sn + v * cs, z + foot, nu * cs + nv * sn, -nu * sn + nv * cs, nz, BLOCK_KIND, colour)
    }
    val downOf = intArrayOf(0, 0, 1, 1)
    val rightOf = intArrayOf(0, 1, 1, 0)
    val stepDown = intArrayOf(-1, 0, 1, 0)
    val stepRight = intArrayOf(0, 1, 0, -1)
    val z = FloatArray(4)
    val corner = IntArray(4)
    val tone = FloatArray(3)
    for (j in 0 until h) for (i in 0 until w) {
      if (!on(j, i)) continue
      val me = high(j, i)
      // the height of a corner: the mean of the cells there that belong to the same top
      for (k in 0..3) {
        var s = 0f
        var n = 0
        for (b in -1..0) for (a in -1..0) {
          val y = j + downOf[k] + b
          val x = i + rightOf[k] + a
          if (on(y, x) && abs(high(y, x) - me) < BLOCK_STEP) { s += high(y, x); n++ }
        }
        z[k] = s / max(n, 1)
        corner[k] = (j + downOf[k]) * wide + i + rightOf[k]
      }
      for (c in 0..2) tone[c] = blockTone[c][j * w + i]
      quiet(tone)
      // rather flat: what isn't known shows no facets
      val ux = gx[corner[1]] - gx[corner[3]]; val uy = gy[corner[1]] - gy[corner[3]]; val uz = z[1] - z[3]
      val vx = gx[corner[2]] - gx[corner[0]]; val vy = gy[corner[2]] - gy[corner[0]]; val vz = z[2] - z[0]
      var nz = ux * vy - uy * vx
      val sign = if (nz < 0) -1 else 1
      var nx = (uy * vz - uz * vy) * sign / BLOCK.toFloat()
      var ny = (uz * vx - ux * vz) * sign / BLOCK.toFloat()
      nz = nz * sign / 0.5f
      val l = max(sqrt(nx * nx + ny * ny + nz * nz), 1e-9f)
      nx /= l; ny /= l; nz /= l
      val plain = mix(tone, 1f)
      val first = add(corner[0], z[0], nx, ny, nz, plain)
      for (k in 1..3) add(corner[k], z[k], nx, ny, nz, plain)
      t.add(first, first + 1, first + 2)
      t.add(first, first + 2, first + 3)
      for (n in 0..3) {
        val o = high(j + stepDown[n], i + stepRight[n])
        if (on(j + stepDown[n], i + stepRight[n]) && me - o < BLOCK_STEP) continue
        val two = (n + 1) % 4
        var from = 0
        for (k in 0..3) { // along the top, and back at the foot
          val e = if (k == 0 || k == 3) n else two
          val y = j + downOf[e]
          val x = i + rightOf[e]
          val su = slope(y, x, true) + 0.02f * stepRight[n]
          val sv = slope(y, x, false) + 0.02f * stepDown[n]
          val ll = max(hypot(su, sv), 1e-9f)
          val at = if (k < 2) z[e] else o
          val q = add(corner[e], at, su / ll, sv / ll, 0f, mix(tone, LOW_LIGHT + (1 - LOW_LIGHT) * (at / 0.5f).coerceIn(0f, 1f)))
          if (k == 0) from = q
        }
        t.add(from, from + 1, from + 2)
        t.add(from, from + 2, from + 3)
      }
    }
  }

  /** The tone of the wall in a direction (0..1) and at a height (0..1). */
  private fun wallAt(turn: Double, high: Double, out: FloatArray) {
    val x = turn * SIDES - 0.5
    val i = floor(x).toInt()
    val f = (x - i).toFloat()
    val y = (high * WALL_ROWS - 0.5).coerceIn(0.0, WALL_ROWS - 1.001)
    val j = y.toInt()
    val g = (y - j).toFloat()
    val a = Math.floorMod(i, SIDES)
    val b = Math.floorMod(i + 1, SIDES)
    for (c in 0..2) {
      val t = wallTone[c]
      out[c] = (t[j * SIDES + a] * (1 - f) + t[j * SIDES + b] * f) * (1 - g) + (t[(j + 1) * SIDES + a] * (1 - f) + t[(j + 1) * SIDES + b] * f) * g
    }
    quiet(out)
  }

  /**
   * The room itself, closed and flat: floor, walls up to one height and ceiling, with the picture where it lies on them and else the
   * plain tone. From above also the cut edge of the walls, and the plate it all stands on.
   */
  private fun shell(p: Points, t: Triangles) {
    val m = lineX.size
    val x = FloatArray(m) { lineX[it].toFloat() }
    val y = FloatArray(m) { lineY[it].toFloat() }
    val turn = DoubleArray(m) { val a = atan2(lineX[it], lineY[it]) / (2 * Math.PI); a - floor(a) }
    val free = (0 until m).filter { !lineHid[it] }.toIntArray()
    val bottom = ground.toFloat()
    val top = ceiling.toFloat()
    // each piece of wall looks inwards, and where two meet the edge is as thick as elsewhere
    val inX = FloatArray(m)
    val inY = FloatArray(m)
    for (s in 0 until m) {
      val o = (s + 1) % m
      val l = max(hypot(x[o] - x[s], y[o] - y[s]), 1e-9f)
      inX[s] = (y[o] - y[s]) / l
      inY[s] = -(x[o] - x[s]) / l
    }
    val outX = FloatArray(m)
    val outY = FloatArray(m)
    for (s in 0 until m) {
      val b = (s + m - 1) % m
      val u = -(inX[s] + inX[b])
      val v = -(inY[s] + inY[b])
      val by = WALL_THICK / max(0.35f, -(u * inX[s] + v * inY[s]))
      outX[s] = x[s] + u * by
      outY[s] = y[s] + v * by
    }
    rimX = outX
    rimY = outY
    /** Rows of points, joined all the way round, or only those of [on]. The first point of the last row. */
    fun strip(rows: Int, on: IntArray?, ring: (Int, Int) -> Unit): Int {
      var was = 0
      for (r in 0 until rows) {
        val now = p.n
        for (s in 0 until m) ring(r, s)
        if (r > 0) for (n in 0 until (on?.size ?: m)) {
          val s = if (on == null) n else on[n]
          val o = if (on == null) (n + 1) % m else on[(n + 1) % on.size]
          t.add(was + s, now + s, now + o)
          t.add(was + s, now + o, was + o)
        }
        was = now
      }
      return was
    }
    /** From the middle outwards, and then the corners that the eye doesn't see. */
    fun fan(rows: Int, ring: (Int, Int) -> Unit) {
      val last = strip(rows, free, ring)
      for (s in 0 until m) if (lineHid[s]) t.add(last + (s + m - 1) % m, last + s, last + (s + 1) % m)
    }
    val rings = floatArrayOf(0f, 0.15f, 0.3f, 0.45f, 0.6f, 0.75f, 0.88f, 1f)
    val g = FloatArray(4)
    fan(rings.size) { r, s ->
      floorAt((x[s] * rings[r]).toDouble(), (y[s] * rings[r]).toDouble(), g)
      quiet(g)
      p.add(x[s] * rings[r], y[s] * rings[r], bottom, 0f, 0f, 1f, FLOOR, mix(g, 1 - CONTACT * g[3]))
    }
    // The walls: each piece has its own two ends, so that corners are sharp
    val c = FloatArray(3)
    fun ends(kind: Float, z: Float, xs: FloatArray, ys: FloatArray, colour: (Int) -> Int): Int {
      val from = p.n
      for (s in 0 until m) for (e in intArrayOf(s, (s + 1) % m)) p.add(xs[e], ys[e], z, inX[s], inY[s], 0f, kind, colour(e))
      return from
    }
    fun join(a: Int, b: Int) {
      for (s in 0 until m) { t.add(a + 2 * s, b + 2 * s, b + 2 * s + 1); t.add(a + 2 * s, b + 2 * s + 1, a + 2 * s + 1) }
    }
    var was = 0
    for (k in 0..WALL_ROWS) {
      val f = k / WALL_ROWS.toFloat()
      val light = LOW_LIGHT + (1 - LOW_LIGHT) * min(1f, f * 3)
      val now = ends(WALL, bottom + (top - bottom) * f, x, y) { e -> wallAt(turn[e], f.toDouble(), c); mix(c, light) }
      if (k > 0) join(was, now)
      was = now
    }
    // The ceiling, only from inside: a little darker, so that one sees where the wall ends
    val over = Array(m) { s -> FloatArray(3).also { wallAt(turn[s], 1.0, it); for (k in 0..2) it[k] *= TOP_LIGHT } }
    val mean = FloatArray(3) { k -> over.sumOf { it[k].toDouble() }.toFloat() / m }
    fan(3) { r, s ->
      val f = if (r == 0) 0f else if (r == 1) 0.6f else 1f
      val u = if (r == 0) 0f else if (r == 1) 0.35f else 1f
      for (k in 0..2) c[k] = over[s][k] * u + mean[k] * (1 - u)
      p.add(x[s] * f, y[s] * f, top, 0f, 0f, -1f, INSIDE_ONLY, mix(c, 1f))
    }
    // From above only
    val cap = mix(CAP, CAP * 1.02f, CAP, 1f)
    val edge = cut.toFloat()
    join(ends(WALL_EDGE, edge, x, y) { cap }, ends(WALL_EDGE, edge, outX, outY) { cap })
    val rim = mix(PLATE * 1.5f, PLATE * 1.62f, PLATE * 1.56f, 1f)
    strip(2, null) { r, s -> p.add(if (r == 0) x[s] else outX[s], if (r == 0) y[s] else outY[s], bottom, 0f, 0f, 1f, GROUND_PLATE, rim) }
    val plate = mix(PLATE, PLATE * 1.08f, PLATE * 1.04f, 1f)
    strip(2, null) { r, s ->
      val l = max(hypot(outX[s] - x[s], outY[s] - y[s]), 1e-9f)
      p.add(outX[s], outY[s], bottom - PLATE_THICK * r, (outX[s] - x[s]) / l, (outY[s] - y[s]) / l, 0f, GROUND_PLATE, plate)
    }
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
    /** What hangs on a wall: at most this far in front of it, higher than that, with the wall itself below. */
    private const val HANG = 0.5
    private const val HANG_LOW = -0.5
    /**
     * Metres: a wardrobe is deeper than this, and what is left beside it wider than that. A curtain in front of its wall looks the same
     * to the depth model, only narrower: one real room had .65 deep and .6 wide where the wall is straight. To be looked at with more rooms.
     */
    private const val NICHE = 0.45f
    private const val NICHE_WIDE = 0.8
    /** And this deep at most: further off is the next room, or a hall. True alcoves are found by [alcoves]. */
    private const val NICHE_MOST = 1.2f
    /** The lines a wall may have, metres from the eye, and how far off the plan may be: metres and part of the distance. */
    private const val OFF_LEAST = 0.4
    private const val OFF_STEP = 0.05
    private const val OFF_NEAR = 0.05
    private const val OFF_FAR = 0.04
    private const val OFF_MOST = 5.0
    /** What another wall costs, in directions of 0.7 degrees that are off by one; and what is the same wall, metres. */
    private const val OFF_TURN = 14.0
    private const val OFF_SAME = 0.35
    private const val OFF_SHORT = 0.3
    /** So close, metres, has this part of the plan to be, or the room stays as it was found. */
    private const val OFF_FITS = 0.25
    private const val OFF_PART = 0.75
    private const val OFF_CORNER = 5.0
    /** Metres, and part of the distance: so close to a wall and to the floor it is one. A cell of the wall's own plane may be further off. */
    private const val ON_WALL = 0.07
    private const val ON_WALL_FAR = 0.05
    private const val ON_PLANE = 0.35
    private const val ON_FLOOR = 0.05
    private const val ON_FLOOR_FAR = 0.02
    /** Things: neighbours whose distance differs by less than this (ln) smooth each other, a step of more is an edge, and cells they go on past it. */
    private const val CALM = 0.12f
    private const val APART = 0.14f
    private const val PAST = 2
    private const val SHELL_FIRST = 0.02f
    /** Metres above the eye: the ceiling, when nobody saw it. */
    private const val CEILING = 1.1
    private const val WALL_ROWS = 12
    /** Metres above the last thing seen on a wall: there it has the tone of all walls. */
    private const val WALL_PLAIN = 0.9f
    /** Blocks, how things look from above: size of a cell and the least height, metres; cells they close over; the least cells; a step, metres. */
    private const val BLOCK = 0.05
    private const val BLOCK_LOW = 0.08f
    private const val BLOCK_CLOSE = 5
    private const val BLOCK_LEAST = 12
    private const val BLOCK_STEP = 0.14f
    private const val BLOCK_CALM = 6
    private const val BLOCK_PIT = 7
    /** Part of the usual brightness of the walls or the floor: what is darker gives no tone to places that nobody saw. */
    private const val DARK = 0.6f
    /**
     * The tone of the floor. Cells to the next thing. How far the colour of two places may be apart, as (red - green, green - blue) for a
     * light of 1, and what a place loses for being all colour. m2 of one colour, and the part of all that is at the height of the floor:
     * with less than the least nobody saw the floor. And the colour that is left then.
     */
    private const val FLOOR_AWAY = 2
    private const val FLOOR_SAME = 0.35f
    private const val FLOOR_MILD = 0.5f
    private const val FLOOR_AREA = 0.4f
    /** With less than that at the height of the floor: up to so many metres above it, what looks up at least this much. */
    private const val FLOOR_RAISED = 0.45f
    private const val FLOOR_FLAT = 0.85f
    /** Part of its light by which green is less than red and blue there: up to this it can be a floor, at twice as much it is cloth. */
    private const val FLOOR_CLOTH = 0.1f
    private const val FLOOR_LEAST = 0.35f
    private const val FLOOR_MOST = 0.65f
    private const val FLOOR_CALM = 0.35f
    private const val BLOCK_ROUND = 4
    private const val WALL_SOFT = 4
    private const val TOP_LIGHT = 0.95f
    /** Cells: a smaller piece that touches nothing is laid onto the wall. 90 = about 6 x 7 degrees. */
    private const val ISLAND = 90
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
    /** Cells of the floor's colours: about 10 cm. */
    private const val PLAN = 48
    /** Seen from above: how much darker the floor is next to things, and how light the foot of a wall is. */
    private const val CONTACT = 0.45f
    const val LOW_LIGHT = 0.82f
    /** What nobody saw: this light, and this part of the colour. */
    const val QUIET = 0.97f
    const val QUIET_COLOUR = 0.92f
    /** The cut edge of the walls and the plate, metres and grey. */
    const val WALL_THICK = 0.08f
    const val CAP = 0.66f
    const val PLATE = 0.12f
    const val PLATE_THICK = 0.09f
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
    private const val BLOCK_KIND = 0.6f
    private const val FLOOR = 0.45f
    private const val WALL = 0.35f
    private const val INSIDE_ONLY = 0.25f
    private const val WALL_EDGE = 0.15f
    private const val GROUND_PLATE = 0.05f

    /** Metres, part of the distance, and part of 1 / distance from which a step is a jump; and how much larger than the step next to it. */
    private const val JUMP = 0.16f
    private const val JUMP_FAR = 0.05f
    private const val JUMP_PART = 0.05f
    private const val JUMP_CALM = 2.5f
    /** Metres the eye leans at most, and the part of the way to the closest thing. The plan allows 0.4. */
    private const val LEAN = 0.22
    private const val LEAN_PART = 0.25
    private const val LEANS = 72
    private const val HIT_STEPS = 96
    /** Metres. */
    private const val HIDE_STEP = 0.05
    private const val HIDE_LEAST = 0.04
    /** Metres: the steps of [covered], how far it looks, and how much of the way may be inside a block. */
    private const val COVER_STEP = 0.02
    private const val COVER_FAR = 5.0
    private const val COVER_MOST = 0.3
    /** Of [cutAway]: how much a wall looks to the side, and metres from the wall to what still belongs to it. */
    private const val UPRIGHT = 0.5
    private const val NEAR_WALL = 0.5
    /** Metres: so far ahead a look from above, 54 degrees down, comes from the cut to the floor. */
    private const val BEFORE_WALL = 1.7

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

    /**
     * Nothing is drawn round a place under the ceiling, [gap] metres from the wall, so what is behind it says where it is. From the
     * middle of the room that is this wall; from over the wall it would be the floor, as if it lay there. Far from the wall it always is.
     */
    fun inTheAir(place: DoubleArray, from: DoubleArray, gap: Double) =
      gap < BEFORE_WALL && place[0] * (from[0] - place[0]) + place[1] * (from[1] - place[1]) > 0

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

    /** Means, from sums and counts; where nothing is known what is round it, or [other] when hardly anything is. */
    private fun plainOf(sum: FloatArray, n: IntArray, w: Int, h: Int, other: Float) {
      if (n.count { it > 0 } <= 12) { sum.fill(other); return }
      for (k in sum.indices) sum[k] = if (n[k] > 0) max(sum[k] / n[k], 1e-3f) else 0f
      fill(sum, w, h)
    }

    /** [fill] for a plan, that doesn't go round. */
    private fun fillFlat(q: FloatArray, w: Int, h: Int) {
      val wide = FloatArray(2 * w * h) { if (it % (2 * w) < w) q[it / (2 * w) * w + it % (2 * w)] else 0f }
      fill(wide, 2 * w, h)
      for (k in q.indices) q[k] = wide[k / w * 2 * w + k % w]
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
  /** [program] with the real floor of a room ([floorFrag]): made for the first room that has one */
  private var floored: GlProgram? = null
  /** [program] with the round picture of the inside view ([roundFrag]): made for the first room that has one */
  private var rounded: GlProgram? = null
  private var roundOff = false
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
    floored = null
    rounded = null
    roundOff = false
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
    floored = null
    rounded = null
    forget()
  }

  /** False: this phone draws rooms with the plain floor only. */
  fun canFloor(): Boolean {
    if (floored == null) floored = floorFrag()?.let { GlProgram(MESH_VERT, it) }
    return floored != null
  }

  /** False: this phone, or a changed text above, draws rooms without it. Asked once, a refusal is remembered. */
  fun canRound(): Boolean {
    if (rounded == null && !roundOff) {
      try {
        rounded = roundFrag()?.let { GlProgram(MESH_VERT, it) }
      } catch (e: Exception) {
        Log.w("GLINT_PANO", "the round picture stays inside: ${e.message}")
      }
      roundOff = rounded == null
    }
    return rounded != null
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

  /** Draws into the view, which has been wiped. [set] fills in the uniforms and textures of [MESH_FRAG], with a [floor] also those of [floorFrag], [round] those of [roundFrag]. */
  fun draw(width: Int, height: Int, floor: Boolean, round: Boolean = false, set: (GlProgram) -> Unit) {
    val p = (if (floor) floored else program) ?: return
    draw(width, height, if (round) rounded ?: p else p, set)
  }

  private fun draw(width: Int, height: Int, p: GlProgram, set: (GlProgram) -> Unit) {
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
 * Kinds: .85 things for inside, .6 things for above, .45 the floor, .35 the walls, .25 the ceiling, only from inside, .15 the cut
 * edge of the walls (it rides on the cut, Ce), .05 the plate. The room itself is pushed back by 6 cm in depth only, so it never shows
 * through what lies on it.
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
 * The picture by direction, as in [PANO_FRAG], on the surface. Tr = how far what is seen in each direction is, Tx = its size: only what
 * is there has the picture, so the edges of things are as fine as that map. Fl = the tone behind things, X that of walls and floor:
 * plain, without detail, and never with the layer of what was looked at (Ly). Cl = how much is left out from above (0 inside, 1 from
 * above): the walls that face away from us. Ce = the height above which nothing is drawn.
 */
internal const val MESH_FRAG = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;precision highp sampler2DShadow;
in vec3 vD;in vec3 vN;in float vK;in vec4 vX;uniform sampler2D Pv,Sh,Se,Fl;uniform sampler2DShadow Tr;uniform vec3 P0,Rc;uniform vec2 Bd,Tx;
uniform float Eg,Fd,Rv,Ex,Ly,Cu,Ab,Op,Cl,Ce,Cv[72];out vec4 O;
const float TAU=6.2831853;
float cov(float a){float x=fract(a+1.)*72.,f=fract(x);int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
float beyond(vec2 p,float r,float w){vec2 t=w/Tx;return .25*(texture(Tr,vec3(p+vec2(-.75,-.75)*t,r))+texture(Tr,vec3(p+vec2(.75,-.75)*t,r))
 +texture(Tr,vec3(p+vec2(-.75,.75)*t,r))+texture(Tr,vec3(p+vec2(.75,.75)*t,r)));}
void main(){vec3 d=vD;d.y+=1e-6;float a=atan(d.x,d.y)/TAU,u1=fract(a),u2=fract(a+.5)-.5;
 float v=(Bd.x-atan(d.z,length(d.xy)))/Bd.y;
 vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;
 vec2 at=vec2(u1,v),gx=vec2(g.x,dFdx(v)),gy=vec2(g.y,dFdy(v));
 vec3 n=normalize(vN+vec3(0.,0.,1e-5)),e=cross(dFdx(vD),dFdy(vD));
 float to=dot(n,normalize(P0-Rc-vD)),own=(log(length(d))+2.)/5.;bool thing=vK>.75,block=vK>.55&&vK<.65,pic=vK>.2;
 if(vD.z>Ce+.001||(vK<.2&&Cl<.5)||(vK>.2&&vK<.3&&Cl>.5)||(thing&&Cl>.5)||(block&&Cl<=.5)||(!thing&&!block&&to<mix(-1.01,.04,Cl)))discard;
 vec3 pl=vX.rgb;float s=pic?textureLod(Se,at,0.).r*step(0.,v)*step(v,1.):0.;
 if(thing){if(s<.02||beyond(at,own-.007,1.)<.5||beyond(at,own+.007,1.)>.5)discard;
  if(Cl>0.&&abs(dot(normalize(e+vec3(0.,0.,1e-12)),normalize(vD)))<.1*Cl)discard;pl=textureLod(Fl,at,0.).rgb;}
 float hid=1.;if(block)s*=smoothstep(.3,.6,beyond(at,own-.02,1.))*(1.-smoothstep(.4,.7,beyond(at,own+.02,1.)));
 else if(pic&&!thing)hid=max(smoothstep(.75,1.,beyond(at,own-.03,4.)),1.-Cl);
 s=s*s*(3.-2.*s);
 vec3 c=vec3(0);if(s>0.){if(Fd<1.)c=textureGrad(Pv,at,gx,gy).rgb;if(Fd>0.)c=mix(c,textureGrad(Sh,at,gx,gy).rgb,Fd);}
 c=mix(vK>.4?pl:textureLod(Fl,at,0.).rgb,c,hid);c=pow(mix(pl,c,s),vec3(Ex));s*=hid;
 float cv=cov(a),L=dot(c,vec3(.3,.6,.1)),k=smoothstep(.52,.86,cv);vec3 am=vec3(1.,.60,.18),t=mix(am,vec3(.15,.80,.49),k);
 c=mix(c,mix(mix(c,t,.35),t*(.16+L*1.25),Ab),Ly*s);
 c=mix(pow(pl,vec3(Ex)),c,mix(1.,smoothstep(.2,.9,cv),Cu));
 c*=mix(1.,vX.a*(.82+.18*max(n.z,0.)+.12*abs(dot(n.xy,vec2(.88,.48)))),Ab);
 float f=1.-smoothstep(Rv-.9,Rv,length(d)),fr=smoothstep(0.,.5,f)*(1.-smoothstep(.5,1.,f))*step(Rv,30.),al=smoothstep(0.,.25,f);
 c=mix(c,vec3(.18,.95,.56),clamp(fr*1.4,0.,1.)*.85);
 O=vec4(clamp(c,0.,1.)*al*Op,al);}"""

/**
 * [MESH_FRAG] with the real floor (docs/ROOMVIEW.md, 5.12) where the plain tone of a floor was: under the picture, so what the turn saw stays
 * as it is. Gr = the floor from above, in A how much of it to show; Gs = 1 / its side in metres, how strong, nothing, z of the floor.
 * A place goes along the look from the eye to that height first: that is how the views were laid. Null = the text above has changed.
 */
internal fun floorFrag(): String? = swapped(FLOOR_TEXT)

/** [MESH_FRAG] with other lines, or null when one of them is not there exactly once. */
private fun swapped(lines: List<Pair<String, String>>): String? {
  var f = MESH_FRAG
  for ((from, to) in lines) {
    if (f.split(from).size != 2) return null
    f = f.replace(from, to)
  }
  return f
}

private val FLOOR_TEXT = listOf(
  "uniform float Eg" to "uniform sampler2D Gr;uniform vec4 Gs;uniform float Eg",
  "void main(){" to "void main(){vec2 ga=vD.xy*(Gs.x*Gs.w/min(vD.z,-.05))+.5,gu=dFdx(ga),gw=dFdy(ga);",
  "vec3 pl=vX.rgb;" to "vec3 pl=vX.rgb;if(Gs.y>0.&&pic&&!thing&&!block&&vD.z<-.3){vec2 gi=step(vec2(0.),ga)*step(ga,vec2(1.));vec4 gr=textureGrad(Gr,ga,gu,gw);pl=mix(pl,pow(gr.rgb,vec3(Gs.z)),Gs.y*gi.x*gi.y*gr.a);}",
)

/**
 * [MESH_FRAG] with the round picture of the inside view (docs/ROOMVIEW.md, 5.13): what lies below the band has the same photo from above as
 * from inside, looked up by direction and laid over the band as in [SPHERE_FRAG]. Lp and Lw = that picture, small and sharp, La = where it is; Ld = its scale, how
 * much of it to show, the light of the stored tones, how sharp. Behind a thing the plain tone stays: no photo saw that floor.
 */
internal fun roundFrag(): String? = swapped(ROUND_TEXT)

private val ROUND_TEXT = listOf(
  "uniform float Eg" to "uniform sampler2D Lp,Lw,La;uniform vec4 Ld;uniform float Eg",
  "vec3 pl=vX.rgb;" to "float rl=max(length(d.xy),1e-6);vec2 rq=.5+atan(rl,-d.z)*Ld.x*vec2(d.x,-d.y)/rl,rx=dFdx(rq),ry=dFdy(rq);vec3 pl=pow(vX.rgb,vec3(Ld.z));",
  "float hid=1.;" to "float sb=s,w=0.;if(Ld.y>0.&&pic&&!thing&&rq.x>0.&&rq.x<1.&&rq.y>0.&&rq.y<1.)w=textureLod(La,rq,0.).r*Ld.y;s=1.-(1.-s)*(1.-w);float s0=s,hid=1.;",
  "c=mix(c,textureGrad(Sh,at,gx,gy).rgb,Fd);}" to "c=mix(c,textureGrad(Sh,at,gx,gy).rgb,Fd);if(w>0.){vec3 lo=mix(textureGrad(Lp,rq,rx,ry).rgb,textureGrad(Lw,rq,rx,ry).rgb,Ld.w);c=mix(c*sb,lo,w)/max(s0,1e-4);}}",
  "c=mix(vK>.4?pl:textureLod(Fl,at,0.).rgb,c,hid);" to "c=mix(vK>.4?pl:pow(textureLod(Fl,at,0.).rgb,vec3(Ld.z)),c,hid);",
)
