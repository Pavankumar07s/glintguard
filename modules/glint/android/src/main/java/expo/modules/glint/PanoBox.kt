package expo.modules.glint

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.opengl.GLES11Ext
import android.opengl.GLES30
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The maths of standing inside the picture (docs/ROOMVIEW.md, 3.2 and 7). Pure, and copied line by line in
 * tools/test_roomview.py. rel = degrees from the start of the scan, positive to the right; elevation = degrees above the
 * horizon; lengths in dp. A "ray" is (to the right, up) for one step ahead, in the level picture.
 */
internal object PanoView {
  /** 1x is never narrower or wider than this, degrees across. */
  const val ACROSS_MIN = 38.0
  const val ACROSS_MAX = 60.0
  /** dp one picture pixel may cover at the zoom limit. */
  const val DP_PER_PIXEL = 1.2
  const val ZOOM_LEAST = 2.0
  const val ZOOM_MOST = 4.0
  const val ZOOM_OUT = 0.8
  /** Degrees the end of the view may lie past the edge of the pictures, and where looking up and down ends for good. */
  const val PAST_EDGE = 5.0
  const val TILT_END = 80.0
  /** The soft ends: how much further it gives at most, degrees and ln(zoom). */
  const val TILT_GIVE = 8.0
  const val ZOOM_GIVE = 0.2

  /** dp for each unit of tan(angle) at 1x: the seen band fills [tall], and the view stays between 38 and 60 degrees wide. */
  fun focal1x(wide: Double, tall: Double, bandDeg: Double): Double {
    val half = Math.toRadians(bandDeg.coerceIn(5.0, 160.0) / 2)
    val across = Math.toDegrees(2 * atan(wide / max(tall, 60.0) * tan(half))).coerceIn(ACROSS_MIN, ACROSS_MAX)
    return wide / 2 / tan(Math.toRadians(across / 2))
  }

  fun maxZoom(ppd: Double, focal1x: Double): Double =
    (DP_PER_PIXEL * ppd / Math.toRadians(focal1x)).coerceIn(ZOOM_LEAST, ZOOM_MOST)

  /** A soft end: past [lo] and [hi] it gives less and less, never more than [give]. No step, also not in its speed. */
  fun soft(x: Double, lo: Double, hi: Double, give: Double): Double = when {
    x > hi -> hi + give * (1 - exp((hi - x) / give))
    x < lo -> lo - give * (1 - exp((x - lo) / give))
    else -> x
  }

  /**
   * The lowest and the highest tilt, when the view reaches [half] degrees up and down from its middle: its ends stay within
   * [PAST_EDGE] of the pictures. Where it reaches further than both, it stays in between, as level as it can. With the real [floor] of the
   * room (5.12) one may look down to one's feet.
   */
  fun tilts(topDeg: Double, heightDeg: Double, half: Double, floor: Boolean = false): Pair<Double, Double> {
    val end = TILT_END - TILT_GIVE
    val lo = topDeg - heightDeg - PAST_EDGE + half
    val hi = topDeg + PAST_EDGE - half
    val middle = (lo + hi) / 2
    return (if (floor) -end else min(lo, middle).coerceIn(-end, end)) to max(hi, middle).coerceIn(-end, end)
  }

  /** Inside, on the photos alone: the shorter side of the view shows this at 1x, degrees, however the phone is held. */
  const val SPHERE_ACROSS = 38.0
  /** Straight down as far as [aim] goes. */
  const val SPHERE_END = 85.0
  /** The plain patch below the feet fills no more of the free height than this. */
  const val PLAIN_MOST = 0.25

  fun sphere1x(wide: Double, tall: Double): Double = max(min(wide, tall), 60.0) / 2 / tan(Math.toRadians(SPHERE_ACROSS / 2))

  /**
   * How far the view reaches from its middle, dp towards the ceiling and towards the floor, when [above] and [below] of it are free, it is
   * [wide], and the phone is tilted by [roll].
   */
  fun reach(above: Double, below: Double, wide: Double, roll: Double): DoubleArray {
    val c = cos(Math.toRadians(roll))
    val side = abs(sin(Math.toRadians(roll))) * wide / 2
    val a = max(above, 0.0)
    val b = max(below, 0.0)
    return doubleArrayOf(side + abs(c) * (if (c >= 0) a else b), side + abs(c) * (if (c >= 0) b else a))
  }

  /**
   * The lowest and the highest tilt inside, on the photos alone. [up] and [down]: what [reach] says, [focal]: dp for each unit of
   * tan(angle). The upper end of the view stops at [top], the last row that was photographed. Without the lower part its lower end stops at
   * [bottom] too, and where the view is higher than the photos they are in its middle. [low], 0..1: how far the lower part has opened it.
   * With all of it one may look down until the plain patch of [plain] degrees below the feet fills [PLAIN_MOST] of the view.
   */
  fun sphereTilts(top: Double, bottom: Double, plain: Double, low: Double, up: Double, down: Double, focal: Double): Pair<Double, Double> {
    val hi = top - Math.toDegrees(atan(up / focal))
    val lo = bottom + Math.toDegrees(atan(down / focal))
    val middle = (lo + hi) / 2
    val feet = if (plain <= 0) -SPHERE_END else -90 + plain + Math.toDegrees(atan((down - PLAIN_MOST * (up + down)) / focal))
    val lowest = min(lo, middle) + (min(feet, hi) - min(lo, middle)) * low
    val highest = max(hi, middle) + (hi - max(hi, middle)) * low
    return min(lowest, highest).coerceIn(-SPHERE_END, SPHERE_END) to max(lowest, highest).coerceIn(-SPHERE_END, SPHERE_END)
  }

  /** The ray through a point [dx] right of and [dy] below the middle, with the picture turned by -[roll] on the screen. */
  fun ray(dx: Double, dy: Double, focal: Double, roll: Double): DoubleArray {
    val x = dx / focal
    val y = -dy / focal
    val r = Math.toRadians(roll)
    return doubleArrayOf(x * cos(r) + y * sin(r), -x * sin(r) + y * cos(r))
  }

  /** (rel, elevation) of a ray when the middle looks at ([yaw], [tilt]). rel stays close to yaw: it is not wrapped. */
  fun direction(yaw: Double, tilt: Double, ray: DoubleArray): DoubleArray {
    val t = Math.toRadians(tilt)
    val ahead = cos(t) - ray[1] * sin(t)
    val up = sin(t) + ray[1] * cos(t)
    return doubleArrayOf(yaw + Math.toDegrees(atan2(ray[0], ahead)), Math.toDegrees(atan2(up, hypot(ray[0], ahead))))
  }

  /** (yaw, tilt) of the middle so that [ray] looks at ([rel], [elevation]): what keeps the picture under the finger. */
  fun aim(rel: Double, elevation: Double, ray: DoubleArray): DoubleArray {
    val long = sqrt(1 + ray[0] * ray[0] + ray[1] * ray[1])
    val s = long * sin(Math.toRadians(elevation)) / sqrt(1 + ray[1] * ray[1])
    val t = (asin(s.coerceIn(-1.0, 1.0)) - atan(ray[1])).coerceIn(-LAST_TILT, LAST_TILT)
    return doubleArrayOf(rel - Math.toDegrees(atan2(ray[0], cos(t) - ray[1] * sin(t))), Math.toDegrees(t))
  }

  private const val LAST_TILT = 1.5
}

/**
 * The sharp picture of the user's own room (docs/ROOMVIEW.md, 5.4 and 7), each point coloured by its direction from where the
 * person stood. With a distance map it lies on the real shape of the room, [RoomShape] (docs/ROOM3D.md, 4.5); without one on the
 * inside of the assumed box.
 *
 * From inside there is no shape at all ([spherical]): each pixel looks up the photo in its direction, in the band of the turn or in the round
 * picture of what lies below it, [Low]. The eye is where the photos were taken. The surface is for the way out and from above: with a
 * [SpaceView] it is the real floor, the walls and the things, drawn from the very same photos ([SpaceDraw]); else the shape.
 *
 * The small preview is there first. The sharp tiles are decoded one at a time on the worker, sent to the graphics chip in
 * slices, one a frame, and fade in when all are there. Every other call comes on the GL thread.
 */
internal class PanoBox(
  /** Runs a block on the worker. False = the view is going. */
  private val work: (() -> Unit) -> Boolean,
  /** Runs a block on the GL thread, then draws. */
  private val onGl: (() -> Unit) -> Unit,
) {
  /** What the worker makes of a [PanoSource] before it can be shown. */
  class Ready(
    val source: PanoSource,
    val previewW: Int, val previewH: Int, val preview: ByteBuffer,
    /** 0 = not seen, rising to 255 over [SOFT_EDGE] degrees inside the edge */
    val soft: ByteBuffer,
    val seen: BooleanArray, val seenW: Int, val seenH: Int,
    /** from the distance map; null = the assumed box */
    val shape: RoomShape?,
    /** the real floor, RGBA, how much of it to show in A. Null = the plain one */
    val floor: Floor? = null,
    /** for the view from inside on the photos alone. Null = not asked for: the view on the shape */
    val sphere: Sphere? = null,
    /** the photos below the band. Null = there are none (yet) */
    val low: Low? = null,
    /** the room from above, made of those photos. Null = there is none (yet): the shape */
    val space: SpaceView? = null,
  )

  /**
   * Where the photos of the turn end. [mask], RGBA, as large as [Ready.seen]: G = how much of the photo to show, 0 on its edge, the lower one
   * made level; R = the same for a room whose lower part takes over there, without a fade at the lower edge; B = 1 where the wall's own tone
   * goes on above. [top] and [bottom]: the last rows that were photographed nearly all the way round, degrees.
   */
  class Sphere(val mask: ByteBuffer, val top: Double, val bottom: Double)

  /** The lower part ([RoomLow]), its small parts unpacked. [on]: how much of it covers the band, [onW] x [onW]. */
  class Low(val source: RoomLow, val px: Int, val small: ByteBuffer, val onW: Int, val on: ByteArray) {
    fun same(o: RoomLow) = source === o || source.px == o.px && source.edgeDeg == o.edgeDeg && source.small.contentEquals(o.small) && source.on.contentEquals(o.on)
  }

  class Floor(val px: Int, val pixels: ByteBuffer, val side: Double, val ground: Double)

  /** The parts of a [PanoSource], unpacked and as they are. [shape]: null = no distances, or no room in them. */
  class Plain(val w: Int, val h: Int, val pixels: ByteBuffer, val seen: BooleanArray, val seenW: Int, val seenH: Int, val shape: RoomShape?)

  private var ready: Ready? = null
  private var program: GlProgram? = null
  private var vao = 0
  private var box = 0
  private var small = 0
  private var mask = 0
  /** For the view from inside on the photos alone. Null = this phone can't: the view on the shape. */
  private var sphere: GlProgram? = null
  private var empty = 0
  private var ends = 0
  /** What lies below the band; [lowOff]: it didn't work here. */
  private var low: Low? = null
  private var lowSmall = 0
  private var lowMask = 0
  private var lowOff = false
  /** How much of it shows, 0..1: when it comes while the room is open it fades in. */
  private var lowLaid = 1.0
  private var lowFrom = 0L
  /** For the surface: how far what is seen is, and the plain tone behind things. */
  private var truth = 0
  private var beside = 0
  /** The real floor of a room that has one; [floorOff]: it didn't work here, the plain one is drawn. */
  private var ground: Floor? = null
  private var floor = 0
  private var floorOff = false
  /** How much of it shows, 0..1: one that comes while the room is open fades in. */
  private var laid = 1.0
  private var laidFrom = 0L
  private var smallUp = false
  private val surface = RoomSurface()
  /** This phone can't draw a surface, or not this one: the box. */
  private var boxOnly = false
  /** The room from above. [spaceOff]: it didn't work here. */
  private val drawer = SpaceDraw()
  private var spaceView: SpaceView? = null
  private var spaceOff = false
  /** One that came while the room is open: it goes to the graphics chip while the shape is still drawn, until [take]. */
  private var coming: SpaceView? = null
  private var nowNs = 0L
  private var still = false

  // ---- the sharp part
  /** A picture as large as it was taken, that comes in tiles: the band, or the round one below it. */
  private inner class Sheet(private val name: String, private val round: Boolean) {
    var texture = 0
    var wide = 0
    var tall = 0
    var tiles: List<ByteArray> = emptyList()
    /** tiles in a row */
    var across = 1
    var turn = 0 // goes up when what the worker is doing is no longer wanted
    var shrink = 1
    var next = 0
    var asked = false
    var tile: Tile? = null
    var row = 0
    var whole = false
    var failed = false
    var fadeFrom = 0L
    var fade = 0f
    val begun get() = asked || tile != null || next > 0
    /** How much of it lies over the small one. */
    val shown get() = if (whole) fade.toDouble() else 0.0

    fun of(wide: Int, tall: Int, tiles: List<ByteArray>, across: Int) {
      this.wide = wide
      this.tall = tall
      this.tiles = tiles
      this.across = max(across, 1)
    }

    private val high get() = tall / max(1, (tiles.size + across - 1) / across)

    fun forget() {
      turn++
      if (texture != 0 && program != null) GLES30.glDeleteTextures(1, intArrayOf(texture), 0)
      texture = 0
      next = 0
      asked = false
      tile = null
      row = 0
      whole = false
      failed = false
      fadeFrom = 0L
      fade = 0f
    }

    fun fail(why: String) {
      Log.w(TAG, "sharp $name: $why")
      forget()
      failed = true
    }

    /** True = it goes on in the next frame. */
    fun fadeIn(nowNs: Long, fadeMs: Double): Boolean {
      if (!whole || fade >= 1f) return false
      if (fadeFrom == 0L) fadeFrom = nowNs
      fade = ((nowNs - fadeFrom) / 1e6 / fadeMs).coerceIn(0.0, 1.0).toFloat()
      return fade < 1f
    }

    /** One slice, or the question for the next tile. */
    fun load(r: Ready): Boolean {
      if (texture == 0) {
        if (tiles.isEmpty()) error("no tiles")
        val limit = IntArray(1)
        GLES30.glGetIntegerv(GLES30.GL_MAX_TEXTURE_SIZE, limit, 0)
        shrink = 1
        while (max(wide, tall) / shrink > limit[0]) shrink *= 2
        if (!room()) { // not enough memory for all of it: half of it is still sharper than the preview
          shrink *= 2
          if (!room()) error("no memory")
        }
        Log.i(TAG, "sharp $name ${wide / shrink} x ${tall / shrink} of $wide x $tall, limit ${limit[0]}")
      }
      val t = tile
      if (t == null) {
        if (next >= tiles.size) {
          GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
          GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
          GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D)
          val bad = GLES30.glGetError()
          if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
          whole = true
          return true
        }
        if (!asked) ask(r, next)
        return false // the worker calls when it is there
      }
      val rows = min(SLICE, t.h - row)
      t.pixels.position(row * t.w * 4)
      GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
      GLES30.glTexSubImage2D(
        GLES30.GL_TEXTURE_2D, 0, next % across * TILE / shrink, next / across * high / shrink + row, t.w, rows, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, t.pixels,
      )
      row += rows
      if (row >= t.h) {
        tile = null
        row = 0
        next++
      }
      return true
    }

    /** An empty texture for all of it. False = the graphics memory is full. */
    private fun room(): Boolean {
      val w = wide / shrink
      val h = tall / shrink
      clearErrors()
      texture = texture(GLES30.GL_LINEAR_MIPMAP_LINEAR, round)
      var levels = 1
      while (max(w, h) shr levels > 0) levels++
      GLES30.glTexStorage2D(GLES30.GL_TEXTURE_2D, levels, GLES30.GL_RGBA8, w, h)
      if (GLES30.glGetError() == GLES30.GL_NO_ERROR) return true
      GLES30.glDeleteTextures(1, intArrayOf(texture), 0)
      texture = 0
      return false
    }

    private fun ask(r: Ready, i: Int) {
      asked = true
      val mine = turn
      val by = shrink
      val bytes = tiles[i]
      val last = i + 1 >= tiles.size
      val whole = wide / by
      val wantW = min(TILE, wide - i % across * TILE) / by
      val wantH = high / by
      // The buffer can be the last tile's: the worker does one thing at a time, and we only read it between two questions
      val old = spare
      work {
        val got = runCatching {
          decode(bytes, by, old).also { if (round && !r.source.final) cover(it.pixels, it.w, it.h, i * TILE / by, whole, r.seen, r.seenW, r.seenH) }
        }
        onGl {
          if (mine != turn) return@onGl
          asked = false
          val t = got.getOrNull()
          if (t != null && t.w == wantW && t.h == wantH) {
            tile = t
            row = 0
            spare = if (last) null else t.pixels
          } else fail("tile $i: ${got.exceptionOrNull()?.javaClass?.simpleName ?: "wrong size"}")
        }
      }
    }
  }

  private val band = Sheet("band", true)
  private val disc = Sheet("lower part", false)
  /** the buffer of the last tile, for the next one */
  private var spare: ByteBuffer? = null

  private class Tile(val w: Int, val h: Int, val pixels: ByteBuffer)

  /** There is a picture, and this phone can draw it. */
  val open get() = ready != null && program != null
  /** There is one, but [created] hasn't been called in this context. */
  val waits get() = ready != null && program == null
  /** The room from above, made of the photos of the view from inside, when it is that what is drawn. */
  val space get() = if (spherical && !spaceOff) spaceView else null
  /** One has come, and is ready to be drawn: [take]. */
  val spaceCame get() = coming.let { it != null && spherical && drawer.ready(it) }
  /** The real shape of the room, when it is that what is drawn. */
  val shape get() = if (program == null || boxOnly || space != null) null else ready?.shape
  /** The real floor is laid out in it. */
  val floored get() = floor != 0 && shape != null
  /** From inside it is the photos alone, by their direction. False = the switch is off, or this phone can't: the view on the shape. */
  val spherical get() = sphere != null && ready?.sphere != null
  /** What lies below the band is on the screen, or fades in. */
  val lowUp get() = spherical && lowSmall != 0
  /** For [PanoView.sphereTilts]: the last rows that were photographed, and the plain patch below the feet. */
  val bandTop get() = ready?.sphere?.top ?: 0.0
  val bandBottom get() = ready?.sphere?.bottom ?: 0.0
  val lowTop get() = low?.source?.top?.toDouble()?.takeIf { it.isFinite() } ?: bandTop
  val plainDeg get() = low?.source?.plain?.toDouble()?.takeIf { it.isFinite() }?.coerceIn(0.0, 60.0) ?: 0.0
  /** There is something to see. */
  val up get() = open && smallUp && space.let { if (it != null) drawer.ready(it) else shape == null || surface.ready }
  /** For onRoomState, once something is on the screen. */
  val state get() = when {
    !up -> "none"
    band.failed || disc.failed -> "failed"
    band.whole -> "full"
    else -> "preview"
  }

  val topDeg get() = ready?.source?.topDeg?.toDouble() ?: 0.0
  val heightDeg get() = ready?.source?.heightDeg?.toDouble() ?: 1.0
  val ppd get() = ready?.source?.ppd?.toDouble() ?: 1.0

  fun show(next: Ready?) {
    forgetSharp()
    if (program != null) GLES30.glDeleteTextures(8, intArrayOf(small, mask, truth, beside, floor, ends, lowSmall, lowMask), 0) // 0 is left alone
    noTextures()
    lowLaid = 1.0
    laid = 1.0
    ground = next?.floor
    spare = null
    surface.drop()
    drawer.drop()
    spaceView = next?.space
    spaceOff = false
    coming = null
    boxOnly = false
    ready = next
    next?.source?.let { band.of(it.width, it.height, it.tiles, it.tiles.size) }
    lower(next?.low)
  }

  private fun noTextures() {
    smallUp = false
    small = 0; mask = 0; truth = 0; beside = 0; floor = 0; ends = 0; lowSmall = 0; lowMask = 0
    floorOff = false
    lowOff = false
  }

  private fun lower(l: Low?) {
    low = l
    disc.forget()
    if (l != null) disc.of(l.source.px, l.source.px, l.source.tiles, l.source.px / TILE) else disc.of(0, 0, emptyList(), 1)
  }

  /** The room that is shown has its real floor now, or another one than it had. Nothing else in it changes. */
  fun lay(f: Floor) {
    if (ready == null) return
    if (floor != 0 && program != null) GLES30.glDeleteTextures(1, intArrayOf(floor), 0)
    if (floor == 0) { laid = 0.0; laidFrom = 0L }
    floor = 0
    floorOff = false
    ground = f
  }

  /** The very same pictures for the inside are shown already. */
  fun shows(s: RoomSphere?) = ready?.source?.sphere.let { it === s || it != null && s != null && it.preview.contentEquals(s.preview) && it.seen.contentEquals(s.seen) }
  /** The most that may be seen from top to bottom, degrees; 0 = as much as one likes. */
  val mostHigh get() = ready?.takeIf { it.source.final }?.source?.sphere?.mostHigh?.toDouble() ?: 0.0
  /** Elevation of the middle of the first look; NaN = level. */
  val startMiddle get() = ready?.takeIf { it.source.final }?.source?.sphere?.startMiddle?.toDouble() ?: Double.NaN
  /** Where a thing of the old band is in the pictures that are shown. */
  fun moved(rel: Double, elevation: Double): DoubleArray = ready?.takeIf { it.source.final }?.source?.sphere?.moved(rel, elevation) ?: doubleArrayOf(rel, elevation)

  /** The room that is shown has photos of what lies below the band now: they fade in, and nothing else changes. */
  fun lay(l: Low) {
    if (ready == null || low?.same(l.source) == true && !lowOff) return
    if (program != null) GLES30.glDeleteTextures(2, intArrayOf(lowSmall, lowMask), 0)
    if (lowSmall == 0) { lowLaid = 0.0; lowFrom = 0L }
    lowSmall = 0
    lowMask = 0
    lowOff = false
    lower(l)
  }

  /** The room that is shown has its room from above now, made of the photos that are shown. */
  fun lay(v: SpaceView) {
    if (ready == null || space != null) return
    spaceView = null
    spaceOff = false
    coming = v
  }

  /** From here on [spaceCame] is what is drawn. The caller hides the change under a fade, when it is seen. */
  fun take() {
    spaceView = coming ?: return
    coming = null
    surface.drop() // never both on the graphics chip for longer than that
  }

  /** What is left out from here, by number: [SpaceView.hides]. [eye]: from the standing point. */
  fun gone(eye: DoubleArray) = space?.let { drawer.left(it, eye) }

  /** Something in the picture itself fades. */
  val fading get() = space != null && drawer.moving

  /** "Try again" for the sharp part. False = there is nothing to try. */
  fun retry(): Boolean {
    if (!open || !band.failed && !disc.failed) return false
    if (band.failed) band.forget()
    if (disc.failed) disc.forget()
    return true
  }

  /** A new context. Throws when this phone can't draw it. */
  fun created() {
    program = null
    sphere = null
    drawer.lost()
    noTextures()
    forgetSharp()
    val p = GlProgram(PANO_VERT, PANO_FRAG)
    val a = IntArray(1)
    GLES30.glGenVertexArrays(1, a, 0); vao = a[0]
    GLES30.glGenBuffers(1, a, 0); box = a[0]
    GLES30.glBindVertexArray(vao)
    GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, box)
    val corners = corners()
    GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, corners.capacity(), corners, GLES30.GL_STATIC_DRAW)
    GLES30.glEnableVertexAttribArray(0)
    GLES30.glVertexAttribPointer(0, 3, GLES30.GL_FLOAT, false, 24, 0)
    GLES30.glEnableVertexAttribArray(1)
    GLES30.glVertexAttribPointer(1, 3, GLES30.GL_FLOAT, false, 24, 12)
    GLES30.glBindVertexArray(0)
    program = p
    try {
      GLES30.glGenVertexArrays(1, a, 0); empty = a[0]
      sphere = GlProgram(SPHERE_VERT, SPHERE_FRAG)
    } catch (e: Throwable) { // the view on the shape still works
      Log.w(TAG, "no photos alone: ${e.message ?: e.javaClass.simpleName}")
      clearErrors()
    }
    try {
      surface.created()
      boxOnly = false
    } catch (e: Throwable) {
      flatten(e)
    }
  }

  /** The shape can't be drawn here: the box can. */
  private fun flatten(e: Throwable) {
    Log.w(TAG, "no shape: ${e.message ?: e.javaClass.simpleName}")
    boxOnly = true
    surface.drop()
  }

  /** The context has gone, and everything in it. */
  fun gone() {
    program = null
    sphere = null
    surface.gone()
    drawer.lost()
    noTextures()
    forgetSharp()
  }

  private fun forgetSharp() {
    band.forget()
    disc.forget()
  }

  /**
   * Brings the picture a little closer to done. True = call again for the next frame. [fadeMs]: the sharp one over the small one.
   * [down]: the person looks at the floor, so what lies below the band gets sharp first. [still]: nothing may fade by itself.
   */
  fun step(nowNs: Long, fadeMs: Double, down: Boolean = false, still: Boolean = false): Boolean {
    this.nowNs = nowNs
    this.still = still
    val r = ready ?: return false
    if (program == null) return false
    if (!smallUp) {
      uploadSmall(r)
      smallUp = true
    }
    if (spherical && lowSmall == 0 && !lowOff) low?.let { uploadLow(it) } // in the same step, so that the feet are never dark first
    (space ?: coming?.takeIf { spherical })?.takeIf { !drawer.ready(it) }?.let { v ->
      try {
        drawer.send(v)
      } catch (e: Throwable) { // incl. OutOfMemoryError
        noSpace(e)
      }
      return true
    }
    val s = shape
    if (s != null && !surface.ready) {
      try {
        if (truth == 0) uploadShape(s) else if (!floorTried()) uploadFloor(ground!!) else surface.send(s)
        return true
      } catch (e: Throwable) { // incl. OutOfMemoryError
        flatten(e)
      }
    }
    if (shape != null && !floorTried()) { // it came late
      uploadFloor(ground!!)
      return true
    }
    if (floor != 0 && laid < 1.0) {
      if (laidFrom == 0L) laidFrom = nowNs
      laid = ((nowNs - laidFrom) / 1e6 / fadeMs).coerceIn(0.0, 1.0)
    }
    if (lowSmall != 0 && lowLaid < 1.0) {
      if (lowFrom == 0L) lowFrom = nowNs
      lowLaid = ((nowNs - lowFrom) / 1e6 / fadeMs).coerceIn(0.0, 1.0)
    }
    return sharpen(r, nowNs, fadeMs, down) || floor != 0 && laid < 1.0 || lowSmall != 0 && lowLaid < 1.0
  }

  /** The room from above can't be drawn here: the shape can. */
  private fun noSpace(e: Throwable) {
    Log.w(TAG, "no room from above: ${e.message ?: e.javaClass.simpleName}")
    spaceOff = true
    coming = null
    drawer.drop()
    clearErrors()
  }

  private fun floorTried() = ground == null || floor != 0 || floorOff

  private fun sharpen(r: Ready, nowNs: Long, fadeMs: Double, down: Boolean): Boolean {
    val fades = band.fadeIn(nowNs, fadeMs) or disc.fadeIn(nowNs, fadeMs)
    // One after the other: they share the buffer, and one that has begun is finished first
    val wanted = listOf(band, disc).filter { !it.whole && !it.failed && (it !== disc || lowSmall != 0) }
    val s = wanted.firstOrNull { it.begun } ?: (if (down) wanted.lastOrNull() else wanted.firstOrNull()) ?: return fades
    return try {
      s.load(r) || fades
    } catch (e: Throwable) { // incl. OutOfMemoryError: the small picture stays
      s.fail(e.message ?: e.javaClass.simpleName)
      fades
    }
  }

  private fun uploadSmall(r: Ready) {
    clearErrors()
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
    small = texture(GLES30.GL_LINEAR_MIPMAP_LINEAR)
    r.preview.position(0)
    GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, r.previewW, r.previewH, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, r.preview)
    GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D)
    mask = texture(GLES30.GL_LINEAR)
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1)
    r.soft.position(0)
    GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_R8, r.seenW, r.seenH, 0, GLES30.GL_RED, GLES30.GL_UNSIGNED_BYTE, r.soft)
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
    r.sphere?.takeIf { sphere != null }?.let {
      ends = texture(GLES30.GL_LINEAR)
      it.mask.position(0)
      GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, r.seenW, r.seenH, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, it.mask)
    }
    val bad = GLES30.glGetError()
    if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
  }

  /** The small round picture and its mask. Without them the band is alone. */
  private fun uploadLow(l: Low) {
    try {
      clearErrors()
      lowSmall = texture(GLES30.GL_LINEAR_MIPMAP_LINEAR, false)
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
      l.small.position(0)
      GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, l.px, l.px, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, l.small)
      GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D)
      lowMask = texture(GLES30.GL_LINEAR, false)
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1)
      GLES30.glTexImage2D(
        GLES30.GL_TEXTURE_2D, 0, GLES30.GL_R8, l.onW, l.onW, 0, GLES30.GL_RED, GLES30.GL_UNSIGNED_BYTE, ByteBuffer.allocateDirect(l.on.size).put(l.on).apply { position(0) },
      )
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
      val bad = GLES30.glGetError()
      if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
      Log.i(TAG, "lower part ${l.source.px} px")
    } catch (e: Throwable) { // incl. OutOfMemoryError
      Log.w(TAG, "no lower part: ${e.message ?: e.javaClass.simpleName}")
      GLES30.glDeleteTextures(2, intArrayOf(lowSmall, lowMask), 0)
      lowSmall = 0
      lowMask = 0
      lowOff = true
    }
  }

  /** What [MESH_FRAG] asks for each pixel. The first is compared, not read: that way it is smooth and exact on every chip. */
  private fun uploadShape(s: RoomShape) {
    clearErrors()
    truth = texture(GLES30.GL_LINEAR)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_COMPARE_MODE, GLES30.GL_COMPARE_REF_TO_TEXTURE)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_COMPARE_FUNC, GLES30.GL_LEQUAL)
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 2)
    s.truthMap.position(0)
    GLES30.glTexImage2D(
      GLES30.GL_TEXTURE_2D, 0, GLES30.GL_DEPTH_COMPONENT16, s.truthW, s.truthH, 0, GLES30.GL_DEPTH_COMPONENT, GLES30.GL_UNSIGNED_SHORT, s.truthMap,
    )
    GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
    beside = texture(GLES30.GL_LINEAR)
    s.beside.position(0)
    GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, s.besideW, s.besideH, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, s.beside)
    val bad = GLES30.glGetError()
    if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
  }

  /** The real floor and the shader that lays it out. Without either the room has its plain one. */
  private fun uploadFloor(f: Floor) {
    try {
      clearErrors()
      if (!surface.canFloor()) error("no program")
      floor = texture(GLES30.GL_LINEAR_MIPMAP_LINEAR)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
      f.pixels.position(0)
      GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA8, f.px, f.px, 0, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, f.pixels)
      GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D)
      val bad = GLES30.glGetError()
      if (bad != GLES30.GL_NO_ERROR) error("graphics error $bad")
      Log.i(TAG, "floor ${f.px} px")
    } catch (e: Throwable) { // incl. OutOfMemoryError
      Log.w(TAG, "plain floor: ${e.message ?: e.javaClass.simpleName}")
      if (floor != 0) GLES30.glDeleteTextures(1, intArrayOf(floor), 0)
      floor = 0
      floorOff = true
    }
  }

  /** [round]: without a seam from left to right. The first and last row go on above and below. */
  private fun texture(shrinking: Int, round: Boolean = true): Int {
    val a = IntArray(1)
    GLES30.glGenTextures(1, a, 0)
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, a[0])
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, shrinking)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, if (round) GLES30.GL_REPEAT else GLES30.GL_CLAMP_TO_EDGE)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
    if (shrinking != GLES30.GL_LINEAR && GLES30.glGetString(GLES30.GL_EXTENSIONS).orEmpty().contains("GL_EXT_texture_filter_anisotropic")) {
      GLES30.glTexParameterf(GLES30.GL_TEXTURE_2D, GLES11Ext.GL_TEXTURE_MAX_ANISOTROPY_EXT, 4f)
    }
    return a[0]
  }

  private fun clearErrors() {
    var n = 0
    while (GLES30.glGetError() != GLES30.GL_NO_ERROR && n < 16) n++
  }

  /** The camera of one frame: place, angles in radians, lengths in dp. [above]: 0 = inside, 1 = from above. */
  class Camera(
    val p: DoubleArray, val yaw: Double, val pitch: Double, val roll: Double, val focal: Double, val cy: Double, val vw: Double, val vh: Double,
    val above: Double,
  )

  /**
   * Into a view of [w] x [h] px. [cover]: how much parts that weren't turned past are hidden, from above only. [there]: how much of the
   * room has appeared, 0..1. From inside that is all there is to it: on the photos alone nothing has a distance.
   */
  fun draw(w: Int, h: Int, m: RoomModel, c: Camera, reveal: Double, layer: Double, cover: Double, opacity: Double, coverage: FloatArray, there: Double = 1.0) {
    val r = ready ?: return
    if (program == null || !up) return
    // On the way out the photos fade over the shape: the eye has not moved yet, so both show each thing in the same place
    val photos = if (spherical) (1 - c.above / STAYS).coerceIn(0.0, 1.0) else 0.0
    if (photos < 1.0 && !drawSpace(w, h, r, m, c, reveal, layer, cover, opacity, coverage)) drawShape(w, h, r, m, c, reveal, layer, cover, opacity, coverage)
    if (photos > 0.0) drawSphere(r, m, c, there, layer, opacity, photos, coverage)
  }

  private fun drawSphere(r: Ready, m: RoomModel, c: Camera, there: Double, layer: Double, opacity: Double, share: Double, coverage: FloatArray) {
    val p = sphere ?: return
    p.use()
    look(p, r, m, c, 0.0, layer, 0.0, opacity, coverage)
    bind(2, ends, p, "Se")
    lookLow(p)
    p.set("Rv", there)
    p.set("Al", share)
    GLES30.glBindVertexArray(empty)
    GLES30.glDisable(GLES30.GL_DEPTH_TEST)
    if (share < 1.0) {
      GLES30.glEnable(GLES30.GL_BLEND)
      GLES30.glBlendFunc(GLES30.GL_ONE, GLES30.GL_ONE_MINUS_SRC_ALPHA)
    } else GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glBindVertexArray(0)
  }

  /** What lies below the band, for both shaders that look by direction alone. */
  private fun lookLow(p: GlProgram) {
    // Without a lower part its three take the band's: they are not read then, but each needs a texture
    val on = lowSmall != 0
    bind(3, if (on) lowSmall else small, p, "Lp")
    bind(4, if (on && disc.texture != 0) disc.texture else if (on) lowSmall else small, p, "Lw")
    bind(5, if (on) lowMask else ends, p, "La")
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    p.set("Ld", 1 / (2 * Math.toRadians(low?.source?.edgeDeg?.toDouble() ?: 90.0)), if (on) lowLaid else 0.0)
    p.set("Fl", disc.shown)
  }

  /** False = there is none, or this phone can't: the shape. */
  private fun drawSpace(
    w: Int, h: Int, r: Ready, m: RoomModel, c: Camera, reveal: Double, layer: Double, cover: Double, opacity: Double, coverage: FloatArray,
  ): Boolean {
    if (space == null) return false
    try {
      drawer.draw(w, h, DoubleArray(3) { c.p[it] - m.eye[it] }, c.above, nowNs, still) { q ->
        look(q, r, m, c, reveal, layer, cover, opacity, coverage)
        lookLow(q)
      }
      return true
    } catch (e: Throwable) { // no frame of its own to be had
      noSpace(e)
      GLES30.glColorMask(true, true, true, true)
      GLES30.glDisable(GLES30.GL_DEPTH_TEST)
      GLES30.glDisable(GLES30.GL_BLEND)
      GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
      GLES30.glViewport(0, 0, w, h)
      return false
    }
  }

  private fun drawShape(
    w: Int, h: Int, r: Ready, m: RoomModel, c: Camera, reveal: Double, layer: Double, cover: Double, opacity: Double, coverage: FloatArray,
  ) {
    val p = program ?: return
    val s = shape
    if (s != null) {
      try {
        val f = if (floor != 0) ground else null
        val round = r.source.final && lowSmall != 0 && surface.canRound()
        surface.draw(w, h, f != null, round) { q ->
          look(q, r, m, c, reveal, layer, cover, opacity, coverage)
          if (round) {
            bind(2, ends, q, "Se") // the new band is whole, as inside: no plain rim where the two meet
            bind(3, lowSmall, q, "Lp")
            bind(7, if (disc.texture != 0) disc.texture else lowSmall, q, "Lw")
            bind(8, lowMask, q, "La")
            q.set("Ld", 1 / (2 * Math.toRadians(low?.source?.edgeDeg?.toDouble() ?: 90.0)), lowLaid, m.lift, disc.shown)
          } else if (f != null) {
            bind(6, floor, q, "Gr")
            q.set("Gs", 1 / f.side, laid, if (r.source.final) m.lift else 1.0, f.ground) // the floor is stored in the old picture's colours
          }
          bind(4, truth, q, "Tr")
          bind(5, beside, q, "Fl")
          GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
          q.set("Tx", s.truthW.toDouble(), s.truthH.toDouble())
          // Close to where the person stood everything is drawn; on the way out, what faces away from us goes
          val out = sqrt((0..2).sumOf { (c.p[it] - m.eye[it]) * (c.p[it] - m.eye[it]) })
          val x = ((out - LEAVE_FROM) / (LEAVE_TO - LEAVE_FROM)).coerceIn(0.0, 1.0)
          q.set("Cl", x * x * (3 - 2 * x))
          // The cut comes down on the way out
          q.set("Ce", s.cut + (1 - c.above) * (s.ceiling + 0.6 - s.cut))
        }
        return
      } catch (e: Throwable) { // no frame of its own to be had
        flatten(e)
        GLES30.glDisable(GLES30.GL_DEPTH_TEST)
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
        GLES30.glViewport(0, 0, w, h)
      }
    }
    p.use()
    look(p, r, m, c, reveal, layer, cover, opacity, coverage)
    GLES30.glUniform3fv(p.at("Lo3"), 1, m.lo, 0)
    GLES30.glUniform3fv(p.at("Hi3"), 1, m.hi, 0)
    GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glBindVertexArray(vao)
    // Walls between us and the room are left out. From inside that is none, so nothing is ever drawn twice.
    for (axis in 0..2) {
      if (c.p[axis] > m.lo[axis]) GLES30.glDrawArrays(GLES30.GL_TRIANGLES, axis * 12, 6)
      if (c.p[axis] < m.hi[axis]) GLES30.glDrawArrays(GLES30.GL_TRIANGLES, axis * 12 + 6, 6)
    }
    GLES30.glBindVertexArray(0)
  }

  /** What both shaders want to know. */
  private fun look(
    p: GlProgram, r: Ready, m: RoomModel, c: Camera, reveal: Double, layer: Double, cover: Double, opacity: Double, coverage: FloatArray,
  ) {
    bind(0, small, p, "Pv")
    bind(1, if (band.texture != 0) band.texture else small, p, "Sh")
    bind(2, mask, p, "Se")
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glUniform3fv(p.at("Rc"), 1, m.eye, 0)
    p.set("P0", c.p[0], c.p[1], c.p[2])
    p.set("Yp", c.yaw, c.pitch)
    p.set("Ro", cos(c.roll), sin(c.roll))
    p.set("Vw", c.vw, c.vh)
    p.set("Fo", c.focal)
    p.set("Cy", c.cy)
    p.set("Bd", Math.toRadians(r.source.topDeg.toDouble()), Math.toRadians(r.source.heightDeg.toDouble()))
    p.set("Eg", (SOFT_EDGE / r.source.heightDeg).coerceIn(0.001, 0.5))
    p.set("Fd", band.shown)
    p.set("Rv", reveal)
    p.set("Ex", if (r.source.final) 1.0 else m.lift) // the new pictures are as they are to be shown
    p.set("Ly", layer)
    p.set("Cu", cover * c.above)
    p.set("Ab", c.above)
    p.set("Op", opacity)
    p.set("Cv", coverage)
  }

  private fun bind(unit: Int, texture: Int, p: GlProgram, name: String) {
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + unit)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
    GLES30.glUniform1i(p.at(name), unit)
  }

  /** Did any view see this direction? */
  fun saw(rel: Double, elevation: Double): Boolean {
    val r = ready ?: return false
    if (lowUp && sawLow(rel, elevation)) return true
    val v = (topDeg - elevation) / heightDeg
    if (v < 0 || v >= 1) return false
    val u = rel / 360 - floor(rel / 360)
    val x = (u * r.seenW).toInt().coerceIn(0, r.seenW - 1)
    val y = (v * r.seenH).toInt().coerceIn(0, r.seenH - 1)
    return r.seen[y * r.seenW + x]
  }

  /** What lies below the band covers it there. The plain patch below the feet is no photo. */
  private fun sawLow(rel: Double, elevation: Double): Boolean {
    val l = low ?: return false
    val out = 90 + elevation
    if (out < plainDeg || out >= l.source.edgeDeg) return false
    val at = out / (2 * l.source.edgeDeg)
    val x = ((0.5 + at * sin(Math.toRadians(rel))) * l.onW).toInt().coerceIn(0, l.onW - 1)
    val y = ((0.5 - at * cos(Math.toRadians(rel))) * l.onW).toInt().coerceIn(0, l.onW - 1)
    return l.on[y * l.onW + x].toInt() and 255 > 127
  }

  companion object {
    private const val TAG = "GLINT_PANO"
    private const val TILE = 1024
    private const val SLICE = 256
    /** Grey, for a column where nobody saw anything at all. */
    private const val NOBODY = 0xFF666666.toInt()
    /** Degrees over which the picture fades into what nobody saw. */
    private const val SOFT_EDGE = 6.0
    /** The same from inside on the photos alone: there each row counts. */
    private const val SHORT_EDGE = 2.5
    /** Degrees to each side over which the wall's own tone begins beside a part that nobody saw. */
    private const val TONE_EDGE = 6.0
    /** Of all directions in which something was seen, this part may end earlier than what counts as the last row. */
    private const val ROW_LEAST = 0.1
    /** [Camera.above]: up to here the eye stands still (RoomGlView), and the photos fade into the shape. */
    const val STAYS = 0.12
    /** Degrees to each side in which the edge of the pictures goes up and down: it is made level there before it fades. */
    private const val LEVEL_EDGE = 20.0
    /** Metres from where the person stood: from here on, and from there on fully, what faces away from us is left out. The eye leans less than this. */
    private const val LEAVE_FROM = 0.45
    private const val LEAVE_TO = 1.0

    /** On the worker. Throws when it can't be shown: the caller goes on with the discs. [inside]: also for the view on the photos alone. */
    fun prepare(old: PanoSource, inside: Boolean = false): Ready = try {
      ready(old, inside)
    } catch (e: Throwable) { // incl. OutOfMemoryError: the picture of the turn is still there
      if (!inside || old.sphere == null) throw e
      Log.w(TAG, "new pictures left out: ${e.message ?: e.javaClass.simpleName}")
      ready(old.with(sphere = null), true)
    }

    private fun ready(old: PanoSource, inside: Boolean): Ready {
      // the new picture INSTEAD of the old one, also from above: only one large one is ever sent to the graphics chip
      val s = if (inside) old.inside() else old
      if (s.width < 16 || s.height < 16 || !(s.heightDeg > 0f && s.heightDeg <= 180f) || !(s.topDeg in -90f..90f)) error("damaged")
      val p = plain(s, was = old.seen)
      if (!s.final) cover(p.pixels, p.w, p.h, 0, p.w, p.seen, p.seenW, p.seenH) // the new one goes on by itself where no photo is
      val floor = try {
        if (p.shape == null) null else s.floor?.let { floor(it) }
      } catch (e: Throwable) { // incl. OutOfMemoryError
        Log.w(TAG, "plain floor: ${e.message ?: e.javaClass.simpleName}")
        null
      }
      return Ready(s, p.w, p.h, p.pixels, soften(p.seen, p.seenW, p.seenH, s.heightDeg.toDouble()), p.seen, p.seenW, p.seenH, p.shape, floor,
        if (!inside) null else if (s.final) painted(s.sphere!!, p.seenW, p.seenH) else sphere(p.seen, p.seenW, p.seenH, s.topDeg.toDouble(), s.heightDeg.toDouble()),
        if (s.final) s.sphere!!.low?.let { lower(it) ?: error("no lower part") } else null,
        if (s.final) s.sphere!!.space?.let { SpaceView.of(it) } else null)
    }

    /** On the worker: the small parts of what lies below the band. Null = damaged, or no memory: the band is alone. */
    fun lower(l: RoomLow): Low? = try {
      if (l.px !in 256..8192 || l.px % TILE != 0 || l.tiles.size != (l.px / TILE) * (l.px / TILE) || !(l.edgeDeg in 20f..90f)) error("damaged")
      val p = decode(l.small, 1, null)
      val a = decode(l.on, 1, null)
      if (p.w != p.h || a.w != a.h) error("damaged")
      Low(l, p.w, p.pixels, a.w, ByteArray(a.w * a.h) { a.pixels.get(it * 4) })
    } catch (e: Throwable) { // incl. OutOfMemoryError
      Log.w(TAG, "no lower part: ${e.message ?: e.javaClass.simpleName}")
      null
    }

    /** Every row of the new picture may be shown: its edges are painted, and the look stops before them. */
    private fun painted(s: RoomSphere, w: Int, h: Int): Sphere {
      val all = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder())
      for (k in 0 until w * h * 4) all.put(k, 255.toByte())
      return Sphere(all, s.edgeUp.toDouble(), s.edgeDown.toDouble())
    }

    /** [was]: what the turn saw when the distances were measured: the shape is made of that, also under the new picture. */
    fun plain(s: PanoSource, shaped: Boolean = true, was: ByteArray = s.seen): Plain {
      fun mask(b: Tile) = BooleanArray(b.w * b.h) { b.pixels.get(it * 4).toInt() != 0 }
      val p = decode(s.preview, 1, null)
      val b = decode(s.seen, 1, null)
      val seen = mask(b)
      val shape = try {
        s.depth?.takeIf { shaped }?.let {
          val first = if (was === s.seen) b else decode(was, 1, null)
          RoomShape.of(s, it, RoomShape.Picture(p.pixels, p.w, p.h, if (first === b) seen else mask(first), first.w, first.h))
        }
      } catch (e: Throwable) { // incl. OutOfMemoryError: the picture on the assumed box
        Log.w(TAG, "no shape: ${e.message ?: e.javaClass.simpleName}")
        null
      }
      return Plain(p.w, p.h, p.pixels, seen, b.w, b.h, shape)
    }

    /** On the worker. Throws when it can't be shown. */
    fun floor(g: RoomGround): Floor {
      val p = decode(g.picture, 1, null)
      val a = decode(g.on, 1, null)
      if (p.w != p.h || a.w != a.h || p.w !in 64..4096) error("damaged")
      lay(p.pixels, p.w, ByteArray(a.w * a.h) { a.pixels.get(it * 4) }, a.w)
      return Floor(p.w, p.pixels, g.side, g.ground)
    }

    /** Puts how much is to be shown ([on], [m] wide, smooth in between) into the fourth byte of [pixels], [n] wide. */
    fun lay(pixels: ByteBuffer, n: Int, on: ByteArray, m: Int) {
      for (y in 0 until n) {
        val v = ((y + 0.5f) * m / n - 0.5f).coerceIn(0f, m - 1f)
        val j = min(v.toInt(), m - 2)
        val g = v - j
        for (x in 0 until n) {
          val u = ((x + 0.5f) * m / n - 0.5f).coerceIn(0f, m - 1f)
          val i = min(u.toInt(), m - 2)
          val f = u - i
          fun at(k: Int) = (on[k].toInt() and 255).toFloat()
          val k = j * m + i
          val a = (at(k) * (1 - f) + at(k + 1) * f) * (1 - g) + (at(k + m) * (1 - f) + at(k + m + 1) * f) * g
          pixels.put((y * n + x) * 4 + 3, (a + 0.5f).toInt().toByte())
        }
      }
    }

    /** RGBA, top row first. The bitmap is given back at once: only the direct buffer stays, [old] if it is large enough. */
    private fun decode(bytes: ByteArray, by: Int, old: ByteBuffer?): Tile {
      val opts = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
        inScaled = false
        inSampleSize = by
      }
      val b = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: error("damaged")
      try {
        if (b.config != Bitmap.Config.ARGB_8888 || b.rowBytes != b.width * 4) error("damaged")
        val need = b.rowBytes * b.height
        val out = old?.takeIf { it.capacity() >= need } ?: ByteBuffer.allocateDirect(need).order(ByteOrder.nativeOrder())
        out.clear()
        b.copyPixelsToBuffer(out)
        out.position(0)
        return Tile(b.width, b.height, out)
      } finally {
        b.recycle()
      }
    }

    /** Where a place and all those round it were seen: at its very edge the picture is mixed with the empty part. */
    private fun well(seen: BooleanArray, w: Int, h: Int) = BooleanArray(w * h) { k ->
      val y = k / w
      y > 0 && y < h - 1 && (-1..1).all { v -> (-1..1).all { u -> seen[(y + v) * w + Math.floorMod(k % w + u, w)] } }
    }

    /**
     * No black: where nobody saw anything, the colour nearest above or below goes on, so that no smaller step of the picture is mixed
     * with the empty part. That never shows by itself: [soften] is 0 there. [pixels] are [w] x [h], from column [left] of [whole] on.
     */
    fun cover(pixels: ByteBuffer, w: Int, h: Int, left: Int, whole: Int, seen: BooleanArray, seenW: Int, seenH: Int) {
      val ok = well(seen, seenW, seenH)
      val all = pixels.duplicate().order(ByteOrder.nativeOrder())
      all.position(0)
      val p = all.asIntBuffer()
      // for each column of what was seen: the row to copy for each of its rows, or -1
      val from = IntArray(seenW * h) { -1 }
      for (i in 0 until seenW) {
        var last = -1
        for (y in 0 until h) { if (ok[y * seenH / h * seenW + i]) last = y; from[y * seenW + i] = last }
        last = -1
        for (y in h - 1 downTo 0) {
          if (ok[y * seenH / h * seenW + i]) last = y
          val above = from[y * seenW + i]
          if (last >= 0 && (above < 0 || last - y < y - above)) from[y * seenW + i] = last
        }
      }
      for (y in 0 until h) for (x in 0 until w) {
        val f = from[y * seenW + min((left + x).toLong() * seenW / whole, seenW - 1L).toInt()]
        if (f < 0) p.put(y * w + x, NOBODY) else if (f != y) p.put(y * w + x, p.get(f * w + x))
      }
    }

    /**
     * Fades the picture out towards the edge of what was seen. The phone was tilted a little differently in each picture, so their
     * upper and lower edge goes up and down: first it is made level, over [LEVEL_EDGE] degrees to each side. The fade is 0 on the edge
     * itself, so nothing of the empty part shows. Above and below the band counts as not seen; left and right go round.
     */
    fun soften(seen: BooleanArray, w: Int, h: Int, heightDeg: Double): ByteBuffer = soften(seen, w, h, heightDeg, SOFT_EDGE, true, true)

    /** [upper], [lower]: which of the two edges is made level. */
    private fun soften(seen: BooleanArray, w: Int, h: Int, heightDeg: Double, edge: Double, upper: Boolean, lower: Boolean): ByteBuffer {
      val rx = (edge / (360.0 / w)).roundToInt().coerceIn(1, w / 4)
      val ry = (edge / (heightDeg / h)).roundToInt().coerceIn(1, max(1, h / 4))
      val ok = well(seen, w, h)
      val first = level(IntArray(w) { x -> (0 until h).firstOrNull { ok[it * w + x] } ?: 0 })
      val last = level(IntArray(w) { x -> -((h - 1 downTo 0).firstOrNull { ok[it * w + x] } ?: (h - 1)) })
      for (y in 0 until h) for (x in 0 until w) if (upper && y < first[x] || lower && y > -last[x]) ok[y * w + x] = false
      val across = FloatArray(w * h)
      for (y in 0 until h) {
        var sum = 0
        for (i in -rx..rx) if (ok[y * w + Math.floorMod(i, w)]) sum++
        for (x in 0 until w) {
          across[y * w + x] = sum.toFloat() / (2 * rx + 1)
          if (ok[y * w + Math.floorMod(x - rx, w)]) sum--
          if (ok[y * w + Math.floorMod(x + rx + 1, w)]) sum++
        }
      }
      val out = ByteBuffer.allocateDirect(w * h).order(ByteOrder.nativeOrder())
      for (y in 0 until h) for (x in 0 until w) {
        var sum = 0f
        for (j in max(0, y - ry)..min(h - 1, y + ry)) sum += across[j * w + x]
        val part = (2 * sum / (2 * ry + 1) - 1).coerceIn(0f, 1f)
        out.put(y * w + x, (if (ok[y * w + x]) part * 255 else 0f).roundToInt().toByte())
      }
      return out
    }

    /** What [Sphere] says about the photos of the turn. */
    fun sphere(seen: BooleanArray, w: Int, h: Int, topDeg: Double, heightDeg: Double): Sphere {
      val even = soften(seen, w, h, heightDeg, SHORT_EDGE, false, true)
      val ok = well(seen, w, h)
      val first = IntArray(w) { x -> (0 until h).firstOrNull { ok[it * w + x] } ?: -1 }
      val last = IntArray(w) { x -> (h - 1 downTo 0).firstOrNull { ok[it * w + x] } ?: -1 }
      // What lies below takes over close to the very last row. Up to there the band must not fade: its last colour goes on a little under the joint
      val more = 2 * (SHORT_EDGE / (heightDeg / h)).roundToInt().coerceAtLeast(1)
      val tall = seen.copyOf(w * (h + more))
      for (x in 0 until w) if (last[x] >= 0) for (y in last[x]..last[x] + more) tall[y * w + x] = true
      val near = soften(tall, w, h + more, heightDeg * (h + more) / h, SHORT_EDGE, false, false)
      val out = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder())
      val k = (TONE_EDGE / 360 * w).roundToInt().coerceAtLeast(1)
      for (y in 0 until h) for (x in 0 until w) {
        val n = (-k..k).count { i -> Math.floorMod(x + i, w).let { first[it] >= 0 && 2 * y < first[it] + last[it] } }
        val at = (y * w + x) * 4
        out.put(at, near.get(y * w + x))
        out.put(at + 1, even.get(y * w + x))
        out.put(at + 2, (255 * n / (2 * k + 1)).toByte())
        out.put(at + 3, 255.toByte())
      }
      val tops = first.filter { it >= 0 }.sorted()
      val ends = last.filter { it >= 0 }.sorted()
      if (tops.isEmpty()) return Sphere(out, topDeg, topDeg - heightDeg)
      val top = topDeg - tops[((1 - ROW_LEAST) * (tops.size - 1)).toInt()] * heightDeg / h
      return Sphere(out, top, topDeg - (ends[(ROW_LEAST * (ends.size - 1)).toInt()] + 1) * heightDeg / h)
    }

    /** The largest within [LEVEL_EDGE] degrees to each side, and of that the mean over as many. All the way round. */
    private fun level(v: IntArray): DoubleArray {
      val n = v.size
      val k = max(1, (LEVEL_EDGE / 360 * n).roundToInt())
      val most = IntArray(n) { i -> (-k..k).maxOf { v[Math.floorMod(i + it, n)] } }
      return DoubleArray(n) { i -> (-k..k).sumOf { most[Math.floorMod(i + it, n)] } / (2.0 * k + 1) }
    }

    /** The six sides of a box from 0 to 1: position and the way each side faces, inwards. x low, x high, y low, y high, z low, z high. */
    private fun corners(): ByteBuffer {
      val b = ByteBuffer.allocateDirect(36 * 24).order(ByteOrder.nativeOrder())
      val two = arrayOf(0 to 0, 1 to 0, 0 to 1, 0 to 1, 1 to 0, 1 to 1)
      for (axis in 0..2) for (end in 0..1) for ((s, t) in two) {
        val at = FloatArray(3)
        at[axis] = end.toFloat()
        at[(axis + 1) % 3] = s.toFloat()
        at[(axis + 2) % 3] = t.toFloat()
        at.forEach { b.putFloat(it) }
        for (i in 0..2) b.putFloat(if (i == axis) 1f - 2f * end else 0f)
      }
      b.position(0)
      return b
    }
  }
}

/** The last picture, kept for a moment so that a cut can fade: for "Remove animations", and for Centre. GL thread. */
internal class LastPicture {
  private var program: GlProgram? = null
  private var vao = 0
  private var texture = 0

  fun created() {
    texture = 0
    program = GlProgram(LAST_VERT, LAST_FRAG)
    val a = IntArray(1)
    GLES30.glGenVertexArrays(1, a, 0)
    vao = a[0]
  }

  fun gone() {
    program = null
    texture = 0
  }

  /** Copies what has just been drawn. */
  fun keep(w: Int, h: Int) {
    if (program == null) return
    drop()
    val a = IntArray(1)
    GLES30.glGenTextures(1, a, 0)
    texture = a[0]
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
    GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
    GLES30.glCopyTexImage2D(GLES30.GL_TEXTURE_2D, 0, GLES30.GL_RGBA, 0, 0, w, h, 0)
  }

  fun draw(opacity: Double) {
    val p = program ?: return
    if (texture == 0) return
    p.use()
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
    GLES30.glUniform1i(p.at("T"), 0)
    p.set("Al", opacity)
    GLES30.glBindVertexArray(vao)
    GLES30.glEnable(GLES30.GL_BLEND)
    GLES30.glBlendFunc(GLES30.GL_ONE, GLES30.GL_ONE_MINUS_SRC_ALPHA)
    GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glBindVertexArray(0)
  }

  fun drop() {
    if (texture != 0 && program != null) GLES30.glDeleteTextures(1, intArrayOf(texture), 0)
    texture = 0
  }
}

/**
 * Yp = yaw and pitch, Ro = cos and sin of how far the phone is tilted (the picture turns back by it), Fo = dp for each unit of
 * tan(angle), Cy = where the middle is. w is the real depth, so the graphics chip cuts off what is behind us.
 */
internal const val PANO_VERT = """#version 300 es
precision highp float;precision highp int;
uniform vec3 Lo3,Hi3,P0;uniform vec2 Yp,Ro,Vw;uniform float Fo,Cy;
layout(location=0) in vec3 A;layout(location=1) in vec3 N;out vec3 vW;flat out vec3 vN;
void main(){vW=mix(Lo3,Hi3,A);vN=N;vec3 v=vW-P0;float ca=cos(Yp.x),sa=sin(Yp.x),cb=cos(Yp.y),sb=sin(Yp.y);
 vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);
 vec2 s=vec2(q.x*Ro.x-q.z*Ro.y,q.x*Ro.y+q.z*Ro.x);
 gl_Position=vec4(2.*Fo/Vw.x*s.x,(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.02,q.y);}"""

/**
 * Pv = the small picture, Sh = the sharp one, Fd = from one to the other, Se = what was seen, Bd = top and height of the band.
 * Ab = 1 from above, 0 inside. Reveal, coverage colours, lift and dim are those of ROOM_VERT. What nobody saw is one plain
 * dark plate; from above the floor is a touch lighter, so that the room keeps its shape. textureGrad, because the direction
 * jumps from 1 to 0 where the turn closes, and an ordinary look-up would draw a line there. Output is premultiplied.
 */
internal const val PANO_FRAG = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
in vec3 vW;flat in vec3 vN;uniform sampler2D Pv,Sh,Se;uniform vec3 P0,Rc,Lo3,Hi3;uniform vec2 Bd;
uniform float Eg,Fd,Rv,Ex,Ly,Cu,Ab,Op,Cv[72];out vec4 O;
const float TAU=6.2831853;
float cov(float a){float x=fract(a+1.)*72.,f=fract(x);int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
void main(){vec3 d=vW-Rc;d.y+=1e-6;float a=atan(d.x,d.y)/TAU,u1=fract(a),u2=fract(a+.5)-.5;
 float v=(Bd.x-atan(d.z,length(d.xy)))/Bd.y;
 vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;
 vec2 at=vec2(u1,v),gx=vec2(g.x,dFdx(v)),gy=vec2(g.y,dFdy(v));vec3 fw=max(fwidth(vW),vec3(1e-6));
 float s=textureLod(Se,at,0.).r*step(0.,v)*step(v,1.);s=s*s*(3.-2.*s);
 vec3 c=vec3(0);if(s>0.){if(Fd<1.)c=textureGrad(Pv,at,gx,gy).rgb;if(Fd>0.)c=mix(c,textureGrad(Sh,at,gx,gy).rgb,Fd);c=pow(c,vec3(Ex));}
 float cv=cov(a),L=dot(c,vec3(.3,.6,.1)),k=smoothstep(.52,.86,cv);vec3 am=vec3(1.,.60,.18),t=mix(am,vec3(.15,.80,.49),k);
 c=mix(c,mix(mix(c,t,.35),t*(.16+L*1.25),Ab),Ly);
 vec3 pl=vec3(.043,.063,.055)*(1.+.45*Ab*step(.5,vN.z));
 pl=mix(pl,am,.30*Ly*(1.-k)*smoothstep(0.,Eg,v)*smoothstep(0.,Eg,1.-v));
 c=mix(pl,c,s*mix(1.,smoothstep(.2,.9,cv),Cu));
 float f=1.-smoothstep(Rv-.9,Rv,length(d)),fr=smoothstep(0.,.5,f)*(1.-smoothstep(.5,1.,f))*step(Rv,30.),al=smoothstep(0.,.25,f);
 c=mix(c,vec3(.18,.95,.56),clamp(fr*1.4,0.,1.)*.85);
 al*=smoothstep(0.,.10,dot(vN,normalize(P0-vW)));
 vec3 lo=clamp((vW-Lo3)/fw,0.,1.),hi=clamp((Hi3-vW)/fw,0.,1.),ol=step(P0,Lo3),oh=step(Hi3,P0);
 lo=mix(vec3(1),lo,ol);hi=mix(vec3(1),hi,oh);al*=lo.x*lo.y*lo.z*hi.x*hi.y*hi.z;
 O=vec4(clamp(c,0.,1.)*al*Op,al);}"""

/** One triangle over the whole view. vS = the ray through each point, before the picture is turned back: x to the right, y up, for one step ahead. */
internal const val SPHERE_VERT = """#version 300 es
precision highp float;precision highp int;
uniform vec2 Vw;uniform float Fo,Cy;out vec2 vS;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);
 vS=vec2((p.x-.5)*Vw.x,Cy-(1.-p.y)*Vw.y)/Fo;}"""

/**
 * From inside: the photo in the direction of each pixel, nothing else. Pv, Sh, Fd, Bd, Ex, Ly, Op and Cv as in [PANO_FRAG]. Se = [PanoBox.Sphere.mask].
 * Lp, Lw, Fl = what lies below the band ([RoomLow]), small, sharp, and from one to the other; La = where it covers the band; Ld = 1 / its
 * width as an angle, and how much of it shows. Above the last row of the photos the wall's own tone goes on, softer and softer; elsewhere, where
 * nobody saw anything, it is the plain dark plate. Rv = how much of the room is there, Al = how much of this over what was drawn before.
 */
internal const val SPHERE_FRAG = """#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
in vec2 vS;uniform sampler2D Pv,Sh,Se,Lp,Lw,La;uniform vec2 Yp,Ro,Bd,Ld;
uniform float Fd,Fl,Rv,Ex,Ly,Op,Al,Cv[72];out vec4 O;
const float TAU=6.2831853;
float cov(float a){float x=fract(a+1.)*72.,f=fract(x);int i=int(floor(x))%72,j=(i+71)%72,k=(i+1)%72;
 return f<.5?mix(Cv[j],Cv[i],f+.5):mix(Cv[i],Cv[k],f-.5);}
void main(){vec2 r=vec2(vS.x*Ro.x+vS.y*Ro.y,-vS.x*Ro.y+vS.y*Ro.x);
 float cp=cos(Yp.y),sp=sin(Yp.y),y=cp-r.y*sp;
 vec3 d=vec3(r.x*cos(Yp.x)+y*sin(Yp.x),y*cos(Yp.x)-r.x*sin(Yp.x),sp+r.y*cp);
 float l=max(length(d.xy),1e-6),a=atan(d.x,d.y+1e-9)/TAU,u1=fract(a),u2=fract(a+.5)-.5,v=(Bd.x-atan(d.z,l))/Bd.y;
 vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;
 vec2 at=vec2(u1,v),gx=vec2(g.x,dFdx(v)),gy=vec2(g.y,dFdy(v));
 vec2 q=.5+atan(l,-d.z)*Ld.x*vec2(d.x,-d.y)/l,qx=dFdx(q),qy=dFdy(q);
 vec3 m=textureLod(Se,at,0.).rgb;float s=mix(m.g,m.r,Ld.y)*step(0.,v)*step(v,1.),w=0.;s=s*s*(3.-2.*s);
 if(Ld.y>0.&&q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.)w=textureLod(La,q,0.).r*Ld.y;
 vec3 b=vec3(0),f=vec3(0),pl=vec3(.043,.063,.055);
 if(s<1.&&w<1.&&m.b>0.){float up=max(-v,0.)*Bd.y;pl=mix(pl,pow(textureLod(Pv,at,min(5.+7.*up,11.)).rgb,vec3(Ex))*(.85+.15*exp(-7.*up)),m.b);}
 if(s>0.&&w<1.){if(Fd<1.)b=textureGrad(Pv,at,gx,gy).rgb;if(Fd>0.)b=mix(b,textureGrad(Sh,at,gx,gy).rgb,Fd);b=pow(b,vec3(Ex));}
 if(w>0.){if(Fl<1.)f=textureGrad(Lp,q,qx,qy).rgb;if(Fl>0.)f=mix(f,textureGrad(Lw,q,qx,qy).rgb,Fl);f=pow(f,vec3(Ex));}
 vec3 c=mix(mix(pl,b,s),f,w);s=max(s,w);
 float k=smoothstep(.52,.86,cov(a));vec3 t=mix(vec3(1.,.60,.18),vec3(.15,.80,.49),k);c=mix(c,mix(c,t,.35),Ly*s);
 O=vec4(clamp(c,0.,1.)*Rv*Op,Rv)*Al;}"""

internal const val LAST_VERT = """#version 300 es
precision highp float;precision highp int;
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}"""

internal const val LAST_FRAG = """#version 300 es
precision highp float;precision highp int;
uniform sampler2D T;uniform float Al;out vec4 O;
void main(){O=texelFetch(T,ivec2(gl_FragCoord.xy),0)*Al;}"""
