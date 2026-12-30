package expo.modules.glint

import android.content.Context
import android.media.Image
import android.os.Process
import android.os.SystemClock
import android.util.Log
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.MatOfPoint3f
import org.opencv.core.Point
import org.opencv.core.Point3
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.features2d.AKAZE
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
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
 * "Take me there": where a find is in the camera's picture, recognised by what is round it. The direction stored with a find is
 * only right from where the person stood during the scan; half a metre further it is 10 to 30 degrees wrong. This compares the
 * preview with the room's own sharp picture (the band of [RoomPano]) and, second, with the photo of the find itself.
 *
 * What it does and why is in tools/scene_lock.py, its Python twin, which does the same sums ([SceneFind]) and was measured on
 * real sweeps; tools/test_scenelock.py compares the constants. It says nothing when it isn't sure enough.
 *
 * All the work is on a thread of its own: learning the room once (a few seconds), then one frame at a time; frames that come
 * meanwhile are skipped. [say] is called on that thread. The other methods: camera thread only.
 */
internal class SceneLock(private val context: Context, private val say: (Map<String, Any?>) -> Unit) {
  /** The photo of the find (data URI) and the place of the find in it, px. */
  data class Thing(val uri: String, val x: Int, val y: Int)
  /** The find in the room picture's own directions, degrees; 0 = the left edge of the band. */
  data class Scene(val pictureId: String, val bearing: Double, val elevation: Double)

  private val worker = Executors.newSingleThreadExecutor { r ->
    Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT); r.run() }, "glint-scene")
  }
  @Volatile private var thing: Thing? = null
  @Volatile private var scene: Scene? = null
  @Volatile private var gone = false
  /** Things that have to be learned before a frame makes sense. */
  private val learning = AtomicInteger(0)
  private val busy = AtomicBoolean(false)
  private var frame = ByteArray(0)
  /** Learning [scene] went wrong at this time (elapsedRealtime); 0 = it didn't. */
  @Volatile private var failedAt = 0L
  /** Camera thread: how often [scene] has been tried. */
  private var tries = 0

  // Worker only
  private var photo: TargetLock? = null
  private var cut: SceneFind.Corners? = null
  private var room: SceneFind.Room? = null
  private val finder by lazy { SceneFind() }

  /** Null = none. The same value again changes nothing. */
  fun setThing(t: Thing?) {
    if (gone || t == thing) return
    thing = t
    learn {
      photo?.release(); photo = null
      cut?.release(); cut = null
      if (t != null && t === thing) photo = TargetLock(t.uri, t.x, t.y).takeIf { it.valid }
    }
  }

  /** Null = none. The same value again changes nothing. */
  fun setScene(s: Scene?) {
    if (gone || s == scene) return
    scene = s
    tries = 0
    learnScene(s)
  }

  private fun learnScene(s: Scene?) {
    tries++
    failedAt = 0
    learn {
      room?.release(); room = null
      if (s != null && s === scene) {
        val t0 = SystemClock.elapsedRealtime()
        try {
          room = learnRoom(s)
        } catch (e: Throwable) {
          if (s === scene) failedAt = SystemClock.elapsedRealtime()
          throw e
        }
        Log.i(TAG, "room learned: ${room?.whole?.n} and ${room?.near?.n} corners, distances ${(room?.far ?: 0.0) > 0}, ${SystemClock.elapsedRealtime() - t0} ms")
      }
    }
  }

  /** Lets go of everything, for good. */
  fun release() {
    if (gone) return
    gone = true
    thing = null
    scene = null
    runCatching {
      worker.execute {
        photo?.release(); photo = null
        cut?.release(); cut = null
        room?.release(); room = null
      }
    }
    worker.shutdown()
  }

  /** [focal1]: px of this stream at 1x. Skipped while the last frame, or the room, is still being worked on. */
  fun onFrame(img: Image, sensorOrientation: Int, focal1: Double, zoom: Double) {
    if (gone || learning.get() > 0) return
    val t0 = SystemClock.elapsedRealtime()
    val failed = failedAt
    if (failed != 0L && tries < LEARN_TRIES && t0 - failed > LEARN_AGAIN_MS) { // the vault may have been locked, or memory short
      learnScene(scene)
      return
    }
    if (!busy.compareAndSet(false, true)) return
    val s = scene
    val t = thing
    try {
      val w = img.width
      val h = img.height
      if (frame.size < w * h) frame = ByteArray(w * h)
      YuvUtil.copyY(img, frame)
      worker.execute {
        try {
          val out = if (gone) null else work(w, h, sensorOrientation, focal1, zoom)
          // for a find that isn't asked for any more: not said
          if (out != null && !gone && s === scene && t === thing) say(out + ("lockMs" to (SystemClock.elapsedRealtime() - t0)))
        } catch (e: Throwable) {
          Log.w(TAG, "frame failed", e)
        } finally {
          busy.set(false)
        }
      }
    } catch (e: Exception) {
      busy.set(false)
      Log.w(TAG, "frame not taken", e)
    }
  }

  private fun learn(job: () -> Unit) {
    learning.incrementAndGet()
    try {
      worker.execute {
        try {
          job()
        } catch (e: Throwable) { // also out of memory: then it goes on without
          Log.w(TAG, "not learned", e)
        } finally {
          learning.decrementAndGet()
        }
      }
    } catch (e: Exception) {
      learning.decrementAndGet()
    }
  }

  /** Null = there is no sharp picture. Throws when the entry is gone, damaged or the vault is locked. */
  private fun learnRoom(s: Scene): SceneFind.Room? {
    GlintPipeline.ensureOpenCv()
    val pano = RoomFiles.stored(context, s.pictureId).pano ?: return null
    return finder.learn(pano, s.bearing, s.elevation) { !gone && s === scene }
  }

  private fun work(w: Int, h: Int, sensorOrientation: Int, focal1: Double, zoom: Double): Map<String, Any?> {
    GlintPipeline.ensureOpenCv()
    val turn = Math.floorMod(sensorOrientation, 360)
    val across = turn % 180 != 0
    val upW = if (across) h else w
    val upH = if (across) w else h
    val p = photo
    if (cut == null && p != null) cut = p.template?.let { finder.cutOut(it, p.gx.toDouble(), p.gy.toDouble(), focal1) }
    val raw = Mat(h, w, CvType.CV_8UC1)
    val up = Mat()
    val small = Mat()
    try {
      raw.put(0, 0, frame, 0, w * h)
      when (turn) {
        90 -> Core.rotate(raw, up, Core.ROTATE_90_CLOCKWISE)
        180 -> Core.rotate(raw, up, Core.ROTATE_180)
        270 -> Core.rotate(raw, up, Core.ROTATE_90_COUNTERCLOCKWISE)
        else -> raw.copyTo(up)
      }
      val k = SceneFind.FRAME_H.toDouble() / upH
      Imgproc.resize(up, small, Size((upW * k).roundToInt().toDouble(), SceneFind.FRAME_H.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
      val seen = finder.look(small, focal1 * zoom * k, room, cut)
      var lock: Map<String, Any?>? = seen.lock?.let {
        mapOf(
          "x" to (it.x + 0.5) / small.cols(), "y" to (it.y + 0.5) / small.rows(),
          // The old Find screen asks for 0.55 and 0.05
          "score" to if (it.sure) 0.6 + 0.4 * min(1.0, it.again / 40.0) else 0.3, "margin" to if (it.sure) 0.5 else 0.0,
          "scale" to it.size, "by" to it.by, "sure" to it.sure,
        )
      }
      // Without a room (none asked for, no such picture, or not learned), as before: the photo laid over the picture. Not checked by
      // geometry, so never sure
      if (seen.lock?.sure != true && room == null) {
        p?.process(frame, w, h, sensorOrientation)?.let {
          lock = mapOf("x" to it.x, "y" to it.y, "score" to it.score, "margin" to it.margin, "scale" to it.scale, "by" to "thing", "sure" to false)
        }
      }
      return mapOf(
        "lock" to lock,
        "facing" to seen.facing?.let { mapOf("bearing" to (it.rel + 360) % 360, "elevation" to it.el, "matches" to it.matches, "placed" to (it.at != null)) },
        "frameW" to upW, "frameH" to upH,
      )
    } finally {
      raw.release(); up.release(); small.release()
    }
  }

  private companion object {
    val TAG = "GLINT_SCENE"
    val LEARN_TRIES = 3
    val LEARN_AGAIN_MS = 5000L
  }
}

/** The sums of [SceneLock]; the same as in tools/scene_lock.py, where they are explained. One thread at a time. */
internal class SceneFind {
  /**
   * Corners of a flat view. [x], [y], [size]: tan units from its middle, right and down (of a frame: px). [turn]: degrees,
   * clockwise. [own]: nine numbers each, the directions along the corner, across it and to it, in the room's frame (of a frame:
   * the camera's). [bytes]: 64 each, what it looks like.
   */
  class Corners(
    val n: Int, val x: DoubleArray, val y: DoubleArray, val size: DoubleArray, val turn: DoubleArray, val own: DoubleArray, val bytes: ByteArray,
  ) {
    /** For OpenCV. Made when needed. */
    private var mat: Mat? = null
    val bits: Mat get() = mat ?: Mat(n, WIDE, CvType.CV_8UC1).also { it.put(0, 0, bytes); mat = it }
    /** The same as eight numbers a corner. */
    val words: LongArray by lazy {
      val b = java.nio.ByteBuffer.wrap(bytes).asLongBuffer()
      LongArray(n * 8).also { b.get(it) }
    }

    fun only(keep: IntArray) = Corners(
      keep.size, DoubleArray(keep.size) { x[keep[it]] }, DoubleArray(keep.size) { y[keep[it]] }, DoubleArray(keep.size) { size[keep[it]] },
      DoubleArray(keep.size) { turn[keep[it]] }, if (own.isEmpty()) own else DoubleArray(keep.size * 9) { own[keep[it / 9] * 9 + it % 9] },
      ByteArray(keep.size * WIDE) { bytes[keep[it / WIDE] * WIDE + it % WIDE] },
    )

    fun release() { mat?.release(); mat = null }
  }

  /**
   * What is kept of a band for one find. [metres]: of the corners of [whole], 0 = not known. [far]: of the find. [level]: false =
   * [near] is known to be of things at other distances than the find.
   */
  class Room(val whole: Corners, val near: Corners, val to: DoubleArray, val metres: DoubleArray, val far: Double, val level: Boolean) {
    /** There is a distance map. */
    val mapped = metres.any { it > 0 }
    fun release() { whole.release(); near.release() }
  }

  /** [rows]: right, down and forward of the camera in the room's frame. [at]: metres from the eye of the scan, null = not known. */
  class Facing(val rel: Double, val el: Double, val matches: Int, val rows: DoubleArray, val at: DoubleArray?)

  /**
   * [x], [y]: px of the frame, may lie outside. [again]: places found again with the transform in hand; [next]: those of them within
   * [NEXT] of the find.
   */
  class Lock(val x: Double, val y: Double, val size: Double, val again: Int, val sure: Boolean, val next: Int = 0, val by: String = "scene") {
    fun but(x: Double = this.x, y: Double = this.y, sure: Boolean = this.sure) = Lock(x, y, size, again, sure, next, by)
  }

  class Seen(val lock: Lock?, val facing: Facing?)

  private val akaze: AKAZE by lazy { AKAZE.create(AKAZE.DESCRIPTOR_MLDB, 0, 3, LEAST_BRIGHT.toFloat(), OCTAVES, LAYERS) }

  // ------------------------------------------------------------------ corners

  /** The strongest corners, but not more than [each] in a cell; x, y, size, turn in px. [mask]: as big as [img], 0 = not here. */
  private fun corners(img: Mat, most: Int, each: Int, mask: ByteArray?): Corners {
    val points = MatOfKeyPoint()
    val desc = Mat()
    val none = Mat()
    try {
      akaze.detectAndCompute(img, none, points, desc)
      val kp = points.toArray()
      val wide = desc.cols()
      val all = ByteArray(kp.size * wide)
      if (all.isNotEmpty()) desc.get(0, 0, all)
      val across = img.cols() / CELL + 1
      val count = IntArray(across * (img.rows() / CELL + 1))
      val keep = ArrayList<Int>()
      for (k in kp.indices.sortedByDescending { kp[it].response }) {
        val x = kp[k].pt.x.toInt()
        val y = kp[k].pt.y.toInt()
        val c = y / CELL * across + x / CELL
        if ((mask != null && mask[y * img.cols() + x].toInt() == 0) || count[c] >= each) continue
        count[c]++
        keep.add(k)
        if (keep.size == most) break
      }
      val n = keep.size
      // 64 bytes and not 61: compared three times as fast
      val bytes = ByteArray(n * WIDE)
      for (k in 0 until n) System.arraycopy(all, keep[k] * wide, bytes, k * WIDE, min(wide, WIDE))
      return Corners(
        n, DoubleArray(n) { kp[keep[it]].pt.x }, DoubleArray(n) { kp[keep[it]].pt.y }, DoubleArray(n) { kp[keep[it]].size.toDouble() },
        DoubleArray(n) { kp[keep[it]].angle.toDouble() }, DoubleArray(0), bytes,
      )
    } finally {
      points.release(); desc.release(); none.release()
    }
  }

  /** From px to tan units with the middle at ([cx], [cy]); [ax]: the view's right, down and forward, null = its own frame. */
  private fun flatten(p: Corners, cx: Double, cy: Double, f: Double, ax: DoubleArray?): Corners {
    val x = DoubleArray(p.n) { (p.x[it] - cx) / f }
    val y = DoubleArray(p.n) { (p.y[it] - cy) / f }
    return Corners(p.n, x, y, DoubleArray(p.n) { p.size[it] / f }, p.turn, triples(x, y, p.turn, ax), p.bytes)
  }

  private fun triples(x: DoubleArray, y: DoubleArray, turn: DoubleArray, ax: DoubleArray?): DoubleArray {
    val own = DoubleArray(x.size * 9)
    for (k in x.indices) {
      val l = sqrt(x[k] * x[k] + y[k] * y[k] + 1)
      val fx = x[k] / l
      val fy = y[k] / l
      val fz = 1 / l
      val a = turn[k] * RAD
      val d = cos(a) * fx + sin(a) * fy
      var sx = cos(a) - d * fx
      var sy = sin(a) - d * fy
      var sz = -d * fz
      val m = sqrt(sx * sx + sy * sy + sz * sz)
      sx /= m; sy /= m; sz /= m
      val o = k * 9
      own[o] = sx; own[o + 1] = sy; own[o + 2] = sz
      own[o + 3] = fy * sz - fz * sy; own[o + 4] = fz * sx - fx * sz; own[o + 5] = fx * sy - fy * sx
      own[o + 6] = fx; own[o + 7] = fy; own[o + 8] = fz
    }
    return if (ax == null) own else PanoMath.times(own, ax)
  }

  private fun join(c: List<Corners>): Corners {
    fun all(of: (Corners) -> DoubleArray): DoubleArray {
      val out = DoubleArray(c.sumOf { of(it).size })
      var o = 0
      for (k in c) { of(k).copyInto(out, o); o += of(k).size }
      return out
    }
    val bytes = ByteArray(c.sumOf { it.bytes.size })
    var o = 0
    for (k in c) { k.bytes.copyInto(bytes, o); o += k.bytes.size }
    return Corners(c.sumOf { it.n }, all { it.x }, all { it.y }, all { it.size }, all { it.turn }, all { it.own }, bytes)
  }

  /** The photo of the find itself: its corners round ([x], [y]). They are in the photo's own frame. */
  fun cutOut(img: Mat, x: Double, y: Double, focal: Double): Corners {
    val p = corners(img, CUT_CORNERS, ROOM_CELL, null)
    val w = img.cols() - EDGE
    val h = img.rows() - EDGE
    return flatten(p.only((0 until p.n).filter { p.x[it] > EDGE && p.y[it] > EDGE && p.x[it] < w && p.y[it] < h }.toIntArray()), x, y, focal, null)
  }

  // ------------------------------------------------------------------ the band

  private class Band(val width: Int, val height: Int, val top: Double, val high: Double) {
    /** full size, half of it, and very small: only whether anything was seen */
    var full: Mat? = null
    val half = Mat()
    val some = Mat()
    fun release() { full?.release(); full = null; half.release(); some.release() }
  }

  /** Slow. Null when [go] says that it isn't wanted any more. */
  fun learn(pano: PanoSource, rel: Double, el: Double, go: () -> Boolean): Room? {
    val b = Band(pano.width, pano.height, pano.topDeg.toDouble(), pano.heightDeg.toDouble())
    try {
      val full = Mat(b.height, b.width, CvType.CV_8UC1)
      b.full = full
      val wide = b.width / pano.tiles.size
      for ((k, jpeg) in pano.tiles.withIndex()) {
        if (!go()) return null
        val raw = MatOfByte(*jpeg)
        val tile = Imgcodecs.imdecode(raw, Imgcodecs.IMREAD_GRAYSCALE)
        val part = full.colRange(k * wide, (k + 1) * wide)
        try {
          if (tile.cols() != wide || tile.rows() != b.height) throw IllegalStateException("The room picture is damaged")
          tile.copyTo(part)
        } finally {
          raw.release(); tile.release(); part.release()
        }
      }
      Imgproc.resize(full, b.half, Size(), 0.5, 0.5, Imgproc.INTER_AREA)
      Imgproc.resize(full, b.some, Size(), 1.0 / SEEN_BY, 1.0 / SEEN_BY, Imgproc.INTER_AREA)
      val fine = flat(b, rel, el, NEAR_HALF, NEAR_HALF, NEAR_FINE, FINE_CORNERS, go) ?: return null
      full.release() // 12 MB, only the fine view needs it
      b.full = null
      var near = join(listOf(fine, flat(b, rel, el, NEAR_HALF, NEAR_HALF, NEAR_COARSE, COARSE_CORNERS, go) ?: return null))
      val across = (360 / WHOLE_ACROSS).roundToInt()
      val down = max(1, ceil(b.high / WHOLE_DOWN).toInt())
      val parts = ArrayList<Corners>()
      for (j in 0 until down) for (i in 0 until across) {
        parts.add(flat(b, (i + 0.5) * WHOLE_ACROSS, b.top - (j + 0.5) * b.high / down, WHOLE_ACROSS / 2, b.high / down / 2, WHOLE_PPD, WHOLE_CORNERS, go) ?: return null)
      }
      val whole = join(parts)
      val to = axes(rel, el)
      fun metres(own: DoubleArray, o: Int) =
        pano.depth?.metres(atan2(own[o], own[o + 1]) / RAD, asin(own[o + 2].coerceIn(-1.0, 1.0)) / RAD, b.top, b.high) ?: 0.0
      val far = metres(to, 6)
      var level = true
      if (far > 0) {
        val same = (0 until near.n).filter { val m = metres(near.own, it * 9 + 6); m > far / SAME_FAR && m < far * SAME_FAR }
        level = same.size >= FAR_LEAST
        if (level) near = near.only(same.toIntArray())
      }
      return Room(whole, near, to.copyOfRange(6, 9), DoubleArray(whole.n) { metres(whole.own, it * 9 + 6) }, far, level)
    } finally {
      b.release()
    }
  }

  /** The band as a flat view that looks at ([rel], [el]), and its corners; [most] of each piece of it. */
  private fun flat(b: Band, rel: Double, el: Double, halfW: Double, halfH: Double, ppd: Double, most: Int, go: () -> Boolean): Corners? {
    val f = ppd / RAD
    val w = ceil(2 * f * tan(halfW * RAD)).toInt()
    val h = ceil(2 * f * tan(halfH * RAD)).toInt()
    val nx = (w + PIECE - 1) / PIECE
    val ny = (h + PIECE - 1) / PIECE
    val ax = axes(rel, el)
    val out = ArrayList<Corners>()
    for (j in 0 until ny) for (i in 0 until nx) {
      if (!go()) return null
      out.add(piece(b, ax, f, w, h, i * w / nx, (i + 1) * w / nx, j * h / ny, (j + 1) * h / ny, most))
    }
    return join(out)
  }

  private fun piece(b: Band, ax: DoubleArray, f: Double, w: Int, h: Int, x0: Int, x1: Int, y0: Int, y1: Int, most: Int): Corners {
    val cols = x1 - x0 + 2 * AROUND
    val rows = y1 - y0 + 2 * AROUND
    // px of the full band, middle of a pixel at .5
    val u = FloatArray(cols * rows)
    val t = FloatArray(cols * rows)
    for (r in 0 until rows) {
      val y = (r + y0 - AROUND + 0.5 - h / 2.0) / f
      for (c in 0 until cols) {
        val x = (c + x0 - AROUND + 0.5 - w / 2.0) / f
        val vx = x * ax[0] + y * ax[3] + ax[6]
        val vy = x * ax[1] + y * ax[4] + ax[7]
        val vz = x * ax[2] + y * ax[5] + ax[8]
        val a = atan2(vx, vy) / RAD
        u[r * cols + c] = ((if (a < 0) a + 360 else a) / 360 * b.width).toFloat()
        t[r * cols + c] = ((b.top - atan2(vz, sqrt(vx * vx + vy * vy)) / RAD) / b.high * b.height).toFloat()
      }
    }
    val full = b.full
    val fine = full != null && f * RAD * 1.3 > b.width / 360.0
    val img = Mat()
    val seen = Mat()
    val around = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(2.0 * EDGE + 1, 2.0 * EDGE + 1))
    try {
      warp(if (fine) full!! else b.half, img, u, t, cols, rows, if (fine) 1.0 else 0.5, Imgproc.INTER_LINEAR, Core.BORDER_WRAP)
      warp(b.some, seen, u, t, cols, rows, 1.0 / SEEN_BY, Imgproc.INTER_NEAREST, Core.BORDER_CONSTANT)
      Imgproc.threshold(seen, seen, SEEN - 1.0, 1.0, Imgproc.THRESH_BINARY)
      Imgproc.erode(seen, seen, around, Point(-1.0, -1.0), 1, Core.BORDER_CONSTANT, Scalar(1.0))
      val mask = ByteArray(cols * rows)
      seen.get(0, 0, mask)
      for (r in 0 until rows) for (c in 0 until cols) {
        if (r < AROUND || c < AROUND || r >= rows - AROUND || c >= cols - AROUND) mask[r * cols + c] = 0
      }
      val p = corners(img, most, ROOM_CELL, mask)
      return flatten(p, w / 2.0 - 0.5 - x0 + AROUND, h / 2.0 - 0.5 - y0 + AROUND, f, ax)
    } finally {
      img.release(); seen.release(); around.release()
    }
  }

  private fun warp(src: Mat, dst: Mat, u: FloatArray, t: FloatArray, cols: Int, rows: Int, k: Double, how: Int, edge: Int) {
    val mx = Mat(rows, cols, CvType.CV_32FC1)
    val my = Mat(rows, cols, CvType.CV_32FC1)
    try {
      mx.put(0, 0, FloatArray(u.size) { (u[it] * k - 0.5).toFloat() })
      my.put(0, 0, FloatArray(t.size) { (t[it] * k - 0.5).toFloat() })
      Imgproc.remap(src, dst, mx, my, how, edge, Scalar(0.0))
    } finally {
      mx.release(); my.release()
    }
  }

  // ------------------------------------------------------------------ comparing

  /**
   * For each corner of the frame the most alike one of the room, how many bits differ, and those of the best one in another
   * place. [pairF], [pairR]: all pairs that are nearly as alike.
   */
  private class Best(val which: IntArray, val bits: IntArray, val other: IntArray, val pairF: IntArray, val pairR: IntArray) {
    fun ratio(k: Int) = bits[k].toDouble() / max(other[k], 1)
    /** The clear ones, the clearest first. */
    fun good() = bits.indices.filter { bits[it] < BITS_MOST && ratio(it) < RATIO }.sortedBy { ratio(it) }.toIntArray()
  }

  private fun best(p: Corners, room: Corners): Best {
    val which = IntArray(p.n)
    val bits = IntArray(p.n) { 999 }
    val other = IntArray(p.n) { 999 }
    if (p.n == 0 || room.n == 0) return Best(which, bits, other, IntArray(0), IntArray(0))
    val k = min(5, room.n)
    val dist = IntArray(p.n * k)
    val at = IntArray(p.n * k)
    val dm = Mat()
    val im = Mat()
    try {
      Core.batchDistance(p.bits, room.bits, dm, CvType.CV_32S, im, Core.NORM_HAMMING, k)
      dm.get(0, 0, dist)
      im.get(0, 0, at)
    } finally {
      dm.release(); im.release()
    }
    val near = cos(APART * RAD)
    val f = ArrayList<Int>()
    val r = ArrayList<Int>()
    for (q in 0 until p.n) {
      val o = q * k
      which[q] = at[o]
      bits[q] = dist[o]
      other[q] = dist[o + k - 1]
      for (j in 1 until k) if (dot(room.own, at[o + j] * 9 + 6, room.own, at[o] * 9 + 6) < near) { other[q] = dist[o + j]; break }
      for (j in 0 until k) if (dist[o + j] < BITS_MOST && dist[o + j] <= bits[q] + RIVAL_BITS) { f.add(q); r.add(at[o + j]) }
    }
    return Best(which, bits, other, f.toIntArray(), r.toIntArray())
  }

  // ------------------------------------------------------------------ which way the camera looks

  /** Whether corner [a] of [cam], turned by [r], lies on corner [b] of [own] and the same way up; [near], [roll]: cosines. */
  private fun agree(cam: DoubleArray, a: Int, own: DoubleArray, b: Int, r: DoubleArray, near: Double, roll: Double) =
    turned(cam, a * 9 + 6, r, own, b * 9 + 6) > near && turned(cam, a * 9, r, own, b * 9) > roll

  private fun turned(cam: DoubleArray, a: Int, r: DoubleArray, own: DoubleArray, b: Int): Double {
    val x = cam[a]
    val y = cam[a + 1]
    val z = cam[a + 2]
    return (x * r[0] + y * r[3] + z * r[6]) * own[b] + (x * r[1] + y * r[4] + z * r[7]) * own[b + 1] + (x * r[2] + y * r[5] + z * r[8]) * own[b + 2]
  }

  /** The turn that one corner of the frame ([a]) and one of the room ([b]) say. */
  private fun turnOf(cam: DoubleArray, a: Int, own: DoubleArray, b: Int) =
    PanoMath.between(cam.copyOfRange(a * 9, a * 9 + 9), own.copyOfRange(b * 9, b * 9 + 9))

  private fun facing(p: Corners, room: Room, m: Best): Facing? {
    val cam = p.own
    val own = room.whole.own
    val f = m.good()
    val n = f.size
    if (n < FACE_LEAST) return null
    val to = IntArray(n) { m.which[f[it]] }
    val w = DoubleArray(n) { 1.05 - m.ratio(f[it]) }
    val near = cos(FACE_NEAR * RAD)
    val roll = cos(FACE_ROLL * RAD)
    var r: DoubleArray? = null
    var top = 0.0
    for (k in 0 until min(n, FACE_TRIES)) {
      val t = turnOf(cam, f[k], own, to[k])
      var s = 0.0
      for (j in 0 until n) if (agree(cam, f[j], own, to[j], t, near, roll)) s += w[j]
      if (s > top) { top = s; r = t }
    }
    var rows = r ?: return null
    val v = DoubleArray(3)
    for (round in 0 until FACE_ROUNDS) {
      val a = Array(3) { DoubleArray(3) }
      val b = DoubleArray(3)
      var count = 0
      for (j in 0 until n) {
        if (!agree(cam, f[j], own, to[j], rows, near, roll)) continue
        count++
        PanoMath.world(rows, cam, f[j] * 9 + 6, v)
        val q = to[j] * 9 + 6
        val off = sqrt(sq(v[0] - own[q]) + sq(v[1] - own[q + 1]) + sq(v[2] - own[q + 2])) / RAD
        val g = w[j] / (1 + sq(off / FACE_SOFT))
        for (x in 0..2) for (y in 0..2) a[x][y] += g * ((if (x == y) 1.0 else 0.0) - v[x] * v[y])
        b[0] += g * (v[1] * own[q + 2] - v[2] * own[q + 1])
        b[1] += g * (v[2] * own[q] - v[0] * own[q + 2])
        b[2] += g * (v[0] * own[q + 1] - v[1] * own[q])
      }
      if (count < FACE_LEAST) return null
      PanoMath.solve(a, b)
      rows = PanoMath.times(rows, PanoMath.back(PanoMath.rot(b[0], b[1], b[2])))
    }
    val ok = (0 until n).filter { agree(cam, f[it], own, to[it], rows, near, roll) }
    if (ok.size < FACE_LEAST || !(thin(DoubleArray(ok.size) { slope(cam, f[ok[it]], 0) }, DoubleArray(ok.size) { slope(cam, f[ok[it]], 1) }) >= FACE_SPREAD)) return null
    val same = cos(STAND_SAME * RAD)
    val upright = cos(STAND_ROLL * RAD)
    val far = (0 until n).filter { room.metres[to[it]] > 0 && agree(cam, f[it], own, to[it], rows, same, upright) }
    return stand(
      far.map { Point(slope(cam, f[it], 0), slope(cam, f[it], 1)) },
      far.map { val o = to[it] * 9 + 6; val d = room.metres[to[it]]; Point3(own[o] * d, own[o + 1] * d, own[o + 2] * d) },
    ) ?: way(rows, ok.size, null)
  }

  private fun slope(cam: DoubleArray, k: Int, axis: Int) = cam[k * 9 + 6 + axis] / cam[k * 9 + 8]

  private fun way(r: DoubleArray, matches: Int, at: DoubleArray?) =
    Facing(atan2(r[6], r[7]) / RAD, asin(r[8].coerceIn(-1.0, 1.0)) / RAD, matches, r, at)

  /** Where the person stands and which way the camera looks: [y] = places in the picture (tan units), [x] = in the room (metres). */
  private fun stand(y: List<Point>, x: List<Point3>): Facing? {
    if (y.size < STAND_LEAST) return null
    val eye = Mat.eye(3, 3, CvType.CV_64F)
    val none = MatOfDouble()
    val rv = Mat()
    val tv = Mat()
    val ok = Mat()
    val turn = Mat()
    val made = ArrayList<Mat>()
    try {
      val x3 = MatOfPoint3f(*x.toTypedArray()).also { made.add(it) }
      val y2 = MatOfPoint2f(*y.toTypedArray()).also { made.add(it) }
      if (!Calib3d.solvePnPRansac(x3, y2, eye, none, rv, tv, false, STAND_TRIES, STAND_NEAR.toFloat(), 0.999, ok, Calib3d.SOLVEPNP_SQPNP)) return null
      val n = ok.rows()
      if (n < STAND_LEAST || n < STAND_PART * y.size) return null
      val keep = IntArray(n)
      ok.get(0, 0, keep)
      val x4 = MatOfPoint3f(*Array(n) { x[keep[it]] }).also { made.add(it) }
      val y3 = MatOfPoint2f(*Array(n) { y[keep[it]] }).also { made.add(it) }
      Calib3d.solvePnPRefineLM(x4, y3, eye, none, rv, tv)
      Calib3d.Rodrigues(rv, turn)
      val r = DoubleArray(9)
      val t = DoubleArray(3)
      turn.get(0, 0, r)
      tv.get(0, 0, t)
      val at = DoubleArray(3) { -(r[it] * t[0] + r[3 + it] * t[1] + r[6 + it] * t[2]) }
      if (!(hypot(at[0], at[1]) <= STAND_FAR) || !(abs(at[2]) <= STAND_HIGH) || r.any { it.isNaN() }) return null
      return way(r, n, at)
    } finally {
      eye.release(); none.release(); rv.release(); tv.release(); ok.release(); turn.release()
      made.forEach { it.release() }
    }
  }

  /** How far corners spread the narrower way, degrees. */
  private fun thin(x: DoubleArray, y: DoubleArray): Double {
    val n = x.size
    if (n < 3) return 0.0
    val mx = x.average()
    val my = y.average()
    var a = 0.0
    var b = 0.0
    var c = 0.0
    for (k in 0 until n) { a += sq(x[k] - mx); b += sq(y[k] - my); c += (x[k] - mx) * (y[k] - my) }
    a /= n - 1; b /= n - 1; c /= n - 1
    return sqrt(max(0.0, (a + b) / 2 - hypot((a - b) / 2, c))) / RAD
  }

  /**
   * Whether the frame fits no other direction of the room nearly as well (tiles, a pattern on every wall). [ray]: of the camera,
   * [to]: where it should point in the room.
   */
  private fun alone(p: Corners, room: Corners, m: Best, ray: DoubleArray, to: DoubleArray): Boolean {
    var here = 0
    var there = 0
    val n = m.pairF.size
    val near = cos(FACE_NEAR * RAD)
    val roll = cos(FACE_ROLL * RAD)
    val away = cos(RIVAL_AWAY * RAD)
    val counted = IntArray(p.n) { -1 }
    val v = DoubleArray(3)
    val tries = min(n, RIVAL_TRIES)
    for (k in 0 until tries) {
      val j = k * n / tries
      val r = turnOf(p.own, m.pairF[j], room.own, m.pairR[j])
      var yes = 0
      for (i in 0 until n) {
        if (counted[m.pairF[i]] != k && agree(p.own, m.pairF[i], room.own, m.pairR[i], r, near, roll)) { counted[m.pairF[i]] = k; yes++ }
      }
      PanoMath.world(r, ray, 0, v)
      if (dot(v, 0, to, 0) > away) here = max(here, yes) else there = max(there, yes)
    }
    return there <= max(RIVAL_LEAST.toDouble(), RIVAL_PART * here)
  }

  // ------------------------------------------------------------------ the find

  /** Places in the room ([x], tan units from the find) and in the frame ([q], px), two numbers each. */
  private class Ties(val x: DoubleArray, val q: DoubleArray) {
    val n get() = x.size / 2
    fun only(ok: BooleanArray): Ties {
      val k = ok.indices.filter { ok[it] }
      return Ties(DoubleArray(k.size * 2) { x[k[it / 2] * 2 + it % 2] }, DoubleArray(k.size * 2) { q[k[it / 2] * 2 + it % 2] })
    }
  }

  /** Two rows of three: q = m (x, 1). [plain]: turn, size and shift; else also a flat piece seen from the side. */
  private fun fit(p: Ties, w: DoubleArray, plain: Boolean): DoubleArray {
    var s = 0.0
    var ax = 0.0
    var ay = 0.0
    var bx = 0.0
    var by = 0.0
    for (k in 0 until p.n) {
      s += w[k]
      ax += w[k] * p.x[k * 2]; ay += w[k] * p.x[k * 2 + 1]
      bx += w[k] * p.q[k * 2]; by += w[k] * p.q[k * 2 + 1]
    }
    ax /= s; ay /= s; bx /= s; by /= s
    var n = 0.0
    var c = 0.0
    var d = 0.0
    for (k in 0 until p.n) {
      val dx = p.x[k * 2] - ax
      val dy = p.x[k * 2 + 1] - ay
      val ex = p.q[k * 2] - bx
      val ey = p.q[k * 2 + 1] - by
      n += w[k] * (dx * dx + dy * dy)
      c += w[k] * (dx * ex + dy * ey)
      d += w[k] * (dx * ey - dy * ex)
    }
    n = max(n, 1e-12)
    c /= n; d /= n
    val r = doubleArrayOf(c, -d, d, c)
    if (!plain) {
      val keep = sq(tan(BEND * RAD)) * s
      var xx = keep
      var xy = 0.0
      var yy = keep
      val e = DoubleArray(4) // rows: dx, dy; columns: what is left of x and y
      for (k in 0 until p.n) {
        val dx = p.x[k * 2] - ax
        val dy = p.x[k * 2 + 1] - ay
        val lx = p.q[k * 2] - bx - (c * dx - d * dy)
        val ly = p.q[k * 2 + 1] - by - (d * dx + c * dy)
        xx += w[k] * dx * dx; xy += w[k] * dx * dy; yy += w[k] * dy * dy
        e[0] += w[k] * dx * lx; e[1] += w[k] * dx * ly
        e[2] += w[k] * dy * lx; e[3] += w[k] * dy * ly
      }
      val det = xx * yy - xy * xy
      r[0] += (yy * e[0] - xy * e[2]) / det
      r[1] += (xx * e[2] - xy * e[0]) / det
      r[2] += (yy * e[1] - xy * e[3]) / det
      r[3] += (xx * e[3] - xy * e[1]) / det
    }
    return doubleArrayOf(r[0], r[1], bx - r[0] * ax - r[1] * ay, r[2], r[3], by - r[2] * ax - r[3] * ay)
  }

  private fun putX(m: DoubleArray, x: Double, y: Double) = m[0] * x + m[1] * y + m[2]
  private fun putY(m: DoubleArray, x: Double, y: Double) = m[3] * x + m[4] * y + m[5]
  /** How far from its place a corner may be, px. */
  private fun loose(m: DoubleArray, x: Double, y: Double, part: Double) = NEAR_PX + part * hypot(m[0] * x + m[1] * y, m[3] * x + m[4] * y)

  private fun polish(p: Ties, first: DoubleArray): Pair<DoubleArray, BooleanArray> {
    var m = first
    var ok = BooleanArray(p.n)
    val close = sq(tan(CLOSE * RAD))
    for (k in 0 until 6) {
      val e = DoubleArray(p.n)
      val t = DoubleArray(p.n)
      for (j in 0 until p.n) {
        val x = p.x[j * 2]
        val y = p.x[j * 2 + 1]
        e[j] = hypot(putX(m, x, y) - p.q[j * 2], putY(m, x, y) - p.q[j * 2 + 1])
        t[j] = loose(m, x, y, NEAR_PART)
      }
      ok = BooleanArray(p.n) { e[it] < 1.5 * t[it] }
      val count = ok.count { it }
      if (count < 4) break
      val w = DoubleArray(p.n) { if (ok[it]) 1 / (1 + sq(2 * e[it] / t[it])) / (1 + (sq(p.x[it * 2]) + sq(p.x[it * 2 + 1])) / close) else 0.0 }
      m = fit(p, w, k < 2 || count < 8) // the others weigh nothing
    }
    return m to ok
  }

  /** How many of these places, two numbers each, are really apart; only those nearer to the find than [within]. */
  private fun places(x: DoubleArray, within: Double = Double.MAX_VALUE): Int {
    val cell = tan(PLACE * RAD)
    val seen = HashSet<Long>()
    for (k in 0 until x.size / 2) {
      if (hypot(x[k * 2], x[k * 2 + 1]) >= within) continue
      seen.add((floor(x[k * 2] / cell).toLong() shl 32) xor (floor(x[k * 2 + 1] / cell).toLong() and 0xFFFFFFFFL))
    }
    return seen.size
  }

  /** The turn, size and shift that most corners round the find agree on, from pairs of them. */
  private fun firstGuess(c: Corners, p: Corners, m: Best, focal: Double): DoubleArray? {
    val f = m.good()
    val n = f.size
    if (n < VOTES_LEAST) return null
    val x = DoubleArray(n * 2) { val o = m.which[f[it / 2]]; if (it % 2 == 0) c.x[o] else c.y[o] }
    val q = DoubleArray(n * 2) { if (it % 2 == 0) p.x[f[it / 2]] else p.y[f[it / 2]] }
    val turn = DoubleArray(n) { PanoMath.wrap(p.turn[f[it]] - c.turn[m.which[f[it]]]) }
    val size = DoubleArray(n) { ln(p.size[f[it]] / c.size[m.which[f[it]]]) }
    val away = DoubleArray(n) { hypot(x[it * 2], x[it * 2 + 1]) }
    val close = sq(tan(CLOSE * RAD))
    val worth = DoubleArray(n) { (1.05 - m.ratio(f[it])) / (1 + sq(away[it]) / close) }
    val apart = tan(PAIR_APART * RAD)
    val ownSize = ln(OWN_SIZE)
    var top = 0.0
    var zx = 0.0
    var zy = 0.0
    var tx = 0.0
    var ty = 0.0
    val most = min(n, PAIRS)
    for (e in 0 until most) for (g in e + 1 until most) {
      val ax = x[g * 2] - x[e * 2]
      val ay = x[g * 2 + 1] - x[e * 2 + 1]
      val bx = q[g * 2] - q[e * 2]
      val by = q[g * 2 + 1] - q[e * 2 + 1]
      if (hypot(ax, ay) <= apart || hypot(bx, by) <= PAIR_PX) continue
      val l = ax * ax + ay * ay
      val re = (bx * ax + by * ay) / l
      val im = (by * ax - bx * ay) / l
      val s = hypot(re, im)
      val a = atan2(im, re) / RAD
      if (s <= SIZE_LEAST * focal || s >= SIZE_MOST * focal || abs(a) >= TURN_MOST) continue
      val ls = ln(s)
      fun own(k: Int) = abs(size[k] - ls) < ownSize && abs(PanoMath.wrap(turn[k] - a)) < OWN_TURN
      if (!own(e) || !own(g)) continue
      val sx = q[e * 2] - (re * x[e * 2] - im * x[e * 2 + 1])
      val sy = q[e * 2 + 1] - (im * x[e * 2] + re * x[e * 2 + 1])
      var v = 0.0
      for (k in 0 until n) {
        val dx = re * x[k * 2] - im * x[k * 2 + 1] + sx - q[k * 2]
        val dy = im * x[k * 2] + re * x[k * 2 + 1] + sy - q[k * 2 + 1]
        if (dx * dx + dy * dy < sq(NEAR_PX + NEAR_PART * s * away[k]) && own(k)) v += worth[k]
      }
      if (v > top) { top = v; zx = re; zy = im; tx = sx; ty = sy }
    }
    if (top == 0.0) return null
    val s = hypot(zx, zy)
    val a = atan2(zy, zx) / RAD
    val yes = BooleanArray(n) { k ->
      hypot(zx * x[k * 2] - zy * x[k * 2 + 1] + tx - q[k * 2], zy * x[k * 2] + zx * x[k * 2 + 1] + ty - q[k * 2 + 1]) < NEAR_PX + NEAR_PART * s * away[k] &&
        abs(size[k] - ln(s)) < ownSize && abs(PanoMath.wrap(turn[k] - a)) < OWN_TURN
    }
    val ties = Ties(x, q).only(yes)
    if (places(ties.x) < VOTES_LEAST) return null
    return polish(ties, doubleArrayOf(zx, -zy, tx, zy, zx, ty)).first
  }

  private fun find(c: Corners, p: Corners, m: Best, focal: Double, w: Int, h: Int, by: String): Lock? {
    var t = firstGuess(c, p, m, focal) ?: return null
    var due = IntArray(0)
    var found = Ties(DoubleArray(0), DoubleArray(0))
    val sizes = ln(AGAIN_SIZE)
    val big = DoubleArray(p.n) { ln(p.size[it]) }
    for (round in 0 until 2) { // look again, with the transform in hand
      val size = sqrt(abs(t[0] * t[4] - t[1] * t[3]))
      val turn = atan2(t[3] - t[1], t[0] + t[4]) / RAD
      due = (0 until c.n).filter {
        val x = putX(t, c.x[it], c.y[it])
        val y = putY(t, c.x[it], c.y[it])
        val s = c.size[it] * size
        x > EDGE && y > EDGE && x < w - EDGE && y < h - EDGE && s > SMALL && s < BIG
      }.toIntArray()
      if (due.size < AGAIN_LEAST) return null
      // bits that differ, and which pair: sorts the most alike first and keeps the order among equals
      val pairs = ArrayList<Long>()
      for ((g, k) in due.withIndex()) {
        val x = putX(t, c.x[k], c.y[k])
        val y = putY(t, c.x[k], c.y[k])
        val far = sq(loose(t, c.x[k], c.y[k], AGAIN_PART))
        val s = ln(c.size[k] * size)
        for (f in 0 until p.n) {
          val dx = p.x[f] - x
          val dy = p.y[f] - y
          if (dx * dx + dy * dy >= far || abs(big[f] - s) >= sizes || abs(PanoMath.wrap(p.turn[f] - c.turn[k] - turn)) >= AGAIN_TURN) continue
          var bits = 0
          for (b in 0 until 8) bits += java.lang.Long.bitCount(c.words[k * 8 + b] xor p.words[f * 8 + b])
          if (bits < AGAIN_BITS) pairs.add((bits.toLong() shl 48) or (g.toLong() shl 24) or f.toLong())
        }
      }
      pairs.sort()
      val usedC = BooleanArray(due.size)
      val usedF = BooleanArray(p.n)
      val xs = ArrayList<Double>()
      val qs = ArrayList<Double>()
      for (e in pairs) { // each corner of the room and of the frame once
        val g = (e shr 24 and 0xFFFFFF).toInt()
        val f = (e and 0xFFFFFF).toInt()
        if (usedC[g] || usedF[f]) continue
        usedC[g] = true
        usedF[f] = true
        xs.add(c.x[due[g]]); xs.add(c.y[due[g]])
        qs.add(p.x[f]); qs.add(p.y[f])
      }
      if (xs.size / 2 < AGAIN_LEAST) return null
      val ties = Ties(xs.toDoubleArray(), qs.toDoubleArray())
      val (better, ok) = polish(ties, t)
      t = better
      found = ties.only(ok)
    }
    val again = places(found.x)
    if (again < AGAIN_LEAST) return null
    val off = atanDeg(hypot(middle(DoubleArray(found.n) { found.x[it * 2] }), middle(DoubleArray(found.n) { found.x[it * 2 + 1] })))
    val x = t[2]
    val y = t[5]
    if (x.isNaN() || y.isNaN()) return null
    val sure = if (x >= 0 && x < w && y >= 0 && y < h) {
      val beside = tan(BESIDE * RAD)
      val there = places(DoubleArray(due.size * 2) { if (it % 2 == 0) c.x[due[it / 2]] else c.y[due[it / 2]] }, beside)
      again >= SURE_AGAIN && off <= SURE_OFF && (there < BESIDE_LEAST || places(found.x, beside) >= BESIDE_PART * there)
    } else {
      again >= SURE_OUT_AGAIN && off <= SURE_OUT
    }
    return Lock(x, y, sqrt(abs(t[0] * t[4] - t[1] * t[3])) / focal, again, sure, places(found.x, tan(NEXT * RAD)), by)
  }

  // ------------------------------------------------------------------ a frame

  /** [frame]: grey, upright, [FRAME_H] high; [focal] in px of that. [cut]: the photo of the find itself. */
  fun look(frame: Mat, focal: Double, room: Room?, cut: Corners?): Seen {
    val w = frame.cols()
    val h = frame.rows()
    val px = corners(frame, FRAME_CORNERS, FRAME_CELL, null)
    if (px.n < AGAIN_LEAST) return Seen(null, null)
    val own = triples(DoubleArray(px.n) { (px.x[it] + 0.5 - w / 2.0) / focal }, DoubleArray(px.n) { (px.y[it] + 0.5 - h / 2.0) / focal }, px.turn, null)
    val p = Corners(px.n, px.x, px.y, px.size, px.turn, own, px.bytes)
    try {
      fun inside(x: Double, y: Double) = x >= 0 && x < w && y >= 0 && y < h
      var face: Facing? = null
      var lock: Lock? = null
      var all: Best? = null
      var way: Way? = null
      var against = false // the standing place says something else than what was recognised
      if (room != null && room.whole.n > 0) {
        val m = best(p, room.whole)
        all = m
        // with a map a turn alone isn't said: after a step it is off by about as much as the step shifts things
        face = facing(p, room, m)?.takeIf { (it.at != null || !room.mapped) && alone(p, room.whole, m, AHEAD_RAY, it.rows.copyOfRange(6, 9)) }
        way = face?.let { fromStand(it, room, focal, w, h) }
      }
      val spotIn = way != null && way.ahead && inside(way.x, way.y)
      if (room != null && room.near.n > 0) {
        val n = best(p, room.near)
        if (all != null) for (k in 0 until p.n) {
          val same = dot(room.near.own, n.which[k] * 9 + 6, room.whole.own, all.which[k] * 9 + 6) > cos(APART * RAD)
          n.other[k] = min(n.other[k], if (same) all.other[k] else all.bits[k])
        }
        lock = find(room.near, p, n, focal, w, h, "scene")
        val l = lock
        if (l != null && l.sure) {
          val v = doubleArrayOf((l.x + 0.5 - w / 2.0) / focal, (l.y + 0.5 - h / 2.0) / focal, 1.0)
          val long = sqrt(dot(v, 0, v, 0))
          for (k in 0..2) v[k] /= long
          if (all != null && !alone(p, room.whole, all, v, room.to)) {
            lock = null
          } else if (way == null) {
            lock = l.but(sure = room.level && l.next >= NEXT_LEAST)
          } else if (inside(l.x, l.y) || spotIn) {
            against = dot(v, 0, way.ray, 0) < cos(STAND_AGREE * RAD)
            lock = l.but(sure = !against)
          }
        }
      }
      if (lock?.sure != true && cut != null && cut.n > 0) {
        val m = best(p, cut)
        if (all != null && room != null) for (k in 0 until p.n) { // what looks more like another place of the room
          val there = dot(room.whole.own, all.which[k] * 9 + 6, room.to, 0) > cos(2 * CLOSE * RAD)
          m.other[k] = min(m.other[k], if (there) all.other[k] else all.bits[k])
        }
        find(cut, p, m, focal, w, h, "thing")?.let { if (it.sure && it.next >= NEXT_LEAST) lock = it }
      }
      if (way != null && way.ahead) {
        val l = lock
        if (l == null || !l.sure) {
          // what should be in the picture has to be recognised there
          if (against || !spotIn) lock = Lock(way.x, way.y, way.size, way.matches, !against)
        } else if (!inside(l.x, l.y) && !spotIn) {
          lock = l.but(way.x, way.y) // outside, near corners say the way less well than the whole room
        }
      }
      return Seen(lock, face)
    } finally {
      p.release()
    }
  }

  /** [ray]: of the camera to the find, by the standing place. [ahead]: there is a place for it on the frame's plane, [x], [y] in px. */
  private class Way(val ray: DoubleArray, val ahead: Boolean, val x: Double, val y: Double, val size: Double, val matches: Int)

  /** Null = the standing place or the find's distance isn't known. */
  private fun fromStand(face: Facing, room: Room, focal: Double, w: Int, h: Int): Way? {
    val at = face.at ?: return null
    if (room.far <= 0) return null
    val d = DoubleArray(3) { room.to[it] * room.far - at[it] }
    val v = DoubleArray(3) { dot(face.rows, it * 3, d, 0) }
    val l = sqrt(dot(v, 0, v, 0))
    val ray = DoubleArray(3) { v[it] / l }
    if (!(ray[2] > AHEAD)) return Way(ray, false, 0.0, 0.0, room.far / l, face.matches)
    return Way(ray, true, w / 2.0 - 0.5 + focal * v[0] / v[2], h / 2.0 - 0.5 + focal * v[1] / v[2], room.far / l, face.matches)
  }

  companion object {
    private val RAD = PI / 180
    private val WIDE = 64
    private val AHEAD_RAY = doubleArrayOf(0.0, 0.0, 1.0)

    private fun sq(x: Double) = x * x
    private fun atanDeg(x: Double) = kotlin.math.atan(x) / RAD
    private fun dot(a: DoubleArray, i: Int, b: DoubleArray, j: Int) = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2]

    /** The middle one, or between the two middle ones. */
    private fun middle(x: DoubleArray): Double {
      x.sort()
      return (x[(x.size - 1) / 2] + x[x.size / 2]) / 2
    }

    /** right, down and forward (rows) of a level view that looks there. */
    private fun axes(rel: Double, el: Double): DoubleArray {
      val a = rel * RAD
      val e = el * RAD
      val f = doubleArrayOf(cos(e) * sin(a), cos(e) * cos(a), sin(e))
      val r = doubleArrayOf(cos(a), -sin(a), 0.0)
      return doubleArrayOf(
        r[0], r[1], r[2],
        f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0],
        f[0], f[1], f[2],
      )
    }

    // the frame
    const val FRAME_H = 640
    // corners
    const val LEAST_BRIGHT = 0.0003 // AKAZE's threshold
    const val OCTAVES = 4
    const val LAYERS = 3
    const val FRAME_CORNERS = 900
    const val CELL = 40 // px
    const val FRAME_CELL = 12 // corners in a cell of the frame
    const val ROOM_CELL = 60
    const val EDGE = 15 // px without corners
    // the band
    const val PIECE = 480 // px: AKAZE takes 100 bytes a pixel for a moment
    const val AROUND = 32
    const val SEEN_BY = 16 // the band this much smaller,
    const val SEEN = 2 // and the least grey that a camera saw
    const val WHOLE_PPD = 11.4 // px a degree
    const val WHOLE_ACROSS = 36.0 // degrees of a flat view
    const val WHOLE_DOWN = 34.0
    const val WHOLE_CORNERS = 420
    const val NEAR_HALF = 26.0 // degrees round the find
    const val NEAR_FINE = 22.0 // px a degree
    const val NEAR_COARSE = 11.4
    const val FINE_CORNERS = 1600 // of a piece
    const val COARSE_CORNERS = 2400
    const val CUT_CORNERS = 900
    const val SAME_FAR = 1.35 // with a distance map only corners about as far away as the find, give or take this factor
    const val FAR_LEAST = 60 // when so many are left
    // comparing
    const val BITS_MOST = 130 // of 486
    const val RATIO = 0.82 // against the best one in another place
    const val APART = 2.5 // degrees: another place
    // facing
    const val FACE_NEAR = 7.0 // degrees: agrees with a turn
    const val FACE_ROLL = 30.0
    const val FACE_LEAST = 12
    const val FACE_SPREAD = 5.0
    const val FACE_TRIES = 200
    const val FACE_ROUNDS = 8
    const val FACE_SOFT = 2.5
    // standing elsewhere
    const val STAND_SAME = 24.0 // degrees: what a step may shift
    const val STAND_ROLL = 35.0
    const val STAND_LEAST = 25
    const val STAND_TRIES = 200
    const val STAND_NEAR = 0.02 // tan units: 1.1 degrees
    const val STAND_PART = 0.5
    const val STAND_FAR = 4.0 // metres
    const val STAND_HIGH = 0.9
    const val AHEAD = 0.26 // cos 75: further aside there is no place on the frame's plane
    // the find
    const val TURN_MOST = 50.0 // how far the phone may be tilted sideways
    const val SIZE_LEAST = 0.45 // frame against band: 1 = from where the scan was made
    const val SIZE_MOST = 6.0
    const val OWN_TURN = 35.0 // a corner's own turn and size against the transform's
    const val OWN_SIZE = 1.8
    const val PAIRS = 90 // the corners that make pairs
    const val PAIR_APART = 2.0 // degrees
    const val PAIR_PX = 8.0
    const val NEAR_PX = 7.0 // how far off a corner may be: px,
    const val NEAR_PART = 0.07 // and a part of its distance from the find (parallax)
    const val CLOSE = 5.0 // degrees: corners this near to the find count twice as much as far ones
    const val BEND = 1.5 // degrees: with fewer or nearer corners than this it isn't bent out of its shape
    const val VOTES_LEAST = 5
    const val PLACE = 1.0 // degrees: corners nearer to each other are one
    const val AGAIN_TURN = 25.0
    const val AGAIN_SIZE = 1.5
    const val AGAIN_PART = 0.05
    const val AGAIN_BITS = 130
    const val AGAIN_LEAST = 8
    const val SMALL = 4.5 // px: sizes a frame can show
    const val BIG = 60.0
    const val SURE_AGAIN = 10
    const val SURE_OFF = 20.0 // degrees from the find to the middle of the corners: what is further is a guess
    const val SURE_OUT = 22.0 // when it is outside the frame only the way there matters,
    const val SURE_OUT_AGAIN = 20 // but the corners have to say it more clearly
    const val BESIDE = 6.0 // degrees: right beside the find. When hardly any corner there is found again, it was the wall behind it that was
    const val BESIDE_LEAST = 6 // recognised and not the thing: up to 14 degrees off. Asked when so many should be there,
    const val BESIDE_PART = 0.1 // and this part has to be
    const val NEXT = 4.0 // degrees: without a standing place so many have to be found again this near to the find. On a plain thing there are
    const val NEXT_LEAST = 3 // none, and then nothing tells it from the wall behind it: up to 26 degrees off
    const val STAND_AGREE = 4.0 // degrees: where the find is as seen from the standing place, against the place that was recognised
    // patterns: does the frame fit another direction of the room nearly as well?
    const val RIVAL_BITS = 12 // nearly as alike as the best one
    const val RIVAL_TRIES = 200
    const val RIVAL_AWAY = 30.0 // degrees
    const val RIVAL_PART = 0.2
    const val RIVAL_LEAST = 25 // so few agree by chance: up to 22 in real rooms, from 46 on with patterns
  }
}
