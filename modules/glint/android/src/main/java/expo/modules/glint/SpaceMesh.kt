package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.util.zip.Deflater
import java.util.zip.DeflaterOutputStream
import java.util.zip.InflaterInputStream
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The room as it is drawn from above (and from anywhere): a floor, four flat walls, and one mesh for each thing. The only picture is the sphere; everything here looks into
 * it by direction. Metres from the place where the person stood (the eye of the sphere): x right of the turn's start, y ahead, z up. Bearings and elevations in degrees.
 * Plain arrays; packed and unpacked without OpenCV or Android.
 */
class SpaceRoom3(
  /** height of the floor: below 0 */
  val g: Float,
  /** walls 0 = u-, 1 = u+, 2 = v-, 3 = v+. Outward directions, x y of each wall: 8 numbers. A wall is n.(x, y) = d */
  val out: FloatArray,
  /** d of each wall: 4 numbers */
  val away: FloatArray,
  /** the two ends of each wall on the floor, x y x y: 16 numbers */
  val ends: FloatArray,
  /** the things; [corners] and [tri] are made of them */
  val things: List<Thing>,
  /** which thing a direction shows, 0 = none: [ID_W] x [ID_H], bearing 0 at the left edge, elevation [TOP] at the upper edge, 8 px a degree. Read it with "nearest" */
  val id: ByteArray,
  /** the plain tone of floor and walls, RGB, [MAP_W] x [MAP_H], same frame, 4 px a degree */
  val tone: ByteArray,
  /** 0..255: how much of a direction is bare floor or wall, so shown as photographed: mix(tone, sphere, bare). Laid out as [tone] */
  val bare: ByteArray,
  /** numbers of the things that are never hidden (bed, table) */
  val keep: IntArray,
) {
  /**
   * One thing, as cells of a 0.5 degree grid. [cell] = row * [ROW] + col, rising; the middle of a cell lies at bearing (col + 0.5) / 2, elevation TOP - (row + 0.5) / 2.
   * col counts on beyond 719 where the thing lies across the start of the turn. [near] = 1 / distance.
   */
  class Thing(val number: Int, val cell: IntArray, val near: FloatArray)

  /** x y z of each corner */
  val corners: FloatArray
  /** bearing, elevation of each corner: 0..720, without a jump inside a thing, so take it modulo 360 only where the picture is read */
  val dir: FloatArray
  /** three corners of each triangle; the triangles of one thing follow each other. Seen from the origin they run against the clock: front = the side the photos saw */
  val tri: IntArray
  /** thing of each triangle, 1..255 */
  val piece: ByteArray

  // of each triangle: middle, direction towards the photos (both x y z), surface
  private val mid: FloatArray
  private val face: FloatArray
  private val area: FloatArray
  /** first triangle of each thing, in the order of [things], and the end */
  private val from = IntArray(things.size + 1)
  /** middle of each thing, x y */
  private val centre = FloatArray(2 * things.size)

  init {
    val n = things.sumOf { it.cell.size }
    corners = FloatArray(3 * n)
    dir = FloatArray(2 * n)
    var t = IntArray(6 * n)
    var m = 0
    var v = 0
    things.forEachIndexed { k, o ->
      val at = HashMap<Int, Int>(2 * o.cell.size)
      for (i in o.cell.indices) {
        val row = o.cell[i] / ROW
        val b = (o.cell[i] % ROW + 0.5) * STEP
        val e = TOP - (row + 0.5) * STEP
        val far = 1.0 / o.near[i]
        corners[3 * (v + i)] = (far * sin(b * RAD) * cos(e * RAD)).toFloat()
        corners[3 * (v + i) + 1] = (far * cos(b * RAD) * cos(e * RAD)).toFloat()
        corners[3 * (v + i) + 2] = (far * sin(e * RAD)).toFloat()
        dir[2 * (v + i)] = b.toFloat()
        dir[2 * (v + i) + 1] = e.toFloat()
        at[o.cell[i]] = v + i
      }
      fun add(a: Int?, b: Int?, c: Int?) {
        if (a == null || b == null || c == null) return
        t[m++] = a
        t[m++] = b
        t[m++] = c
      }
      for (c in o.cell) {
        val right = at[c + 1]
        val below = at[c + ROW]
        add(at[c], below, right)
        // and the other half of the square, which may be there without this cell
        add(right, below, at[c + ROW + 1])
        if (at[c - 1] == null) add(at[c], at[c + ROW - 1], below)
      }
      v += o.cell.size
      from[k + 1] = m / 3
    }
    t = t.copyOf(m)
    tri = t
    val count = m / 3
    piece = ByteArray(count)
    mid = FloatArray(m)
    face = FloatArray(m)
    area = FloatArray(count)
    for (k in things.indices) {
      var x = 0.0
      var y = 0.0
      var all = 0.0
      for (i in from[k] until from[k + 1]) {
        piece[i] = things[k].number.toByte()
        val a = 3 * t[3 * i]
        val b = 3 * t[3 * i + 1]
        val c = 3 * t[3 * i + 2]
        val ux = corners[b] - corners[a]
        val uy = corners[b + 1] - corners[a + 1]
        val uz = corners[b + 2] - corners[a + 2]
        val wx = corners[c] - corners[a]
        val wy = corners[c + 1] - corners[a + 1]
        val wz = corners[c + 2] - corners[a + 2]
        val nx = uy * wz - uz * wy
        val ny = uz * wx - ux * wz
        val nz = ux * wy - uy * wx
        val s = max(sqrt(nx * nx + ny * ny + nz * nz), 1e-12f)
        area[i] = s
        face[3 * i] = nx / s
        face[3 * i + 1] = ny / s
        face[3 * i + 2] = nz / s
        for (q in 0..2) mid[3 * i + q] = (corners[a + q] + corners[b + q] + corners[c + q]) / 3
        x += mid[3 * i] * s
        y += mid[3 * i + 1] * s
        all += s
      }
      centre[2 * k] = (x / max(all, 1e-12)).toFloat()
      centre[2 * k + 1] = (y / max(all, 1e-12)).toFloat()
    }
  }

  /** the point to look at: over the middle of the floor */
  val middle = floatArrayOf((0 until 8).sumOf { ends[2 * it].toDouble() }.toFloat() / 8, (0 until 8).sumOf { ends[2 * it + 1].toDouble() }.toFloat() / 8, g + LOOK_UP)

  /** Is wall [k] left out for an eye at ([x], [y])? It stands outside of it. */
  fun left(k: Int, x: Double, y: Double) = out[2 * k] * x + out[2 * k + 1] * y > out[2 * k] * ends[4 * k] + out[2 * k + 1] * ends[4 * k + 1]

  /** Which things are not drawn for this eye, by number, 256 of them: near a wall that is left out, and seen mostly from behind. No photo knows their backs. */
  fun hidden(x: Double, y: Double, z: Double): BooleanArray {
    val gone = BooleanArray(256)
    for (k in things.indices) {
      val number = things[k].number
      if (number in keep || from[k] == from[k + 1]) continue
      if ((0 until 4).none { w ->
          left(w, x, y) && out[2 * w] * (ends[4 * w] - centre[2 * k]) + out[2 * w + 1] * (ends[4 * w + 1] - centre[2 * k + 1]) < BY_WALL
        }) continue
      var all = 0.0
      var upright = 0.0
      var front = 0.0
      // as large as they appear: what shows its photographed side, and what its back
      var good = 0.0
      var back = 0.0
      for (i in from[k] until from[k + 1]) {
        all += area[i]
        val a = ((x - mid[3 * i]) * face[3 * i] + (y - mid[3 * i + 1]) * face[3 * i + 1] + (z - mid[3 * i + 2]) * face[3 * i + 2]) * area[i]
        if (a > 0) good += a else back -= a
        if (abs(face[3 * i + 2]) >= 0.6f) continue
        upright += area[i]
        if (a > 0) front += area[i]
      }
      // area is twice the surface. A bed is seen from above from everywhere, it is never left out. Nor is a desk of which one sees far more than its back
      if (all - upright < min(0.4 * all, 2 * BED) && front < 0.55 * upright && back > BACKS * good) gone[number] = true
    }
    return gone
  }

  private fun shows(i: Int, x: Double, y: Double, z: Double) =
    (x - mid[3 * i]) * face[3 * i] + (y - mid[3 * i + 1]) * face[3 * i + 1] + (z - mid[3 * i + 2]) * face[3 * i + 2] > 0

  /** Share of the things' surface that shows its photographed side when one looks along bearing [yaw], [pitch] degrees down. */
  fun good(yaw: Double, pitch: Double = 50.0): Double {
    val (x, y, z) = eye(yaw, pitch)
    val gone = hidden(x, y, z)
    var all = 0.0
    var front = 0.0
    for (k in things.indices) for (i in from[k] until from[k + 1]) {
      all += area[i]
      if (!gone[things[k].number] && shows(i, x, y, z)) front += area[i]
    }
    return if (all > 0) front / all else 1.0
  }

  private fun eye(yaw: Double, pitch: Double) = doubleArrayOf(
    middle[0] - BACK * sin(yaw * RAD) * cos(pitch * RAD), middle[1] - BACK * cos(yaw * RAD) * cos(pitch * RAD), middle[2] + BACK * sin(pitch * RAD),
  )

  /** The largest dark back that one looks at from there: of the thing that shows most of it, as large as it appears. The back of a screen is a black hole in the picture. */
  private fun dark(yaw: Double): Double {
    val (x, y, z) = eye(yaw, 50.0)
    val gone = hidden(x, y, z)
    var most = 0.0
    for (k in things.indices) if (!gone[things[k].number]) {
      var back = 0.0
      for (i in from[k] until from[k + 1]) {
        val a = (x - mid[3 * i]) * face[3 * i] + (y - mid[3 * i + 1]) * face[3 * i + 1] + (z - mid[3 * i + 2]) * face[3 * i + 2]
        if (a < 0) back -= a * area[i]
      }
      most = max(most, back)
    }
    return most
  }

  /** Where the look from above starts and how far it may turn: bearings of the look, degrees. [from] <= [start] <= [to], they may lie below 0 or above 360. [share] = the best [good]. */
  class Turn(val start: Float, val from: Float, val to: Float, val share: Float)

  /** The sides round the best one that show enough. An empty room looks well from everywhere. */
  val turn: Turn by lazy {
    val n = (360 / YAWS).roundToInt()
    val q = DoubleArray(n) { good(it * YAWS) }
    val best = q.indices.maxBy { q[it] }
    fun reach(least: Double, way: Int): Int {
      var k = 0
      while (k < n / 2 && q[Math.floorMod(best + way * (k + 1), n)] >= least) k++
      return k
    }
    val least = min(ENOUGH, q[best] * ALMOST)
    // the best ones differ by nothing: start where no large dark back is in the way
    val start = (best - reach(q[best] - ALIKE, -1)..best + reach(q[best] - ALIKE, 1)).minWith(compareBy({ dark(it * YAWS) }, { abs(it - best) })) * YAWS
    Turn(start.toFloat(), ((best - reach(least, -1)) * YAWS).toFloat(), ((best + reach(least, 1)) * YAWS).toFloat(), q[best].toFloat())
  }

  fun pack(): ByteArray {
    val bytes = ByteArrayOutputStream()
    bytes.write(MAGIC)
    val small = Deflater(7)
    DataOutputStream(DeflaterOutputStream(bytes, small, 1 shl 16)).use { o ->
      o.writeFloat(g)
      for (a in listOf(out, away, ends)) a.forEach(o::writeFloat)
      o.writeByte(keep.size)
      keep.forEach(o::writeByte)
      o.writeByte(things.size)
      for (t in things) {
        o.writeByte(t.number)
        o.writeInt(t.cell.size)
        // as runs of neighbours: how far from the last cell, how many
        var i = 0
        var last = 0
        while (i < t.cell.size) {
          var n = 1
          while (i + n < t.cell.size && t.cell[i + n] == t.cell[i] + n) n++
          o.writeInt(t.cell[i] - last)
          o.writeShort(n)
          last = t.cell[i] + n
          i += n
        }
        val most = t.near.maxOrNull() ?: 1f
        o.writeFloat(most)
        val v = IntArray(t.near.size) { (t.near[it] / most * 65535).roundToInt() }
        for (k in v.indices) o.writeShort(v[k] - if (k > 0) v[k - 1] else 0)
      }
      for ((a, w, c) in listOf(Triple(id, ID_W, 1), Triple(bare, MAP_W, 1), Triple(tone, 3 * MAP_W, 3))) o.write(ByteArray(a.size) { (a[it] - guess(a, it, w, c)).toByte() })
    }
    small.end()
    return bytes.toByteArray()
  }

  companion object {
    const val TOP = 18f
    const val ID_W = 2880
    const val ID_H = 720
    const val MAP_W = 1440
    const val MAP_H = 360
    /** the walls are drawn up to this height above the eye, metres */
    const val WALL_TOP = 0.5f
    /** the point to look at lies this high above the floor */
    const val LOOK_UP = 0.55f
    /** a row of [Thing.cell] */
    const val ROW = 2048
    internal const val STEP = 0.5
    /** a thing this near to a wall that is left out may be hidden, metres */
    private const val BY_WALL = 1.3f
    /** a thing with so much lying surface, square metres, always stays: the bed that was once left out has 1.5, desks and what else is left out .74 at most (five rooms) */
    private const val BED = 1.0
    /** a thing that shows less of its back than this part of what it shows of its photographed side stays */
    private const val BACKS = 0.33
    /** the eye stands so far back, metres */
    private const val BACK = 9.0
    /** degrees from one tried side to the next; what a side has to show; a room that never shows so much: this part of its best */
    private const val YAWS = 5.0
    /** 0 = it turns all the way round. The sides that show less than the best look well too, and a wall that can never be seen would be missed. */
    private const val ENOUGH = 0.0
    private const val ALMOST = 0.92
    private const val ALIKE = 0.03
    private const val RAD = PI / 180
    private val MAGIC = byteArrayOf('G'.code.toByte(), '3'.code.toByte(), 'D'.code.toByte(), 1)

    /** What a byte most likely is, from the ones to the left ([c] back) and above ([w] back): the maps are smooth or flat, so little is left to keep. */
    private fun guess(a: ByteArray, i: Int, w: Int, c: Int): Int {
      val x = if (i % w >= c) a[i - c].toInt() and 255 else 0
      val y = if (i >= w) a[i - w].toInt() and 255 else 0
      val z = if (i % w >= c && i >= w) a[i - w - c].toInt() and 255 else 0
      return if (z >= max(x, y)) min(x, y) else if (z <= min(x, y)) max(x, y) else x + y - z
    }

    /** null = not one of ours, or damaged */
    fun unpack(b: ByteArray): SpaceRoom3? = try {
      if (b.size < 8 || (0 until 4).any { b[it] != MAGIC[it] }) null
      else DataInputStream(InflaterInputStream(ByteArrayInputStream(b, 4, b.size - 4)).buffered(1 shl 16)).use { read(it) }
    } catch (e: Exception) { null }

    private fun read(q: DataInputStream): SpaceRoom3 {
      fun floats(n: Int) = FloatArray(n) { q.readFloat().also { v -> require(v.isFinite()) } }
      val g = floats(1)[0]
      val out = floats(8)
      val away = floats(4)
      val ends = floats(16)
      val keep = IntArray(q.readUnsignedByte()) { q.readUnsignedByte() }
      val things = List(q.readUnsignedByte()) {
        val number = q.readUnsignedByte()
        val n = q.readInt()
        require(number > 0 && n in 1..ROW * ID_H)
        val cell = IntArray(n)
        var i = 0
        var last = 0
        while (i < n) {
          last += q.readInt()
          val run = q.readUnsignedShort()
          require(run > 0 && i + run <= n && last >= 0)
          repeat(run) { cell[i++] = last++ }
        }
        require(cell[n - 1] < ROW * ID_H)
        val most = floats(1)[0]
        var v = 0
        val near = FloatArray(n) {
          v = (v + q.readUnsignedShort()) and 65535
          v / 65535f * most
        }
        require(near.all { it > 0 })
        Thing(number, cell, near)
      }
      fun map(w: Int, h: Int, c: Int): ByteArray {
        val a = ByteArray(w * h)
        q.readFully(a)
        for (i in a.indices) a[i] = (a[i] + guess(a, i, w, c)).toByte()
        return a
      }
      val id = map(ID_W, ID_H, 1)
      val bare = map(MAP_W, MAP_H, 1)
      val tone = map(3 * MAP_W, MAP_H, 3)
      require(q.read() < 0) // reads the check sum too
      return SpaceRoom3(g, out, away, ends, things, id, tone, bare, keep)
    }
  }
}

/** Last step of the room from above: a smooth surface for each thing, the map that cuts them out, and floor and walls without the things. (surface.py of the model) */
internal object SpaceMesh {
  private const val W = SpaceRoom3.MAP_W
  private const val H = SpaceRoom3.MAP_H
  /** the grid of the surfaces: 0.5 degrees a cell, so 2 x 2 px of the sheets */
  private const val GW = W / 2
  private const val GH = H / 2
  private const val FLOOR = 4
  /** cells a surface goes on beyond its thing: the map cuts it */
  private const val OUT = 2
  /** how much a surface resists bending, and slope */
  private const val BEND = 0.8
  private const val SLOPE = 0.05
  /** a step in the picture from one px to the next: an edge. Without one, this far from the bare tone is still wall or floor, in the shadow of the thing */
  private const val EDGE = 0.25f
  private const val NEARLY = 1.8f
  /** more than twice so many px wide: not a rim */
  private const val WIDE = 9.5f
  /** skirting taken for a thing: under so many m2, and no higher over the floor, metres */
  private const val CRUMB = 0.03
  /** the floor so many degrees round what no photo looked at says which tone that gets */
  private const val NEXT = 6
  /** and a colour so far from that is not the floor's */
  private const val TINT = 0.12
  private const val FOOT = 0.35

  /**
   * [g], [skirting] (its height, metres), [out], [away], [ends]: the box, as in [SpaceRoom3].
   * Sheets of 1440 x 360, bearing 0 at the left edge, elevation 18 at the top, 4 px a degree: [thing] number of the object 0..254, 0 = none; [near] 1 / distance;
   * [diff] how far the colour is from the bare floor or wall ("diff" of calm). [keep]: numbers never hidden.
   * [pic] the sphere in that frame, RGB 8 bit, and [fine] the same 2880 x 720. They stay the caller's. [blank]: the floor that no photo looked at; null = not known.
   */
  class In(
    val g: Double, val skirting: Double, val out: DoubleArray, val away: DoubleArray, val ends: DoubleArray,
    val thing: ByteArray, val near: FloatArray, val diff: FloatArray, val keep: IntArray, val pic: Mat, val fine: Mat, val blank: BooleanArray? = null,
  )

  fun build(all: In, crew: Crew, check: () -> Unit): SpaceRoom3 {
    require(all.thing.size == W * H && all.near.size == W * H && all.diff.size == W * H && all.pic.cols() == W && all.pic.rows() == H && all.fine.cols() == 2 * W && all.fine.rows() == 2 * H)
    val q = In(all.g, all.skirting, all.out, all.away, all.ends, peeled(all), all.near, all.diff, all.keep, all.pic, all.fine, all.blank)
    check()
    val most = q.thing.maxOf { it.toInt() and 255 }
    require(most < 255) // the map needs one number more
    val shell = Shell(q, GW, GH)
    val made = arrayOfNulls<SpaceRoom3.Thing>(most)
    crew.each(most) { check(); made[it] = surface(it + 1, q, shell) }
    check()
    val id = cut(q)
    check()
    val (tone, bare) = plain(q, crew, check)
    fun f(a: DoubleArray) = FloatArray(a.size) { a[it].toFloat() }
    return SpaceRoom3(q.g.toFloat(), f(q.out), f(q.away), f(q.ends), made.filterNotNull(), id, tone, bare, q.keep)
  }

  /** 1 / distance of floor and walls at the middle of each cell of a sheet, and which of them it is: 0..3 walls, 4 floor. */
  private class Shell(q: In, w: Int, h: Int) {
    val near = FloatArray(w * h)
    val which = ByteArray(w * h)

    init {
      val step = 360.0 / w * PI / 180
      for (y in 0 until h) {
        val e = SpaceRoom3.TOP * PI / 180 - (y + 0.5) * step
        for (x in 0 until w) {
          val b = (x + 0.5) * step
          var best = sin(e) / q.g
          var k = FLOOR
          for (i in 3 downTo 0) {
            val v = (q.out[2 * i] * sin(b) + q.out[2 * i + 1] * cos(b)) * cos(e) / q.away[i]
            if (v >= best) { best = v; k = i }
          }
          near[y * w + x] = best.toFloat()
          which[y * w + x] = k.toByte()
        }
      }
    }
  }

  /**
   * The things without the rims of bare wall and floor round them. Close to a thing nothing tells how far a plain wall is, so a strip of it goes with the thing, and from above it
   * stands in the room like torn paper. Where the picture goes on from the wall into the thing without an edge and in the wall's colour, it is wall. Not so where that is wide:
   * a white cloth before a white wall is a cloth. Last, a small low piece at the foot of a wall is its skirting.
   */
  private fun peeled(q: In): ByteArray = Bag().use { b ->
    val n = W * H
    // how much the picture changes from one px to the next, in the units of [In.diff]
    val f = FloatArray(3 * n)
    b.add(round(b.add(SpaceRoom.feats(q.pic)), 8) { from, to -> Imgproc.GaussianBlur(from, to, Size(0.0, 0.0), 1.0) }).get(0, 0, f)
    val even = BooleanArray(n) { i ->
      if (q.diff[i] >= NEARLY) return@BooleanArray false
      val x = i % W
      val left = i - x + (x + W - 1) % W
      val right = i - x + (x + 1) % W
      var s = 0f
      for (c in 0..2) {
        val by = if (c == 0) 0.6f / 0.22f else 1 / 0.05f
        val across = (f[3 * right + c] - f[3 * left + c]) * by / 2
        val down = if (i < W || i >= n - W) 0f else (f[3 * (i + W) + c] - f[3 * (i - W) + c]) * by / 2
        s += across * across + down * down
      }
      s < EDGE * EDGE
    }
    val thing = q.thing.copyOf()
    // from the bare places outside into the things
    val way = IntArray(n)
    var end = 0
    val off = ByteArray(n)
    for (i in 0 until n) if (thing[i] == 0.toByte() && even[i] && q.diff[i] < 1) way[end++] = i
    var at = 0
    while (at < end) {
      val i = way[at++]
      val x = i % W
      for (k in 0..3) {
        val j = when (k) { 0 -> i - x + (x + W - 1) % W; 1 -> i - x + (x + 1) % W; 2 -> i - W; else -> i + W }
        if (j !in 0 until n || off[j] != 0.toByte() || thing[j] == 0.toByte() || !even[j]) continue
        off[j] = 1
        way[end++] = j
      }
    }
    // and on to the edge itself
    val m = b.add(Mat(H, W, CvType.CV_8UC1))
    for (k in 0..1) {
      m.put(0, 0, off)
      val more = bytes(b.add(grow(m, 3)))
      for (i in 0 until n) if (more[i] != 0.toByte() && thing[i] != 0.toByte() && q.diff[i] < NEARLY) off[i] = 1
    }
    // what is wide stays
    m.put(0, 0, off)
    val deep = FloatArray(n).also { a -> b.add(round(m, 24) { from, to -> Imgproc.distanceTransform(from, to, Imgproc.DIST_L2, 5) }).get(0, 0, a) }
    end = 0
    for (i in 0 until n) if (off[i] != 0.toByte() && deep[i] > WIDE) { off[i] = 0; way[end++] = i }
    at = 0
    while (at < end) {
      val i = way[at++]
      val x = i % W
      for (k in 0..3) {
        val j = when (k) { 0 -> i - x + (x + W - 1) % W; 1 -> i - x + (x + 1) % W; 2 -> i - W; else -> i + W }
        if (j in 0 until n && off[j] != 0.toByte()) { off[j] = 0; way[end++] = j }
      }
    }
    for (i in 0 until n) if (off[i] != 0.toByte()) thing[i] = 0

    val shell = Shell(q, W, H)
    val cells = IntArray(256)
    val low = IntArray(256)
    val high = IntArray(256)
    val size = DoubleArray(256)
    for (i in 0 until n) {
      val k = thing[i].toInt() and 255
      if (k == 0) continue
      val e = (SpaceRoom3.TOP - (i / W + 0.5) / 4) * PI / 180
      cells[k]++
      if (shell.which[i].toInt() == FLOOR) low[k]++
      if (sin(e) / q.near[i] > q.g + FOOT) high[k]++
      size[k] += cos(e) / (q.near[i] * q.near[i])
    }
    val one = (PI / 180 / 4) * (PI / 180 / 4)
    val foot = BooleanArray(256) { size[it] * one < CRUMB && low[it] < 0.2 * cells[it] && high[it] < 0.1 * cells[it] }
    for (i in 0 until n) if (foot[thing[i].toInt() and 255]) thing[i] = 0
    thing
  }

  /** The smooth surface of thing [n]; null = nearly nothing of it. */
  private fun surface(n: Int, q: In, shell: Shell): SpaceRoom3.Thing? {
    val size = GW * GH
    val rs = shell.near
    val cover = ByteArray(size) // px of the thing in a cell, 0..4
    val y = rs.copyOf()
    var some = 0
    for (r in 0 until GH) for (c in 0 until GW) {
      var k = 0
      var sum = 0f
      for (j in 0..1) for (i in 0..1) {
        val p = (2 * r + j) * W + 2 * c + i
        if (q.thing[p].toInt() and 255 == n) { k++; sum += q.near[p] }
      }
      val at = r * GW + c
      cover[at] = k.toByte()
      if (k > 0) { some++; y[at] = max(sum / k, rs[at]) }
    }
    if (some < 3) return null
    fun inside(r: Int, c: Int) = cover[r * GW + Math.floorMod(c, GW)] >= 2

    // the cells of the surface: the thing and a little round it
    val on = BooleanArray(size)
    for (r in 0 until GH) for (c in 0 until GW) if (cover[r * GW + c] > 0) {
      for (j in max(0, r - OUT)..min(GH - 1, r + OUT)) for (i in c - OUT..c + OUT) on[j * GW + Math.floorMod(i, GW)] = true
    }
    val index = IntArray(size) { -1 }
    var count = 0
    for (i in 0 until size) if (on[i]) index[i] = count++
    val cells = IntArray(count)
    for (i in 0 until size) if (on[i]) cells[index[i]] = i

    // how far each measured distance is trusted: less at the border. What stands on the floor touches it at its foot
    val trust = DoubleArray(count)
    var known = 0
    for (k in 0 until count) {
      val at = cells[k]
      val r = at / GW
      val c = at % GW
      if (cover[at] == 0.toByte()) continue
      known++
      trust[k] = if (!inside(r, c)) 0.3 else if ((max(0, r - 1)..min(GH - 1, r + 1)).all { j -> inside(j, c - 1) && inside(j, c) && inside(j, c + 1) }) 1.0 else 0.7
      if (inside(r, c) && shell.which[at].toInt() == FLOOR && r < GH - 1 && cover[at + GW] == 0.toByte() && y[at] / rs[at] - 1 < 0.10f) {
        trust[k] = 1.5
        y[at] = rs[at]
      }
    }
    if (known < 3) return null
    val want = DoubleArray(count) { y[cells[it]].toDouble() }
    val x = Smooth(cells, index).fit(trust, want)

    // never outside of what was measured close by
    var least = Float.MAX_VALUE
    var most = 0f
    for (at in cells) if (cover[at] >= 2) { least = min(least, y[at]); most = max(most, y[at]) }
    val by = FloatArray(49)
    val near = FloatArray(count) { k ->
      val r = cells[k] / GW
      val c = cells[k] % GW
      var m = 0
      for (j in max(0, r - 3)..min(GH - 1, r + 3)) for (i in c - 3..c + 3) if (inside(j, i)) by[m++] = y[j * GW + Math.floorMod(i, GW)]
      var v = x[k]
      if (m > 0) {
        by.sort(0, m)
        v = v.coerceIn(quantile(by, m, 0.1) * 0.985, quantile(by, m, 0.9) * 1.015)
      } else if (most > 0) v = v.coerceIn(least.toDouble(), most.toDouble())
      max(v, rs[cells[k]] * 1.001).toFloat()
    }

    // across the start of the turn the columns count on. The start of the thing is where the widest free stretch ends
    val used = BooleanArray(GW)
    for (at in cells) used[at % GW] = true
    var start = 0
    if (used.all { it }) {
      // all round: the first column stands at both ends
      val twice = ArrayList<Pair<Int, Float>>(count + GH)
      for (k in 0 until count) {
        val r = cells[k] / GW
        val c = cells[k] % GW
        twice.add(r * SpaceRoom3.ROW + c to near[k])
        if (c == 0) twice.add(r * SpaceRoom3.ROW + GW to near[k])
      }
      twice.sortBy { it.first }
      return SpaceRoom3.Thing(n, IntArray(twice.size) { twice[it].first }, FloatArray(twice.size) { twice[it].second })
    }
    var widest = 0
    var run = 0
    for (c in 0 until 2 * GW) {
      if (!used[c % GW]) { run++; continue }
      if (run > widest) { widest = run; start = c % GW }
      run = 0
    }
    val code = IntArray(count) { k ->
      val c = cells[k] % GW
      cells[k] / GW * SpaceRoom3.ROW + if (c < start) c + GW else c
    }
    val order = code.indices.sortedBy { code[it] }
    return SpaceRoom3.Thing(n, IntArray(count) { code[order[it]] }, FloatArray(count) { near[order[it]] })
  }

  /** Between the two nearest of the first [m] of a sorted list. */
  private fun quantile(a: FloatArray, m: Int, q: Double): Double {
    val p = q * (m - 1)
    val i = min(floor(p).toInt(), max(0, m - 2))
    return if (m == 1) a[0].toDouble() else a[i] + (p - i) * (a[i + 1] - a[i])
  }

  /** The surface that bends least and still keeps to what was measured: least squares, solved by conjugate gradients. */
  private class Smooth(cells: IntArray, index: IntArray) {
    private val n = cells.size
    /** cell to the right, two to the right, below, two below; -1 = not in the surface */
    private val to = Array(4) { d ->
      IntArray(n) { k ->
        val r = cells[k] / GW + if (d >= 2) d - 1 else 0
        val c = cells[k] % GW + if (d < 2) d + 1 else 0
        if (r < GH) index[r * GW + c % GW] else -1
      }
    }
    private val stiff = DoubleArray(n)

    init {
      for (d in 0..2 step 2) for (i in 0 until n) {
        val a = to[d][i]
        if (a < 0) continue
        stiff[i] += SLOPE * SLOPE
        stiff[a] += SLOPE * SLOPE
        val b = to[d + 1][i]
        if (b < 0) continue
        stiff[i] += BEND * BEND
        stiff[a] += 4 * BEND * BEND
        stiff[b] += BEND * BEND
      }
    }

    fun fit(trust: DoubleArray, want: DoubleArray): DoubleArray {
      val x = want.copyOf()
      val w = DoubleArray(n)
      for (round in 0 until 4) {
        // what lies far off the surface counts less and less
        for (i in 0 until n) w[i] = LITTLE + if (round == 0) trust[i] else trust[i] / (1 + ((x[i] - want[i]) / (0.06 * want[i])).let { it * it })
        solve(w, want, x)
      }
      return x
    }

    private fun times(w: DoubleArray, x: DoubleArray, y: DoubleArray) {
      for (i in 0 until n) y[i] = w[i] * x[i]
      for (d in 0..2 step 2) {
        val one = to[d]
        val two = to[d + 1]
        for (i in 0 until n) {
          val a = one[i]
          if (a < 0) continue
          val s = SLOPE * SLOPE * (x[i] - x[a])
          y[i] += s
          y[a] -= s
          val b = two[i]
          if (b < 0) continue
          val t = BEND * BEND * (x[i] - 2 * x[a] + x[b])
          y[i] += t
          y[a] -= 2 * t
          y[b] += t
        }
      }
    }

    private fun solve(w: DoubleArray, want: DoubleArray, x: DoubleArray) {
      val r = DoubleArray(n)
      val z = DoubleArray(n)
      val p = DoubleArray(n)
      val a = DoubleArray(n)
      times(w, x, a)
      var all = 0.0
      var rz = 0.0
      for (i in 0 until n) {
        val b = w[i] * want[i]
        all += b * b / (w[i] + stiff[i])
        r[i] = b - a[i]
        z[i] = r[i] / (w[i] + stiff[i])
        p[i] = z[i]
        rz += r[i] * z[i]
      }
      for (step in 0 until 3000) {
        if (rz <= all * CLOSE * CLOSE) break
        times(w, p, a)
        var pa = 0.0
        for (i in 0 until n) pa += p[i] * a[i]
        if (pa <= 0) break
        val go = rz / pa
        var next = 0.0
        for (i in 0 until n) {
          x[i] += go * p[i]
          r[i] -= go * a[i]
          z[i] = r[i] / (w[i] + stiff[i])
          next += r[i] * z[i]
        }
        val keep = next / rz
        rz = next
        for (i in 0 until n) p[i] = z[i] + keep * p[i]
      }
    }

    private companion object {
      const val LITTLE = 1e-5
      const val CLOSE = 1e-6
    }
  }

  /** An operation on a picture that goes round the turn: [n] columns of the other end on both sides while it runs. Returns a new Mat. */
  private inline fun round(a: Mat, n: Int, op: (from: Mat, to: Mat) -> Unit): Mat = Bag().use { b ->
    val wide = b.mat()
    Core.copyMakeBorder(a, wide, 0, 0, n, n, Core.BORDER_WRAP)
    val done = b.mat()
    op(wide, done)
    val part = b.add(done.colRange(n, n + a.cols()))
    part.clone()
  }

  private fun square(n: Int) = Mat(n, n, CvType.CV_8UC1, Scalar(1.0))

  private fun grow(a: Mat, n: Int, by: Int = Imgproc.MORPH_DILATE, margin: Int = n) =
    square(n).let { k -> try { round(a, margin) { f, t -> Imgproc.morphologyEx(f, t, by, k) } } finally { k.release() } }

  private fun bytes(m: Mat) = ByteArray(m.rows() * m.cols() * m.channels()).also { m.get(0, 0, it) }

  /** The map of the things, twice as fine as the sheets, its borders moved to the edges of the picture. */
  private fun cut(q: In): ByteArray = Bag().use { b ->
    val w = 2 * W
    val h = 2 * H
    val big = b.add(Mat(h, w, CvType.CV_8UC1))
    big.put(0, 0, ByteArray(w * h) { q.thing[it / w / 2 * W + it % w / 2] })
    // sure is what lies 2 px away from any border
    val k = b.add(square(5))
    val high = b.mat()
    val low = b.mat()
    Imgproc.dilate(big, high, k)
    Imgproc.erode(big, low, k)
    val hi = bytes(high)
    val lo = bytes(low)
    val seeds = b.add(Mat(h, w, CvType.CV_32SC1))
    seeds.put(0, 0, IntArray(w * h) { if (hi[it] == lo[it]) (hi[it].toInt() and 255) + 1 else 0 })
    val pad = 40
    val marks = b.mat()
    Core.copyMakeBorder(seeds, marks, 0, 0, pad, pad, Core.BORDER_WRAP)
    val soft = b.mat()
    Core.copyMakeBorder(q.fine, soft, 0, 0, pad, pad, Core.BORDER_WRAP)
    Imgproc.GaussianBlur(soft, soft, Size(0.0, 0.0), 0.8)
    Imgproc.watershed(soft, marks)
    // the lines between the areas (-1) go to a neighbour
    val m = IntArray(marks.rows() * marks.cols()).also { marks.get(0, 0, it) }
    val full = b.add(Mat(marks.rows(), marks.cols(), CvType.CV_8UC1))
    val flat = ByteArray(m.size) { max(m[it], 0).toByte() }
    full.put(0, 0, flat)
    val filled = b.mat()
    Imgproc.dilate(full, filled, b.add(square(3)))
    val f = bytes(filled)
    val wide = w + 2 * pad
    big.put(0, 0, ByteArray(w * h) {
      val at = it / w * wide + it % w + pad
      (((if (flat[at] == 0.toByte()) f[at] else flat[at]).toInt() and 255) - 1).coerceAtLeast(0).toByte()
    })
    Imgproc.medianBlur(big, low, 5)
    bytes(low)
  }

  /** Has the picture where no photo looked ([blank]) another colour than the bare floor round it? Only its colour counts, not its light. */
  private fun strange(blank: BooleanArray, which: ByteArray, q: In, pic: ByteArray): Boolean {
    val from = blank.indexOf(true) / W
    fun tint(i: Int, c: Int) = ln((pic[3 * i + c].toInt() and 255) + 8f) - ln((pic[3 * i + 1].toInt() and 255) + 8f)
    val round = (max(0, from - 4 * NEXT) * W until from * W).filter { which[it].toInt() == FLOOR && q.thing[it] == 0.toByte() && q.diff[it] < 0.9f }
    if (round.size < W / 4) return true
    val red = round.sumOf { tint(it, 0).toDouble() } / round.size
    val blue = round.sumOf { tint(it, 2).toDouble() } / round.size
    val all = blank.indices.filter { blank[it] && which[it].toInt() == FLOOR }
    return all.count { max(abs(tint(it, 0) - red), abs(tint(it, 2) - blue)) > TINT } > 0.05 * all.size
  }

  /** Floor and walls without what stands before them: the plain tone (RGB), and how much of the real picture may be shown (0..255). */
  private fun plain(q: In, crew: Crew, check: () -> Unit): Pair<ByteArray, ByteArray> = Bag().use { b ->
    val n = W * H
    val shell = Shell(q, W, H)
    val which = shell.which
    val skirt = BooleanArray(n) {
      which[it].toInt() != FLOOR && sin((SpaceRoom3.TOP - (it / W + 0.5) / 4) * PI / 180) / shell.near[it] < q.g + q.skirting
    }
    val things = b.add(Mat(H, W, CvType.CV_8UC1))
    things.put(0, 0, ByteArray(n) { if (q.thing[it] != 0.toByte()) 1 else 0 })
    val close = b.add(grow(things, 9, margin = 16))
    val wider = b.add(grow(things, 21, margin = 24))
    // crumbs of the things' colour close to them
    val other = b.mat()
    Imgproc.dilate(things, other, b.add(square(3)))
    val t = bytes(other)
    other.put(0, 0, ByteArray(n) { if (q.diff[it] > 1 && t[it] == 0.toByte()) 1 else 0 })
    val labels = b.mat()
    val stats = b.mat()
    val areas = Imgproc.connectedComponentsWithStats(other, labels, stats, b.mat(), 8, CvType.CV_32S)
    val label = IntArray(n).also { labels.get(0, 0, it) }
    // what lies across the start of the turn is one area, not two
    val same = IntArray(areas) { it }
    fun first(k: Int): Int { var i = k; while (same[i] != i) i = same[i]; return i }
    for (y in 0 until H) for (j in max(0, y - 1)..min(H - 1, y + 1)) {
      val one = first(label[y * W + W - 1])
      val two = first(label[j * W])
      if (one != 0 && two != 0 && one != two) same[max(one, two)] = min(one, two)
    }
    val size = IntArray(areas)
    for (k in 0 until areas) size[first(k)] += stats.get(k, Imgproc.CC_STAT_AREA)[0].toInt()
    for (i in 0 until n) label[i] = first(label[i])
    val touch = BooleanArray(areas)
    val w = bytes(wider)
    for (i in 0 until n) if (w[i] != 0.toByte()) touch[label[i]] = true
    other.put(0, 0, ByteArray(n) { i -> label[i].let { if (it > 0 && touch[it] && size[it] < 500) 1 else 0 } })
    val crumbs = b.add(grow(other, 5, margin = 8))
    Core.bitwise_or(close, crumbs, crumbs)
    val pic = bytes(q.pic)
    astray(which, q.thing, pic)?.let { a ->
      other.put(0, 0, a)
      val wall = b.add(grow(other, 7, margin = 8))
      val m = bytes(wall)
      wall.put(0, 0, ByteArray(n) { if (which[it].toInt() == FLOOR) m[it] else 0 })
      Core.bitwise_or(wall, crumbs, crumbs)
    }
    // What the sphere has where no photo looked may be the colour of what lies beside it, a bed too. Then only the floor goes on
    val blank = q.blank?.takeIf { strange(it, which, q, pic) }
    blank?.let { a ->
      other.put(0, 0, ByteArray(n) { if (a[it] && which[it].toInt() == FLOOR) 1 else 0 })
      Core.bitwise_or(b.add(grow(other, 13, margin = 16)), crumbs, crumbs)
    }
    val holes = b.add(grow(crumbs, 5, Imgproc.MORPH_CLOSE, 16))
    val hole = bytes(holes)

    // the tone of each of the five, from what is bare, spread softly over the rest
    val logs = FloatArray(256) { ln(it + 8f) }
    val weight = FloatArray(n) { i ->
      if (hole[i] != 0.toByte() || skirt[i]) 0f else if (q.diff[i] < 0.9f) 1f else if (label[i] > 0 && size[label[i]] > 3000) 0.08f else 0f
    }
    // where nothing bare is near, the mean of that wall; where a wall has none, the mean of all walls
    val sum = Array(5) { DoubleArray(4) }
    for (i in 0 until n) if (weight[i] > 0) {
      val s = sum[which[i].toInt()]
      for (c in 0..2) s[c] += weight[i] * logs[pic[3 * i + c].toInt() and 255].toDouble()
      s[3] += weight[i].toDouble()
    }
    val walls = DoubleArray(4) { c -> (0..3).sumOf { sum[it][c] } }
    val logTone = FloatArray(3 * n)
    crew.each(5) { k ->
      check()
      val mean = listOf(sum[k], walls, sum[FLOOR]).firstOrNull { it[3] > 50 } ?: doubleArrayOf(4.0, 4.0, 4.0, 1.0)
      if ((0 until n).any { which[it].toInt() == k && !skirt[it] }) {
        val f = FloatArray(4 * n)
        for (i in 0 until n) if (which[i].toInt() == k && weight[i] > 0) {
          for (c in 0..2) f[4 * i + c] = weight[i] * logs[pic[3 * i + c].toInt() and 255]
          f[4 * i + 3] = weight[i]
        }
        spread(f)
        for (i in 0 until n) if (which[i].toInt() == k && !skirt[i]) {
          for (c in 0..2) logTone[3 * i + c] = (f[4 * i + c] + 1e-7f * (mean[c] / mean[3]).toFloat()) / (f[4 * i + 3] + 1e-7f)
        }
      }
    }
    // skirting: the floor's tone close by, a little darker
    for (x in 0 until W) {
      val foot = (H - 1 downTo 0).firstOrNull { skirt[it * W + x] } ?: continue
      val from = min(foot + 6, H - 1) * W + x
      for (y in 0..foot) if (skirt[y * W + x]) for (c in 0..2) logTone[3 * (y * W + x) + c] = logTone[3 * from + c] - 0.16f
    }
    // straight below the feet all bearings meet: where no photo looked they come to one tone, that of the floor round it, or the floor has a star
    blank?.let { a ->
      val from = a.indexOf(true) / W
      val round = (max(0, from - 4 * NEXT) * W until from * W).filter { which[it].toInt() == FLOOR && weight[it] == 1f }
      if (round.size > W / 4) for (c in 0..2) {
        val one = (round.sumOf { logTone[3 * it + c].toDouble() } / round.size).toFloat()
        for (y in from until H) {
          val t = (y - from + 1f) / (H - from)
          for (i in y * W until (y + 1) * W) if (which[i].toInt() == FLOOR) logTone[3 * i + c] += (one - logTone[3 * i + c]) * t * t * (3 - 2 * t)
        }
      }
    }
    check()
    val raw = b.add(Mat(H, W, CvType.CV_32FC3))
    raw.put(0, 0, logTone)
    b.add(round(raw, 8) { from, to -> Imgproc.GaussianBlur(from, to, Size(0.0, 0.0), 1.2) }).get(0, 0, logTone)
    val tone = ByteArray(3 * n) { (exp(logTone[it]) - 8).coerceIn(0f, 255f).toInt().toByte() }

    holes.put(0, 0, ByteArray(n) { if (hole[it] == 0.toByte()) 1 else 0 })
    val show = b.add(round(holes, 16) { from, to ->
      Imgproc.erode(from, to, b.add(square(3)))
      to.convertTo(to, CvType.CV_32F)
      Imgproc.GaussianBlur(to, to, Size(0.0, 0.0), 1.5)
    })
    val s = FloatArray(n).also { show.get(0, 0, it) }
    tone to ByteArray(n) { (s[it] * 255).coerceIn(0f, 255f).toInt().toByte() }
  }

  /**
   * Wall that the box takes for floor: cells of the floor in the colour of the walls, joined to the line where the box ends the floor. 1 = such a cell.
   * The box is never exact, and a piece of wall lying on the floor looks broken; the plain tone of the floor does not.
   * Null = nothing there, or floor and walls have the same colour. Only the colour counts, not the light: a shadow on the floor stays floor.
   */
  private fun astray(which: ByteArray, thing: ByteArray, pic: ByteArray): ByteArray? {
    val red = FloatArray(W * H)
    val blue = FloatArray(W * H)
    for (i in red.indices) {
      val r = pic[3 * i].toInt() and 255
      val g = pic[3 * i + 1].toInt() and 255
      val l = pic[3 * i + 2].toInt() and 255
      red[i] = 3 * (r + 10f) / (r + g + l + 30)
      blue[i] = 3 * (l + 10f) / (r + g + l + 30)
    }
    // the middle colour of the floor well below the eye, and of the walls at the height of the eye
    fun middle(a: FloatArray, floor: Boolean, from: Int, to: Int): Float? {
      val top = ((SpaceRoom3.TOP - to) * 4).toInt().coerceIn(0, H)
      val end = ((SpaceRoom3.TOP - from) * 4).toInt().coerceIn(0, H)
      val c = (top * W until end * W).filter { thing[it] == 0.toByte() && (which[it].toInt() == FLOOR) == floor }
      return if (c.size < 500) null else FloatArray(c.size) { a[c[it]] }.also { it.sort() }[c.size / 2]
    }
    val r0 = middle(red, true, -62, -45) ?: return null
    val b0 = middle(blue, true, -62, -45) ?: return null
    val r1 = (middle(red, false, -12, 8) ?: return null) - r0
    val b1 = (middle(blue, false, -12, 8) ?: return null) - b0
    val apart = r1 * r1 + b1 * b1
    if (apart < 0.075f * 0.075f) return null
    // nearer to the wall's colour than to the floor's
    val like = ByteArray(W * H) { i ->
      val t = ((red[i] - r0) * r1 + (blue[i] - b0) * b1) / apart
      if (which[i].toInt() == FLOOR && thing[i] == 0.toByte() && t > 0.6f && t < 2) 1 else 0
    }
    // from the line down and along
    val out = ByteArray(W * H)
    val todo = IntArray(W * H)
    var last = 0
    for (i in W until W * H) if (like[i] > 0 && which[i - W].toInt() != FLOOR) { out[i] = 1; todo[last++] = i }
    var at = 0
    while (at < last) {
      val i = todo[at++]
      val x = i % W
      for (j in intArrayOf(i - W, i + W, if (x > 0) i - 1 else i + W - 1, if (x < W - 1) i + 1 else i - W + 1)) {
        if (j in out.indices && like[j] > 0 && out[j] == 0.toByte()) { out[j] = 1; todo[last++] = j }
      }
    }
    return if (last > 0) out else null
  }

  /** Four blurs on each other, each three times as wide and hundreds of times weaker: what is near decides, and far away there is still something. Colour x weight and weight, 4 numbers a px. */
  private fun spread(a: FloatArray) = Bag().use { b ->
    val m = b.add(Mat(H, W, CvType.CV_32FC4))
    m.put(0, 0, a)
    val all = b.add(Mat.zeros(H, W, CvType.CV_32FC4))
    // the wide ones are made on a smaller picture: the same to the eye, and much faster
    for ((sigma, part, less) in listOf(Triple(2, 1.0, 1), Triple(6, 0.05, 1), Triple(18, 0.002, 4), Triple(54, 0.0001, 8))) {
      val one = round(m, 4 * sigma) { from, to ->
        if (less == 1) Imgproc.GaussianBlur(from, to, Size(0.0, 0.0), sigma.toDouble()) else {
          val size = from.size()
          Imgproc.resize(from, to, Size(size.width / less, size.height / less), 0.0, 0.0, Imgproc.INTER_AREA)
          Imgproc.GaussianBlur(to, to, Size(0.0, 0.0), sigma.toDouble() / less)
          Imgproc.resize(to, to, size, 0.0, 0.0, Imgproc.INTER_LINEAR)
        }
      }
      try { Core.scaleAdd(one, part, all, all) } finally { one.release() }
    }
    all.get(0, 0, a)
  }
}
