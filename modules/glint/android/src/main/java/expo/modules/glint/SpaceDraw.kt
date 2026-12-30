package expo.modules.glint

import android.opengl.GLES30
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A [SpaceRoom3], ready for the graphics chip, and the sums that the view from above needs: how far back the camera stands, how far one may turn it, where a find stands and
 * whether something hides it. Made on the worker; after that nothing in it changes. Metres from where the person stood, z up.
 */
internal class SpaceView(val room: SpaceRoom3) {
  /** A thing: its triangles are [count] numbers from [first] on in [order]. [lo], [hi]: the box round it. */
  class Piece(val number: Int, val first: Int, val count: Int, val lo: FloatArray, val hi: FloatArray)

  /** Where a find is. [piece]: the thing it is on, 0 = none. [wall]: 0..3, 4 = the floor, -1 = on a thing. */
  class Spot(val at: DoubleArray, val piece: Int, val wall: Int)

  private val corners = room.corners
  private val tri = room.tri
  val pieces: List<Piece>

  /** x y z of every corner; first the four of the floor and the four of each wall, [SHELL] in all, then those of the things */
  val points: ByteBuffer
  val order: ByteBuffer
  /** RGBA: the plain tone, and in A how much of the photo to show instead */
  val tones: ByteBuffer
  /** what is seen in each direction */
  val ids: ByteBuffer

  val middle = DoubleArray(3) { room.middle[it].toDouble() }
  /** across the plan of the room, and from the standing point to its furthest corner */
  val wide: Double
  val reach: Double

  init {
    val n = corners.size / 3
    if (tri.size % 3 != 0 || room.piece.size != tri.size / 3 || tri.any { it !in 0 until n } || !corners.all { it.isFinite() }) error("damaged")
    points = direct((SHELL + n) * 12)
    fun put(x: Float, y: Float, z: Float) { points.putFloat(x); points.putFloat(y); points.putFloat(z) }
    val e = room.ends
    val round = plan()
    for (k in 0 until 4) put(round[2 * k], round[2 * k + 1], room.g)
    for (k in 0 until 4) {
      put(e[4 * k], e[4 * k + 1], room.g); put(e[4 * k + 2], e[4 * k + 3], room.g)
      put(e[4 * k + 2], e[4 * k + 3], SpaceRoom3.WALL_TOP); put(e[4 * k], e[4 * k + 1], SpaceRoom3.WALL_TOP)
    }
    for (v in corners) points.putFloat(v)
    points.position(0)

    order = direct(tri.size * 4)
    val all = ArrayList<Piece>()
    var from = 0
    while (from < room.piece.size) {
      val number = room.piece[from].toInt() and 255
      var to = from
      val lo = FloatArray(3) { Float.MAX_VALUE }
      val hi = FloatArray(3) { -Float.MAX_VALUE }
      while (to < room.piece.size && room.piece[to].toInt() and 255 == number) {
        for (n in 3 * to until 3 * to + 3) {
          val i = tri[n]
          order.putInt(SHELL + i)
          for (k in 0..2) { lo[k] = min(lo[k], corners[3 * i + k]); hi[k] = max(hi[k], corners[3 * i + k]) }
        }
        to++
      }
      all.add(Piece(number, 3 * from, 3 * (to - from), lo, hi))
      from = to
    }
    order.position(0)
    pieces = all

    val w = SpaceRoom3.MAP_W
    val h = SpaceRoom3.MAP_H
    if (room.tone.size != w * h * 3 || room.bare.size != w * h || room.id.size != SpaceRoom3.ID_W * SpaceRoom3.ID_H) error("damaged")
    val mixed = ByteArray(w * h * 4)
    for (k in 0 until w * h) {
      for (c in 0..2) mixed[4 * k + c] = room.tone[3 * k + c]
      mixed[4 * k + 3] = room.bare[k]
    }
    tones = direct(mixed.size).put(mixed).apply { position(0) }
    ids = direct(room.id.size).put(room.id).apply { position(0) }

    wide = max((0 until 4).maxOf { round[2 * it] } - (0 until 4).minOf { round[2 * it] }, (0 until 4).maxOf { round[2 * it + 1] } - (0 until 4).minOf { round[2 * it + 1] }).toDouble()
    reach = (0 until 4).maxOf { sqrt((round[2 * it] * round[2 * it] + round[2 * it + 1] * round[2 * it + 1] + room.g * room.g).toDouble()) }
  }

  private fun direct(bytes: Int) = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder())

  /** The four corners of the floor, one after the other round it. */
  private fun plan(): FloatArray {
    val e = room.ends
    val at = ArrayList<FloatArray>()
    for (k in 0 until 8) {
      val p = floatArrayOf(e[2 * k], e[2 * k + 1])
      if (at.none { hypot(it[0] - p[0], it[1] - p[1]) < 0.05f }) at.add(p)
    }
    if (at.size != 4) error("not four corners")
    val x = at.sumOf { it[0].toDouble() } / 4
    val y = at.sumOf { it[1].toDouble() } / 4
    at.sortBy { atan2(it[1] - y, it[0] - x) }
    return FloatArray(8) { at[it / 2][it % 2] }
  }

  // ---------------------------------------------------------------- turning it

  /** Bearing of the first look. */
  val best = room.turn.start.toDouble()
  private val half = (room.turn.to - room.turn.from) / 2.0
  private val mid = (room.turn.to + room.turn.from) / 2.0
  private val free get() = half >= 179.0

  /** [yaw], or the end of the good part that is closest to it. Never more than half a turn from [yaw]. */
  fun nearest(yaw: Double): Double {
    val off = OrientationTracker.angleDiff(yaw, mid)
    return if (free || off in -half..half) yaw else yaw - off + if (off > 0) half else -half
  }

  /** What is left of a turn of [by] degrees at [yaw]: all of it within the good part, then less and less. */
  fun turned(yaw: Double, by: Double): Double {
    if (free) return by
    val off = OrientationTracker.angleDiff(yaw, mid)
    return resisted(off, by, -half, half)
  }

  /** Where a turn that goes on by itself from [yaw] for [by] degrees ends: at the latest at the end of the good part, never round to its other end. */
  fun flung(yaw: Double, by: Double): Double {
    if (free) return yaw + by
    val off = OrientationTracker.angleDiff(yaw, mid)
    return yaw - off + (off + by).coerceIn(-half, half)
  }

  /** The same up and down. */
  fun tipped(pitch: Double, by: Double) = resisted(pitch, by, PITCH_LEAST, PITCH_MOST)

  private fun resisted(x: Double, by: Double, lo: Double, hi: Double): Double {
    val over = if (by > 0) x - hi else lo - x
    return if (over <= 0) by else by * exp(-over / GIVE)
  }

  // ---------------------------------------------------------------- the camera

  /** What the room covers, seen from [d] metres from its [middle]: left, right, down and up, for a focal length of 1. As [RoomShape.frame]. */
  fun frame(yaw: Double, pitch: Double, d: Double): DoubleArray {
    val a = Math.toRadians(yaw)
    val b = Math.toRadians(pitch)
    val out = doubleArrayOf(1e9, -1e9, 1e9, -1e9)
    for (k in 0 until 8) {
      val x = points.getFloat(12 * (k and 3)) - middle[0]
      val y = points.getFloat(12 * (k and 3) + 4) - middle[1]
      val z = (if (k < 4) room.g else SpaceRoom3.WALL_TOP) - middle[2]
      val right = x * cos(a) - y * sin(a)
      val ahead = x * sin(a) + y * cos(a)
      val far = max(0.1, d + ahead * cos(b) - z * sin(b))
      val u = right / far
      val v = (ahead * sin(b) + z * cos(b)) / far
      out[0] = min(out[0], u); out[1] = max(out[1], u); out[2] = min(out[2], v); out[3] = max(out[3], v)
    }
    return out
  }

  /** How far the camera stands back so that the room fills the width as it opens, and hardly more when it is turned as far as it goes. As [RoomShape.fit]. */
  fun fit(yaw: Double, pitch: Double): Double {
    val round = hypot(wide, wide)
    var near = 0.03 * round
    var far = 1.2 * round
    repeat(18) {
      val m = (near + far) / 2
      val fits = (0..8).all { k ->
        val b = frame(if (k == 0) yaw else mid + half * (k - 4.5) / 3.5, pitch, 15.2 * m * CLOSE)
        2 * max(-b[0], b[1]) * 880 / 393 <= if (k == 0) FILL else FILL_TURNED
      }
      if (fits) far = m else near = m
    }
    return far
  }

  // ---------------------------------------------------------------- the finds

  /** What is seen in this direction, 0 = floor or wall. */
  private fun idAt(rel: Double, elevation: Double): Int {
    val x = ((rel / 360 - floor(rel / 360)) * SpaceRoom3.ID_W).toInt().coerceIn(0, SpaceRoom3.ID_W - 1)
    val y = floor((SpaceRoom3.TOP - elevation) * SpaceRoom3.ID_H / MAP_DEG).toInt()
    return if (y !in 0 until SpaceRoom3.ID_H) 0 else room.id[y * SpaceRoom3.ID_W + x].toInt() and 255
  }

  /** What is really there in this direction from the standing point: the thing it shows, else its wall or the floor. */
  fun place(rel: Double, elevation: Double): Spot {
    val u = RoomShape.unit(rel, elevation)
    val number = idAt(rel, elevation)
    if (number > 0) {
      var least = Double.MAX_VALUE
      for (p in pieces) if (p.number == number) each(p) { a, b, c -> val t = meets(ZERO, u, a, b, c); if (t > 0 && t < least) least = t }
      if (least < 1e3) return Spot(DoubleArray(3) { u[it] * least }, number, -1)
    }
    var t = if (u[2] < -1e-6) room.g / u[2] else Double.MAX_VALUE
    var wall = 4
    for (k in 0 until 4) {
      val c = room.out[2 * k] * u[0] + room.out[2 * k + 1] * u[1]
      if (c > 1e-6 && room.away[k] / c < t) { t = room.away[k] / c; wall = k }
    }
    if (u[2] > 1e-6) t = min(t, CEILING / u[2])
    return Spot(DoubleArray(3) { u[it] * t }, 0, wall)
  }

  /** From [eye] the find isn't in plain sight: something stands before it, or what it is on is left out. [gone]: which things are, by number. */
  fun hides(s: Spot, eye: DoubleArray, gone: BooleanArray): Boolean {
    if (s.piece > 0 && gone[s.piece]) return true
    if (s.wall in 0..3 && room.left(s.wall, eye[0], eye[1])) return true
    val way = DoubleArray(3) { eye[it] - s.at[it] }
    val long = sqrt(way[0] * way[0] + way[1] * way[1] + way[2] * way[2])
    if (long < 0.2) return false
    for (k in 0..2) way[k] /= long
    for (p in pieces) {
      if (gone[p.number] || !crosses(p, s.at, way, long)) continue
      var hit = false
      each(p) { a, b, c ->
        if (hit) return@each
        val t = meets(s.at, way, a, b, c)
        if (t < OWN || t > long) return@each
        val x = s.at[0] + way[0] * t
        val y = s.at[1] + way[1] * t
        val z = s.at[2] + way[2] * t
        // The mesh is a little larger than the thing: only what the map gives to it is drawn
        hit = idAt(Math.toDegrees(atan2(x, y)), Math.toDegrees(atan2(z, hypot(x, y)))) == p.number
      }
      if (hit) return true
    }
    return false
  }

  private inline fun each(p: Piece, block: (Int, Int, Int) -> Unit) {
    for (k in p.first until p.first + p.count step 3) block(tri[k], tri[k + 1], tri[k + 2])
  }

  private fun crosses(p: Piece, from: DoubleArray, way: DoubleArray, long: Double): Boolean {
    var a = 0.0
    var b = long
    for (k in 0..2) {
      if (abs(way[k]) < 1e-9) { if (from[k] < p.lo[k] || from[k] > p.hi[k]) return false; continue }
      val s = (p.lo[k] - from[k]) / way[k]
      val t = (p.hi[k] - from[k]) / way[k]
      a = max(a, min(s, t))
      b = min(b, max(s, t))
    }
    return a <= b
  }

  /** How far along [way] from [from] this triangle is; -1 = it isn't on the way. */
  private fun meets(from: DoubleArray, way: DoubleArray, a: Int, b: Int, c: Int): Double {
    val p = corners
    val x0 = p[3 * a].toDouble(); val y0 = p[3 * a + 1].toDouble(); val z0 = p[3 * a + 2].toDouble()
    val x1 = p[3 * b] - x0; val y1 = p[3 * b + 1] - y0; val z1 = p[3 * b + 2] - z0
    val x2 = p[3 * c] - x0; val y2 = p[3 * c + 1] - y0; val z2 = p[3 * c + 2] - z0
    val hx = way[1] * z2 - way[2] * y2
    val hy = way[2] * x2 - way[0] * z2
    val hz = way[0] * y2 - way[1] * x2
    val det = x1 * hx + y1 * hy + z1 * hz
    if (det > -1e-12 && det < 1e-12) return -1.0
    val sx = from[0] - x0; val sy = from[1] - y0; val sz = from[2] - z0
    val u = (sx * hx + sy * hy + sz * hz) / det
    if (u < 0 || u > 1) return -1.0
    val qx = sy * z1 - sz * y1
    val qy = sz * x1 - sx * z1
    val qz = sx * y1 - sy * x1
    val v = (way[0] * qx + way[1] * qy + way[2] * qz) / det
    if (v < 0 || u + v > 1) return -1.0
    return (x2 * qx + y2 * qy + z2 * qz) / det
  }

  companion object {
    /** Corners before those of the things. */
    const val SHELL = 20
    /** Degrees from the first to the last row of the maps. */
    const val MAP_DEG = 90.0
    /** Up and down, degrees: free within these two, and where it starts. */
    const val PITCH_LEAST = 35.0
    const val PITCH_MOST = 70.0
    const val PITCH = 50.0
    /** Beyond its ends the room follows the finger less and less: after so many degrees a third of it. */
    private const val GIVE = 9.0
    private const val FILL = 0.95
    private const val FILL_TURNED = 1.12
    /** The nearest the page puts the camera, as a factor (roomPose in stage.ts). */
    private const val CLOSE = 1.034
    /** Nobody measured the ceiling: a find above the pictures of a wall stays under this, metres above the eye. */
    private const val CEILING = 1.1
    /** Metres round a find that can't hide it: it is on them. */
    private const val OWN = 0.12
    private val ZERO = DoubleArray(3)

    /** On the worker. Null = damaged, or no memory: the view from above is that of before. */
    fun of(packed: ByteArray): SpaceView? = try {
      SpaceView(SpaceRoom3.unpack(packed) ?: error("damaged"))
    } catch (e: Throwable) { // incl. OutOfMemoryError
      Log.w("GLINT_SPACE", "no room from above: ${e.message ?: e.javaClass.simpleName}")
      null
    }
  }
}

/**
 * Draws a [SpaceView] (work/sphere/model/ALGORITHM.md, "Drawing"). The only large pictures are those of the view from inside, which [PanoBox] has on the graphics chip
 * already: every pixel looks into them in its direction from where the person stood. So from there both views show the same, and the way between them has no jump.
 * All calls on the GL thread.
 */
internal class SpaceDraw {
  private var program: GlProgram? = null
  private var copy: GlProgram? = null
  private var vao = 0
  private var empty = 0
  private var points = 0
  private var order = 0
  private var tones = 0
  private var ids = 0
  private var frame = 0
  private var colour = 0
  private var depth = 0
  private var w = 0
  private var h = 0
  private var view: SpaceView? = null
  private var sent = 0

  /** How much of each thing is there, by number: one that is left out from here fades. */
  private var there = FloatArray(0)
  private var gone = BooleanArray(256)
  private var goneFor: DoubleArray? = null
  private var lastNs = 0L

  /** Things still fade in or out. */
  var moving = false; private set

  fun ready(v: SpaceView) = view === v && sent == PARTS

  /** The context has gone, and everything in it. */
  fun lost() {
    program = null
    copy = null
    vao = 0; empty = 0
    forget()
    frame = 0; colour = 0; depth = 0; w = 0; h = 0
  }

  private fun forget() {
    points = 0; order = 0; tones = 0; ids = 0
    view = null
    sent = 0
    there = FloatArray(0)
    goneFor = null
    moving = false
  }

  /** Another room, or none: lets go of the last one. */
  fun drop() {
    if (program != null) {
      GLES30.glDeleteBuffers(2, intArrayOf(points, order), 0) // 0 is left alone
      GLES30.glDeleteTextures(2, intArrayOf(tones, ids), 0)
      dropFrame()
    }
    forget()
  }

  private fun dropFrame() {
    if (frame == 0) return
    GLES30.glDeleteFramebuffers(1, intArrayOf(frame), 0)
    GLES30.glDeleteTextures(1, intArrayOf(colour), 0)
    GLES30.glDeleteRenderbuffers(1, intArrayOf(depth), 0)
    frame = 0; colour = 0; depth = 0; w = 0; h = 0
  }

  /** One part of [v]: call it once a frame until [ready]. Throws when this phone can't draw it. */
  fun send(v: SpaceView) {
    if (view !== v) { drop(); view = v }
    var n = 0
    while (GLES30.glGetError() != GLES30.GL_NO_ERROR && n < 16) n++
    val a = IntArray(2)
    when (sent) {
      0 -> if (program == null) {
        val p = GlProgram(SPACE_VERT, SPACE_FRAG)
        copy = GlProgram(LAST_VERT, LAST_FRAG)
        GLES30.glGenVertexArrays(2, a, 0)
        vao = a[0]
        empty = a[1]
        program = p
      }
      1 -> {
        GLES30.glGenBuffers(2, a, 0)
        points = a[0]
        order = a[1]
        GLES30.glBindVertexArray(vao)
        GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, points)
        GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, v.points.capacity(), v.points, GLES30.GL_STATIC_DRAW)
        GLES30.glEnableVertexAttribArray(0)
        GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, 12, 0)
        GLES30.glBindBuffer(GLES30.GL_ELEMENT_ARRAY_BUFFER, order)
        GLES30.glBufferData(GLES30.GL_ELEMENT_ARRAY_BUFFER, v.order.capacity(), v.order, GLES30.GL_STATIC_DRAW)
        GLES30.glBindVertexArray(0)
      }
      2 -> tones = map(GLES30.GL_LINEAR, SpaceRoom3.MAP_W, SpaceRoom3.MAP_H, GLES30.GL_RGBA8, GLES30.GL_RGBA, v.tones)
      3 -> ids = map(GLES30.GL_NEAREST, SpaceRoom3.ID_W, SpaceRoom3.ID_H, GLES30.GL_R8, GLES30.GL_RED, v.ids)
      else -> return
    }
    val bad = GLES30.glGetError()
    if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
    sent++
    if (sent == PARTS) Log.i(TAG, "room from above: ${v.points.capacity() / 12} corners, ${v.order.capacity() / 12} triangles, ${v.pieces.size} things")
  }

  private fun map(filter: Int, wide: Int, tall: Int, inner: Int, kind: Int, data: ByteBuffer): Int {
    val a = IntArray(1)
    GLES30.glGenTextures(1, a, 0)
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, a[0])
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, filter)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, filter)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_REPEAT)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1)
    data.position(0)
    GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, inner, wide, tall, 0, kind, GLES30.GL_UNSIGNED_BYTE, data)
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
    return a[0]
  }

  /** The picture of its own, as large as the view, with depth. Throws when this phone can't make one. */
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

  /** Which things are left out for this eye, by number. The same array until the eye moves. */
  fun left(v: SpaceView, eye: DoubleArray): BooleanArray {
    val was = goneFor
    if (was == null || (0..2).any { abs(was[it] - eye[it]) > MOVED }) {
      gone = v.room.hidden(eye[0], eye[1], eye[2])
      goneFor = eye.copyOf()
    }
    return gone
  }

  /**
   * Into the view of [width] x [height] px, which has been wiped. [eye]: from the standing point, metres. [above]: 0 = inside, 1 = from above.
   * [set] fills in the camera, the pictures and all else [SPACE_FRAG] shares with [SPHERE_FRAG]. [still]: nothing fades.
   */
  fun draw(width: Int, height: Int, eye: DoubleArray, above: Double, nowNs: Long, still: Boolean, set: (GlProgram) -> Unit) {
    val p = program ?: return
    val c = copy ?: return
    val v = view ?: return
    if (sent < PARTS) return
    fade(v, eye, nowNs, still)
    frameOf(width, height)
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, frame)
    GLES30.glViewport(0, 0, width, height)
    GLES30.glDisable(GLES30.GL_CULL_FACE)
    GLES30.glDepthMask(true)
    GLES30.glClearColor(0f, 0f, 0f, 0f)
    GLES30.glClearDepthf(1f)
    GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT or GLES30.GL_DEPTH_BUFFER_BIT)
    p.use()
    set(p)
    bind(TONES, tones, p, "To")
    bind(IDS, ids, p, "Id")
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    // The walls come down on the way out: from inside they go up beyond the last row of the photos
    p.set("Ct", SpaceRoom3.WALL_TOP + (HIGH - SpaceRoom3.WALL_TOP) * (1 - above) * (1 - above))
    p.set("Pe", eye[0], eye[1], eye[2])
    val out = BooleanArray(4) { v.room.left(it, eye[0], eye[1]) }
    GLES30.glUniform2fv(p.at("Wn"), 4, v.room.out, 0)
    GLES30.glUniform4fv(p.at("Wd"), 1, v.room.away, 0)
    p.set("Wo", if (out[0]) 1.0 else 0.0, if (out[1]) 1.0 else 0.0, if (out[2]) 1.0 else 0.0, if (out[3]) 1.0 else 0.0)
    p.set("So", 1.0)
    GLES30.glBindVertexArray(vao)
    GLES30.glEnable(GLES30.GL_BLEND)
    GLES30.glBlendFunc(GLES30.GL_ONE, GLES30.GL_ONE_MINUS_SRC_ALPHA)

    // Floor and walls first and without depth: nothing of the room is ever behind them
    GLES30.glDisable(GLES30.GL_DEPTH_TEST)
    GLES30.glUniform1i(p.at("Kd"), 0)
    p.set("Nw", 0.0, 0.0)
    GLES30.glDrawArrays(GLES30.GL_TRIANGLE_FAN, 0, 4)
    GLES30.glUniform1i(p.at("Kd"), 1)
    for (k in 0 until 4) if (!out[k]) {
      p.set("Nw", v.room.out[2 * k].toDouble(), v.room.out[2 * k + 1].toDouble())
      GLES30.glDrawArrays(GLES30.GL_TRIANGLE_FAN, 4 + 4 * k, 4)
    }

    // The things from far to near, because their outlines are soft
    GLES30.glEnable(GLES30.GL_DEPTH_TEST)
    GLES30.glDepthFunc(GLES30.GL_LEQUAL)
    GLES30.glUniform1i(p.at("Kd"), 2)
    for (q in v.pieces.sortedByDescending { q -> (0..2).sumOf { val x = (q.lo[it] + q.hi[it]) / 2 - eye[it]; x * x } }) {
      val much = there[q.number]
      if (much <= 0f) continue
      p.set("Pc", q.number.toDouble())
      if (much < 1f) { // its own depth first, so that it doesn't shine through itself
        GLES30.glColorMask(false, false, false, false)
        GLES30.glDrawElements(GLES30.GL_TRIANGLES, q.count, GLES30.GL_UNSIGNED_INT, q.first * 4)
        GLES30.glColorMask(true, true, true, true)
      }
      p.set("So", much.toDouble())
      GLES30.glDrawElements(GLES30.GL_TRIANGLES, q.count, GLES30.GL_UNSIGNED_INT, q.first * 4)
    }
    GLES30.glDisable(GLES30.GL_DEPTH_TEST)
    GLES30.glDisable(GLES30.GL_BLEND)

    // The depth is not needed again: it never has to leave the chip
    GLES30.glInvalidateFramebuffer(GLES30.GL_FRAMEBUFFER, 1, intArrayOf(GLES30.GL_DEPTH_ATTACHMENT), 0)
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
    GLES30.glViewport(0, 0, width, height)
    c.use()
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, colour)
    GLES30.glUniform1i(c.at("T"), 0)
    c.set("Al", 1.0)
    GLES30.glBindVertexArray(empty)
    GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    GLES30.glBindVertexArray(0)
  }

  private fun fade(v: SpaceView, eye: DoubleArray, nowNs: Long, still: Boolean) {
    val left = left(v, eye)
    val first = there.isEmpty()
    if (first) there = FloatArray(256)
    val step = if (first || still) 1f else ((nowNs - lastNs) / 1e6 / FADE_MS).coerceIn(0.0, 0.25).toFloat()
    lastNs = nowNs
    moving = false
    for (q in v.pieces) {
      val to = if (left[q.number]) 0f else 1f
      val x = there[q.number]
      there[q.number] = if (to > x) min(to, x + step) else max(to, x - step)
      if (there[q.number] != to) moving = true
    }
  }

  private fun bind(unit: Int, texture: Int, p: GlProgram, name: String) {
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + unit)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
    GLES30.glUniform1i(p.at(name), unit)
  }

  private companion object {
    const val TAG = "GLINT_SPACE"
    /** Steps of [send]: program, mesh, tones, map of the things. */
    const val PARTS = 4
    /** Texture units after those of [SPHERE_FRAG]. */
    const val TONES = 6
    const val IDS = 7
    /** Metres above the eye: how far up the walls go as long as one stands inside. */
    const val HIGH = 2.4
    /** Metres the eye moves before it is asked again what is left out. */
    const val MOVED = 0.02
    const val FADE_MS = 240.0
  }
}

/**
 * Names as in [PANO_VERT]. A = the place, from the standing point; Rc = where that is; Ct = how high the walls go. Kd = 0 the floor, 1 a wall, 2 a thing.
 */
internal const val SPACE_VERT = """#version 300 es
precision highp float;precision highp int;
uniform vec3 P0,Rc;uniform vec2 Yp,Ro,Vw;uniform float Fo,Cy,Ct;uniform int Kd;
layout(location=0) in vec3 A;out vec3 vD;
void main(){vD=A;if(Kd==1&&A.z>0.)vD.z=Ct;
 vec3 v=vD+Rc-P0;float ca=cos(Yp.x),sa=sin(Yp.x),cb=cos(Yp.y),sb=sin(Yp.y);
 vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);
 vec2 s=vec2(q.x*Ro.x-q.z*Ro.y,q.x*Ro.y+q.z*Ro.x);
 gl_Position=vec4(2.*Fo/Vw.x*s.x,(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.1,q.y);}"""

/**
 * The photo in the direction of each place from the standing point, as [SPHERE_FRAG] finds it: Pv, Sh, Fd, Bd the band, Lp, Lw, Fl, La, Ld what lies below it. The direction is
 * worked out here and not at the corners, so straight lines stay straight, and there is no seam where the turn closes.
 * To = the plain tone of floor and walls, in A how much of the photo to show there: what a thing hid is never made up. Id = which thing is seen in each direction,
 * [SpaceRoom3.ID_W] x [SpaceRoom3.ID_H]; Pc = this one: of the four nearest dots of that map its own share must be half, that is its outline. Its back, which no photo saw, is a soft
 * dark tone. Pe = the eye, Wn, Wd, Wo = the walls and which of them are left out, Nw = this one's outward direction, So = how much of this thing is there.
 * While a scan is played again (Cu, Cv) a thing isn't there before the scan has seen its direction; floor and walls are their plain tone.
 * From above a joint between two tiles is thinner than a pixel: cr keeps the pictures a little crisper than the chip would.
 * The last step to the screen is a little brighter from above (.82): for the eye, not more detail.
 */
internal const val SPACE_FRAG = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
in vec3 vD;uniform sampler2D Pv,Sh,Lp,Lw,La,To,Id;uniform vec3 Pe;uniform vec2 Bd,Ld,Nw,Wn[4];uniform vec4 Wd,Wo;
uniform float Fd,Fl,Rv,Ex,Ly,Cu,Ab,Op,Pc,So,Ct,Cv[72];uniform int Kd;out vec4 O;
const float TAU=6.2831853;
float cov(float a){float x=fract(a+1.)*72.,f=fract(x);int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
float own(ivec2 p){p=ivec2((p.x+2880)%2880,clamp(p.y,0,719));return abs(texelFetch(Id,p,0).r*255.-Pc)<.5?1.:0.;}
vec3 soft(sampler2D t,vec2 p,float px,float lod){vec2 h=vec2(.5*exp2(lod)/px);h.y*=float(textureSize(t,0).x)/float(textureSize(t,0).y);
 return .25*(textureLod(t,p+h*vec2(-1.,-1.),lod).rgb+textureLod(t,p+h*vec2(1.,-1.),lod).rgb+textureLod(t,p+h*vec2(-1.,1.),lod).rgb+textureLod(t,p+h,lod).rgb);}
void main(){vec3 d=vD;float l=max(length(d.xy),1e-6),a=atan(d.x,d.y+1e-9)/TAU,u1=fract(a),u2=fract(a+.5)-.5,e=atan(d.z,l),v=(Bd.x-e)/Bd.y;
 vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;
 vec2 at=vec2(u1,v),gx=vec2(g.x,dFdx(v)),gy=vec2(g.y,dFdy(v));
 vec2 q=.5+atan(l,-d.z)*Ld.x*vec2(d.x,-d.y)/l,qx=dFdx(q),qy=dFdy(q);float cr=mix(1.,.65,Ab);gx*=cr;gy*=cr;qx*=cr;qy*=cr;vec2 m=vec2(u1,(18.-degrees(e))/90.);
 vec3 fw=max(fwidth(vD),vec3(1e-6));vec4 to=textureLod(To,m,0.);float al=1.,cv=cov(a),se=mix(1.,smoothstep(.2,.9,cv),Cu);
 if(Kd==2){vec2 f=m*vec2(2880.,720.)-.5,n=floor(f),w=f-n;ivec2 i=ivec2(n);
  float s=mix(mix(own(i),own(i+ivec2(1,0)),w.x),mix(own(i+ivec2(0,1)),own(i+ivec2(1,1)),w.x),w.y);
  al=clamp((s-.5)/max(fwidth(s),.02)+.5,0.,1.)*se;if(al<.02)discard;}
 else{vec4 r=Wd-vec4(dot(Wn[0],d.xy),dot(Wn[1],d.xy),dot(Wn[2],d.xy),dot(Wn[3],d.xy)),rw=max(fwidth(r),vec4(1e-6));
  r=mix(vec4(1.),clamp(r/rw,0.,1.),Wo);al=r.x*r.y*r.z*r.w;
  if(Kd==1)al*=clamp((Ct-d.z)/fw.z,0.,1.)*smoothstep(0.,.012,dot(Nw,normalize(d-Pe).xy));}
 float w=0.;if(Ld.y>0.&&q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.)w=textureLod(La,q,0.).r*Ld.y;
 vec3 b=vec3(0),f=vec3(0),c;
 if(Kd==2&&!gl_FrontFacing){if(w<1.)b=soft(Pv,at,2048.,3.6);if(w>0.)f=soft(Lp,q,512.,3.);c=mix(b,f,w)*.55;}
 else{
  if(w<1.){if(v<0.){float up=-v*Bd.y;b=textureLod(Pv,at,min(5.+7.*up,11.)).rgb*(.85+.15*exp(-7.*up));}
   else{if(Fd<1.)b=textureGrad(Pv,at,gx,gy).rgb;if(Fd>0.)b=mix(b,textureGrad(Sh,at,gx,gy).rgb,Fd);if(v>1.)b=to.rgb;}}
  if(w>0.){if(Fl<1.)f=textureGrad(Lp,q,qx,qy).rgb;if(Fl>0.)f=mix(f,textureGrad(Lw,q,qx,qy).rgb,Fl);}
  c=mix(b,f,w);if(Kd<2)c=mix(to.rgb,c,m.y<0.?1.:to.a);}
 vec3 x=vec3(Ex*mix(1.,.82,Ab));c=pow(c,x);
 float L=dot(c,vec3(.3,.6,.1)),k=smoothstep(.52,.86,cv);vec3 t=mix(vec3(1.,.60,.18),vec3(.15,.80,.49),k);
 c=mix(c,mix(mix(c,t,.35),t*(.16+L*1.25),Ab),Ly);
 if(Kd<2)c=mix(pow(to.rgb,x),c,se);
 if(Kd==1)c=mix(c,vec3(.659,.690,.675),Ab*(1.-smoothstep(1.7,2.7,(Ct-d.z)/fw.z)));
 float z=1.-smoothstep(Rv-.9,Rv,length(d)),fr=smoothstep(0.,.5,z)*(1.-smoothstep(.5,1.,z))*step(Rv,30.);al*=smoothstep(0.,.25,z)*So;
 c=mix(c,vec3(.18,.95,.56),clamp(fr*1.4,0.,1.)*.85);
 O=vec4(clamp(c,0.,1.)*al*Op,al);}"""
