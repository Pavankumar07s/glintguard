package expo.modules.glint

import android.os.Process
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfFloat
import org.opencv.core.MatOfInt
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import org.opencv.video.Video
import java.io.Closeable
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The sharp picture of the user's own room (docs/ROOMVIEW.md): about 30 of the torch-on frames the sweep already made, at
 * full size, joined into one band all the way round. The phone turns on a circle around the body, not on the spot, so a
 * view is sampled along `d - rho * h`: d from the axis, h where that view faces, rho = arm / distance. Only this RATIO is
 * known, so it is never a distance. What no view saw stays empty.
 *
 * It only reads frames, on a background-priority thread, and drops them when it can't keep up. Pictures stay in memory.
 * Anything that goes wrong means no band: the room then gets the discs of [RoomPicture]. tools/test_roompano.py does the
 * same sums and reads the constants from this text.
 */
class RoomPano(private val lowMemory: Boolean) {
  /** [late] = the matrix the detector used. [midNs] = middle of the exposure on the sensors' clock, null = not comparable. */
  class Shot(
    val view: Int, val nv21: ByteArray, val w: Int, val h: Int, val focalPx: Double, val midNs: Long?, val exposureNs: Long,
    val gyroSpeed: Double, val sharpness: Double, val late: FloatArray,
  )

  class Result(val source: PanoSource, val views: Int, val rhoMedian: Double, val log: JSONObject)

  /** Free memory of the phone, for the size of the band. Set it just before [finish]. */
  @Volatile var freeBytes = Long.MAX_VALUE

  /** Where a view stood and looked: right, up, forward (rows) in the room's own frame, x to the right of the start, y along it. */
  private class Pose(val rows: DoubleArray, val w: Int, val h: Int, val focalPx: Double) {
    val bearing get() = PanoMath.bearing(rows)
  }

  private class Kept(val view: Int, val pose: Pose, val jpeg: ByteArray, val blurPx: Double, val sharpness: Double)

  /** Corners found in two neighbours, as rays of each camera (x, y, z after each other). */
  private class Match(val i: Int, val j: Int, val turn: Double, val a: DoubleArray, val b: DoubleArray) {
    val n get() = a.size / 3
  }

  private class Stop(val why: String) : Exception(why)

  private val exec = Executors.newSingleThreadExecutor { r ->
    Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
      r.run()
    }, "glint-roompano")
  }
  private val queued = AtomicInteger(0)
  @Volatile private var cancelled = false

  /** The sensor's pose of every view, also of those not kept: a find can be in any of them. */
  private val poses = ConcurrentHashMap<Int, Pose>()
  private val lateOnly = AtomicInteger(0)
  private val dropped = AtomicInteger(0)

  // ---- worker thread only
  private val bins = HashMap<Int, Kept>()
  private var broken = false

  /** What [direction] needs, once the band is done: yaw and pitch added to the kept views, and the ratio it was made with. */
  private class Placed(val rho: Double, val views: IntArray, val bearings: DoubleArray, val yaw: DoubleArray, val pitch: DoubleArray)
  @Volatile private var placed: Placed? = null

  /** From the camera thread; returns at once and never throws. [Shot.nv21] is upright and is only read. */
  fun offer(s: Shot, startBearing: Double) {
    if (cancelled) return
    try {
      val timed = s.midNs?.let { OrientationHub.matrixAt(it) }
      if (timed == null) lateOnly.incrementAndGet()
      val pose = Pose(PanoMath.rows(timed ?: s.late, startBearing), s.w, s.h, s.focalPx)
      poses[s.view] = pose
      if (queued.incrementAndGet() > MAX_QUEUED) {
        queued.decrementAndGet()
        dropped.incrementAndGet()
        return
      }
      try {
        exec.execute {
          try {
            if (!cancelled && !broken) keep(s, pose)
          } catch (e: Throwable) { // incl. OutOfMemoryError: the scan goes on without a sharp picture
            Log.w(TAG, "view skipped: ${e.javaClass.simpleName}")
            if (e is OutOfMemoryError) { broken = true; bins.clear() }
          } finally {
            queued.decrementAndGet()
          }
        }
      } catch (e: Exception) { // stopped in the meantime
        queued.decrementAndGet()
      }
    } catch (e: Throwable) {
      Log.w(TAG, "view not taken: ${e.javaClass.simpleName}")
    }
  }

  fun cancel() {
    cancelled = true
    exec.shutdownNow().forEach { (it as? Future<*>)?.cancel(false) } // [finish] must not wait for what never starts
  }

  /**
   * Joins the band. Blocks until it is done or [deadlineMs] (SystemClock.elapsedRealtime) has passed: call it off the camera
   * and main threads, after the detector has finished. [onStep] gets the steps done, up to [STEPS]. Null = discs only.
   */
  fun finish(deadlineMs: Long, onStep: (Int) -> Unit): Result? {
    val f = try {
      exec.submit(Callable { build(deadlineMs, onStep) })
    } catch (e: Exception) {
      return null
    }
    exec.shutdown()
    return try {
      f.get(max(1L, deadlineMs - SystemClock.elapsedRealtime()), TimeUnit.MILLISECONDS)
    } catch (e: Exception) {
      val c = e.cause ?: e
      Log.i(TAG, "no band: ${(c as? Stop)?.why ?: c.javaClass.simpleName}")
      cancel() // the worker lets go of everything at its next step
      placed = null
      null
    }
  }

  /** Where pixel (px, py) of [view] is seen from the axis: degrees from the start and above the horizon. Null = not known. */
  fun direction(view: Int, px: Double, py: Double): DoubleArray? {
    val p = placed ?: return null
    if (cancelled) return null
    val pose = poses[view] ?: return null
    // The view itself, or what was put right in the kept view next to it.
    var k = p.views.indexOf(view)
    if (k < 0) {
      val b = pose.bearing
      k = p.bearings.indices.minByOrNull { abs(PanoMath.wrap(p.bearings[it] - b)) } ?: return null
    }
    val rows = PanoMath.turned(pose.rows, p.yaw[k], p.pitch[k])
    val out = DoubleArray(2)
    PanoMath.axis(rows, p.rho, (px + 0.5 - pose.w / 2.0) / pose.focalPx, -(py + 0.5 - pose.h / 2.0) / pose.focalPx, 1.0, out)
    return out
  }

  // ---------------------------------------------------------------- worker: during the turn

  private fun keep(s: Shot, pose: Pose) {
    if (hypot(pose.rows[6], pose.rows[7]) < MIN_LEVEL) return // looks far up or down: no part of the band
    val bin = floor((pose.bearing + 360) % 360 / BIN_DEG).toInt()
    val blur = s.gyroSpeed * s.exposureNs * 1e-9 * s.focalPx
    val old = bins[bin]
    if (old != null) {
      val better = if (abs(blur - old.blurPx) <= SAME_BLUR_PX) s.sharpness > old.sharpness else blur < old.blurPx
      if (!better) return
    }
    bins[bin] = Kept(s.view, pose, YuvUtil.jpeg(s.nv21, s.w, s.h, KEEP_QUALITY), blur, s.sharpness)
  }

  // ---------------------------------------------------------------- worker: after the turn

  /** Mats that are let go together, whatever happens. */
  private class Mats : Closeable {
    private val all = ArrayList<Mat>()
    fun <T : Mat> add(m: T): T { all.add(m); return m }
    override fun close() { all.forEach { it.release() } }
  }

  private var deadline = Long.MAX_VALUE

  private fun check() {
    if (cancelled) throw Stop("cancelled")
    if (SystemClock.elapsedRealtime() > deadline) throw Stop("out of time")
  }

  private fun build(deadlineMs: Long, onStep: (Int) -> Unit): Result {
    // the sweep is over and the user is waiting
    Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT)
    deadline = deadlineMs
    var clock = SystemClock.elapsedRealtime()
    val ms = JSONObject()
    fun lap(name: String) {
      val now = SystemClock.elapsedRealtime()
      ms.put(name, now - clock)
      clock = now
    }
    fun step(k: Int) { if (!cancelled) onStep(k) }

    if (broken) throw Stop("memory")
    val views = bins.values.sortedBy { (it.pose.bearing + 360) % 360 }
    bins.clear()
    if (views.size < MIN_VIEWS) throw Stop("views ${views.size}")
    val gaps = DoubleArray(views.size) {
      val next = views[(it + 1) % views.size].pose.bearing - views[it].pose.bearing
      (next % 360 + 360) % 360
    }
    val turned = gaps.filter { it <= MAX_GAP_DEG }.sum()
    if (turned < MIN_TURN_DEG) throw Stop("turned ${turned.roundToInt()}")
    GlintPipeline.ensureOpenCv()

    Mats().use { small ->
      val halves = views.map { check(); small.add(decode(it.jpeg, Imgcodecs.IMREAD_REDUCED_GRAYSCALE_2)) }
      lap("read")
      val matches = ArrayList<Match>()
      for (i in views.indices) {
        check()
        val j = (i + 1) % views.size
        if (gaps[i] <= MAX_GAP_DEG) matches.add(match(i, j, gaps[i], views[i].pose, views[j].pose, halves[i], halves[j]))
        step(1 + 4 * (i + 1) / views.size)
      }
      lap("match")

      val votes = arms(matches, views)
      val median = if (votes.size >= MIN_CORNERS) PanoMath.median(votes) else Double.NaN
      val believable = median >= RHO_MIN && median <= RHO_MAX // false for NaN
      val rho = if (believable) median else RHO_ELSE
      val (yaw, pitch) = refine(matches, views, rho)
      val poses = views.indices.map { k ->
        val p = views[k].pose
        Pose(PanoMath.turned(p.rows, yaw[k], pitch[k]), p.w, p.h, p.focalPx)
      }

      val focal = views.minOf { it.pose.focalPx }
      val frames = focal * PI / 180 / (1 - rho) // px a degree the frames have, seen from the axis
      val wish = if (lowMemory) WIDTH_LOW else if (freeBytes < FREE_BYTES) WIDTH_MID else WIDTH
      val width = WIDTHS.firstOrNull { it <= wish && it <= MAX_STRETCH * 360 * frames } ?: WIDTHS.last()
      val steps = seams(matches, poses, rho, width / 360.0)
      val seam = PanoMath.share(steps, 0.5)
      val seam90 = PanoMath.share(steps, 0.9)
      if (seam90 > SEAM_DISCS) throw Stop("seams ${seam90.roundToInt()} px")
      val plain = !believable || seam90.isNaN() || seam90 > SEAM_PLAIN
      lap("solve")

      // A small grey band first: which rows were seen, and how bright the whole picture is.
      val order = views.indices.sortedBy { (poses[it].bearing + 360) % 360 } // two close views can have changed places
      val ring = Ring(order.map { poses[it] }, rho, plain)
      val sight = look(ring, order.map { halves[it] })
      small.close()
      val top = LOOK_TOP - sight.first * LOOK_STEP
      val rows = min(ceil(sight.rows * LOOK_STEP * width / 360 / 16 - 1e-6).toInt() * 16, width * MAX_ROWS / WIDTH)
      val high = rows * 360.0 / width
      val gain = (205f / sight.bright).coerceIn(1f, 3f) // one for the whole picture, as in RoomPicture
      step(6)
      lap("look")

      val seen = seenMap(sight, top, high)
      val (preview, tiles) = join(ring, order.map { views[it].jpeg }, width, rows, top, gain) { done, all -> step(6 + 3 * done / all) }
      lap("join")
      val packed = fit(preview, tiles, seen.size)
      lap("pack")

      val log = JSONObject()
        .put("ms", ms).put("views", views.size).put("shots", this.poses.size).put("dropped", dropped.get()).put("late", lateOnly.get())
        .put("turned", turned.roundToInt()).put("corners", JSONArray(matches.map { it.n }))
        .put("seam", round2(seam)).put("seam90", round2(seam90)).put("plain", plain)
        .put("rho", round2(if (median.isNaN()) -1.0 else median)).put("blur", round2(views.sumOf { it.blurPx } / views.size))
        .put("focal", focal.roundToInt()).put("gain", round2(gain.toDouble()))
        .put("bytes", preview.size + seen.size + packed.sumOf { it.size }).put("kept", views.sumOf { it.jpeg.size })
        .put("w", width).put("h", rows).put("top", round2(top))
      check()
      Log.i(TAG, log.toString())
      placed = Placed(
        rho, IntArray(views.size) { views[it].view }, DoubleArray(views.size) { views[it].pose.bearing }, yaw, pitch,
      )
      step(STEPS)
      val source = PanoSource(width, rows, top.toFloat(), high.toFloat(), min(frames, width / 360.0).toFloat(), preview, seen, packed)
      return Result(source, views.size, rho, log)
    }
  }

  /** JSON has no NaN: -1 = not known. */
  private fun round2(v: Double) = if (v.isNaN()) -1.0 else Math.round(v * 100) / 100.0

  private fun decode(jpeg: ByteArray, how: Int): Mat {
    val raw = Mat(1, jpeg.size, CvType.CV_8UC1)
    try {
      raw.put(0, 0, jpeg)
      val m = Imgcodecs.imdecode(raw, how)
      if (m.empty()) throw Stop("a view can't be read")
      return m
    } finally {
      raw.release()
    }
  }

  private fun encode(kind: String, m: Mat, quality: Int?): ByteArray {
    val out = MatOfByte()
    val how = if (quality == null) MatOfInt() else MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, quality)
    try {
      if (!Imgcodecs.imencode(kind, m, out, how)) throw Stop("a part can't be packed")
      return out.toArray()
    } finally {
      out.release()
      how.release()
    }
  }

  // ---- neighbours

  /** Corners of view [i] found again in view [j], both warped to the same piece of the band at half size. */
  private fun match(i: Int, j: Int, turn: Double, a: Pose, b: Pose, imgA: Mat, imgB: Mat): Match {
    val from = (a.bearing + turn / 2) / MATCH_STEP - MATCH_W / 2.0 // columns; needn't be whole here
    val none = Match(i, j, turn, DoubleArray(0), DoubleArray(0))
    Mats().use { mats ->
      val seenA = ByteArray(MATCH_W * MATCH_H)
      val seenB = ByteArray(MATCH_W * MATCH_H)
      fun piece(p: Pose, img: Mat, seen: ByteArray): Mat {
        val xy = FloatArray(MATCH_W * MATCH_H * 2)
        PanoMath.map(p.rows, RHO_ELSE, p.focalPx, p.w, p.h, img.cols().toDouble() / p.w, from, MATCH_W, MATCH_STEP, MATCH_TOP, MATCH_H, xy, seen)
        val m = mats.add(Mat(MATCH_H, MATCH_W, CvType.CV_32FC2))
        m.put(0, 0, xy)
        val warped = mats.add(Mat())
        Imgproc.remap(img, warped, m, mats.add(Mat()), Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, Scalar(0.0))
        Imgproc.GaussianBlur(warped, warped, Size(0.0, 0.0), 1.0)
        val out = mats.add(Mat())
        val clahe = Imgproc.createCLAHE(3.0, Size(8.0, 8.0))
        clahe.apply(warped, out)
        clahe.collectGarbage()
        return out
      }
      val pa = piece(a, imgA, seenA)
      val pb = piece(b, imgB, seenB)
      for (k in seenA.indices) if (seenB[k].toInt() == 0) seenA[k] = 0
      val mask = mats.add(Mat(MATCH_H, MATCH_W, CvType.CV_8UC1))
      mask.put(0, 0, seenA)
      val ones = mats.add(Mat(15, 15, CvType.CV_8UC1, Scalar(1.0)))
      Imgproc.erode(mask, mask, ones)
      val corners = mats.add(MatOfPoint())
      Imgproc.goodFeaturesToTrack(pa, corners, CORNERS, CORNER_QUALITY, CORNER_APART, mask)
      if (corners.empty()) return none
      val p = corners.toArray()
      val there = mats.add(MatOfPoint2f(*Array(p.size) { Point(p[it].x, p[it].y) }))
      val found = mats.add(MatOfPoint2f())
      val back = mats.add(MatOfPoint2f())
      val ok1 = mats.add(MatOfByte())
      val ok2 = mats.add(MatOfByte())
      val err = mats.add(MatOfFloat())
      val win = Size(LK_WINDOW, LK_WINDOW)
      Video.calcOpticalFlowPyrLK(pa, pb, there, found, ok1, err, win, LK_LEVELS)
      Video.calcOpticalFlowPyrLK(pb, pa, found, back, ok2, err, win, LK_LEVELS)
      val q = found.toArray()
      val r = back.toArray()
      val s1 = ok1.toArray()
      val s2 = ok2.toArray()
      val both = p.indices.filter {
        s1[it].toInt() != 0 && s2[it].toInt() != 0 && hypot(p[it].x - r[it].x, p[it].y - r[it].y) < BACK_PX &&
          abs(q[it].x - p[it].x) < MAX_DX && abs(q[it].y - p[it].y) < MAX_DY
      }
      if (both.isEmpty()) return none
      // Real corners of one pair go up or down together. On a plain wall "corners" are noise and go anywhere: no match then.
      val up = PanoMath.median(DoubleArray(both.size) { q[both[it]].y - p[both[it]].y })
      val good = both.filter { abs(q[it].y - p[it].y - up) < SAME_DY }
      if (good.size < both.size * MIN_AGREE) return none
      val ra = DoubleArray(good.size * 3)
      val rb = DoubleArray(good.size * 3)
      good.forEachIndexed { k, c ->
        PanoMath.ray(a.rows, RHO_ELSE, (from + p[c].x + 0.5) * MATCH_STEP, MATCH_TOP - (p[c].y + 0.5) * MATCH_STEP, ra, k * 3)
        PanoMath.ray(b.rows, RHO_ELSE, (from + q[c].x + 0.5) * MATCH_STEP, MATCH_TOP - (q[c].y + 0.5) * MATCH_STEP, rb, k * 3)
      }
      return Match(i, j, turn, ra, rb)
    }
  }

  /** For every corner the ratio arm / distance at which both views see it in the same direction from the axis. */
  private fun arms(matches: List<Match>, views: List<Kept>): DoubleArray {
    val out = ArrayList<Double>()
    val at = DoubleArray(2)
    for (m in matches) {
      if (m.turn < MIN_ARM_TURN) continue // too close together to say anything
      val ra = views[m.i].pose.rows
      val rb = views[m.j].pose.rows
      for (k in 0 until m.n) {
        val o = k * 3
        fun apart(rho: Double): Double {
          PanoMath.axis(rb, rho, m.b[o], m.b[o + 1], m.b[o + 2], at)
          val b = at[0]
          PanoMath.axis(ra, rho, m.a[o], m.a[o + 1], m.a[o + 2], at)
          return PanoMath.wrap(b - at[0])
        }
        var lo = 0.0
        var hi = RHO_SEARCH
        if (apart(hi) <= 0) continue // moved further than any arm explains: a false match
        repeat(12) {
          val mid = (lo + hi) / 2
          if (apart(mid) > 0) hi = mid else lo = mid
        }
        out.add((lo + hi) / 2)
      }
    }
    return out.toDoubleArray()
  }

  /** A small yaw and pitch (degrees) for every view that closes the gaps between neighbours; the sensor is the anchor. */
  private fun refine(matches: List<Match>, views: List<Kept>, rho: Double): Pair<DoubleArray, DoubleArray> {
    val n = views.size
    var yaw = DoubleArray(n)
    var pitch = DoubleArray(n)
    repeat(3) { // the arm makes it not quite linear
      val a = Array(n) { i -> DoubleArray(n).also { it[i] = ANCHOR_YAW } }
      val c = Array(n) { i -> DoubleArray(n).also { it[i] = ANCHOR_PITCH } }
      val x = DoubleArray(n)
      val y = DoubleArray(n)
      val now = views.indices.map { PanoMath.turned(views[it].pose.rows, yaw[it], pitch[it]) }
      for (m in matches) {
        if (m.n < MIN_CORNERS) continue
        val (dx, dy) = shifts(m, now[m.i], now[m.j], rho)
        val i = m.i
        val j = m.j
        for (s in listOf(a, c)) { s[i][i] += 1.0; s[j][j] += 1.0; s[i][j] -= 1.0; s[j][i] -= 1.0 }
        val mx = PanoMath.median(dx) + yaw[i] - yaw[j]
        val my = PanoMath.median(dy) + pitch[i] - pitch[j]
        x[i] += mx; x[j] -= mx
        y[i] += my; y[j] -= my
      }
      yaw = PanoMath.solve(a, x)
      pitch = PanoMath.solve(c, y)
    }
    for (k in 0 until n) if (!(abs(yaw[k]) <= MAX_FIX_DEG && abs(pitch[k]) <= MAX_FIX_DEG)) { yaw[k] = 0.0; pitch[k] = 0.0 }
    return yaw to pitch
  }

  /** How far each corner of view j is from the same one of view i, in degrees round and up. */
  private fun shifts(m: Match, ra: DoubleArray, rb: DoubleArray, rho: Double): Pair<DoubleArray, DoubleArray> {
    val dx = DoubleArray(m.n)
    val dy = DoubleArray(m.n)
    val p = DoubleArray(2)
    val q = DoubleArray(2)
    for (k in 0 until m.n) {
      PanoMath.axis(ra, rho, m.a[k * 3], m.a[k * 3 + 1], m.a[k * 3 + 2], p)
      PanoMath.axis(rb, rho, m.b[k * 3], m.b[k * 3 + 1], m.b[k * 3 + 2], q)
      dx[k] = PanoMath.wrap(q[0] - p[0])
      dy[k] = q[1] - p[1]
    }
    return dx to dy
  }

  /** The steps that are left near the seams, in px of the band. */
  private fun seams(matches: List<Match>, poses: List<Pose>, rho: Double, ppd: Double): DoubleArray {
    val out = ArrayList<Double>()
    val at = DoubleArray(2)
    for (m in matches) {
      val ra = poses[m.i].rows
      val rb = poses[m.j].rows
      val from = PanoMath.bearing(ra)
      val seam = from + PanoMath.wrap(PanoMath.bearing(rb) - from) / 2
      val (dx, dy) = shifts(m, ra, rb, rho)
      for (k in 0 until m.n) {
        PanoMath.axis(ra, rho, m.a[k * 3], m.a[k * 3 + 1], m.a[k * 3 + 2], at)
        if (abs(PanoMath.wrap(at[0] - seam)) < NEAR_SEAM_DEG) out.add(hypot(dx[k], dy[k]) * ppd)
      }
    }
    return out.toDoubleArray()
  }

  // ---- strips

  /** The views in order round the band. Every column belongs to exactly one pair of neighbours. */
  private class Ring(val poses: List<Pose>, val rho: Double, val plain: Boolean)

  /**
   * Columns [from] until [until] of a band ([width] round) into [out] ([channels] bytes a pixel) and [mask] (1 = seen), both
   * [until] - [from] wide. Between the middles of two neighbours one gives way to the other; where only one of them sees, it stays.
   */
  private fun strips(
    ring: Ring, width: Int, top: Double, rows: Int, from: Int, until: Int, channels: Int, image: (Int) -> Mat, out: ByteArray, mask: ByteArray,
  ) {
    val n = ring.poses.size
    val step = 360.0 / width
    val borders = PanoMath.borders(DoubleArray(n) { (ring.poses[it].bearing + 360) % 360 }, width)
    val span = until - from
    val xy = FloatArray(CHUNK * rows * 2)
    val seen = arrayOf(ByteArray(CHUNK * rows), ByteArray(CHUNK * rows))
    val px = arrayOf(ByteArray(CHUNK * rows * channels), ByteArray(CHUNK * rows * channels))
    val part = IntArray(CHUNK)
    for (i in 0 until n) for (round in 0..1) { // the last pair goes over the end of the band into its start
      val start = borders[i] - round * width
      val end = borders[i + 1] - round * width
      var x0 = max(start, from)
      while (x0 < min(end, until)) {
        check()
        val cols = min(CHUNK, min(end, until) - x0)
        var least = 256
        var most = 0
        for (c in 0 until cols) { // share of the second view, of 256
          val t = (x0 + c + 0.5 - start) / (end - start)
          val w = if (ring.plain) (if (t < 0.5) 0.0 else 1.0) else ((t - 0.5) / CROSS + 0.5).coerceIn(0.0, 1.0)
          part[c] = (w * 256).roundToInt()
          least = min(least, part[c])
          most = max(most, part[c])
        }
        val views = intArrayOf(i, (i + 1) % n)
        val whole = BooleanArray(2)
        val used = BooleanArray(2)
        // the one that is wanted here first; the other only if it is needed
        for (s in if (least >= 128) intArrayOf(1, 0) else intArrayOf(0, 1)) {
          if (whole[1 - s] && (if (s == 1) most == 0 else least == 256)) continue
          val p = ring.poses[views[s]]
          val img = image(views[s])
          val has = PanoMath.map(
            p.rows, ring.rho, p.focalPx, p.w, p.h, img.cols().toDouble() / p.w, x0.toDouble(), cols, step, top, rows, xy, seen[s],
          )
          if (has == 0) continue
          whole[s] = has == rows * cols
          Mats().use { mats ->
            val m = mats.add(Mat(rows, cols, CvType.CV_32FC2))
            m.put(0, 0, xy) // the array can be longer: only what fits is taken
            val warped = mats.add(Mat())
            Imgproc.remap(img, warped, m, mats.add(Mat()), Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, Scalar(0.0, 0.0, 0.0))
            if (warped.channels() != channels) throw Stop("a view has other colours")
            warped.get(0, 0, px[s])
          }
          used[s] = true
        }
        for (r in 0 until rows) {
          var k = r * cols
          var o = r * span + x0 - from
          for (c in 0 until cols) {
            val a = used[0] && seen[0][k].toInt() != 0
            val b = used[1] && seen[1][k].toInt() != 0
            if (a || b) {
              val w = if (!a) 256 else if (!b) 0 else part[c]
              for (h in 0 until channels) {
                val va = px[0][k * channels + h].toInt() and 0xFF
                val vb = px[1][k * channels + h].toInt() and 0xFF
                out[o * channels + h] = ((va * (256 - w) + vb * w + 128) shr 8).toByte()
              }
              mask[o] = 1
            }
            k++
            o++
          }
        }
        x0 += cols
      }
    }
  }

  /** What the small grey band showed: [first] row and number of [rows] worth keeping, and the brightness only 5% are above. */
  private class Sight(val mask: ByteArray, val first: Int, val rows: Int, val bright: Int)

  private fun look(ring: Ring, halves: List<Mat>): Sight {
    val grey = ByteArray(LOOK_W * LOOK_H)
    val mask = ByteArray(LOOK_W * LOOK_H)
    strips(ring, LOOK_W, LOOK_TOP, LOOK_H, 0, LOOK_W, 1, { halves[it] }, grey, mask)
    val count = IntArray(LOOK_H)
    for (k in mask.indices) if (mask[k].toInt() != 0) count[k / LOOK_W]++
    var first = count.indexOfFirst { it >= LOOK_W * MIN_ROW }
    if (first < 0) throw Stop("nothing seen")
    var rows = count.indexOfLast { it >= LOOK_W * MIN_ROW } - first + 1
    val most = floor(MAX_ROWS * 360.0 / WIDTH / LOOK_STEP).toInt()
    if (rows > most) { // held very high for a part of the turn: the rows with the most in them
      var sum = 0
      for (r in first until first + most) sum += count[r]
      var best = sum
      var at = first
      for (r in first + 1..first + rows - most) {
        sum += count[r + most - 1] - count[r - 1]
        if (sum > best) { best = sum; at = r }
      }
      first = at
      rows = most
    }
    val histogram = IntArray(256)
    var all = 0
    for (k in first * LOOK_W until (first + rows) * LOOK_W) if (mask[k].toInt() != 0) {
      histogram[grey[k].toInt() and 0xFF]++
      all++
    }
    var bright = 255
    var above = histogram[255]
    while (bright > 1 && above < all / 20) above += histogram[--bright]
    return Sight(mask, first, rows, bright)
  }

  /** How much of each cell of the band was seen, 0 = no view saw it. PNG. */
  private fun seenMap(s: Sight, top: Double, high: Double): ByteArray {
    val out = ByteArray(SEEN_W * SEEN_H)
    val wide = LOOK_W / SEEN_W
    for (y in 0 until SEEN_H) {
      val r0 = ((LOOK_TOP - top + y * high / SEEN_H) / LOOK_STEP).roundToInt().coerceIn(0, LOOK_H - 1)
      val r1 = ((LOOK_TOP - top + (y + 1) * high / SEEN_H) / LOOK_STEP).roundToInt().coerceIn(r0 + 1, LOOK_H)
      for (x in 0 until SEEN_W) {
        var n = 0
        for (r in r0 until r1) for (c in x * wide until (x + 1) * wide) n += s.mask[r * LOOK_W + c]
        out[y * SEEN_W + x] = (n * 255 / ((r1 - r0) * wide)).toByte()
      }
    }
    Mats().use { mats ->
      val m = mats.add(Mat(SEEN_H, SEEN_W, CvType.CV_8UC1))
      m.put(0, 0, out)
      return encode(".png", m, null)
    }
  }

  /** The band itself, one tile at a time, and the preview made from the same tiles. */
  private fun join(
    ring: Ring, jpegs: List<ByteArray>, width: Int, rows: Int, top: Double, gain: Float, onTile: (Int, Int) -> Unit,
  ): Pair<ByteArray, List<ByteArray>> {
    val lift = ByteArray(256) { (it * gain).roundToInt().coerceIn(0, 255).toByte() }
    val open = LinkedHashMap<Int, Mat>() // full-size views in use, the oldest first
    try {
      fun image(i: Int): Mat {
        open.remove(i)?.let { open[i] = it; return it }
        while (open.size >= MAX_OPEN) open.remove(open.keys.first())?.release()
        return decode(jpegs[i], Imgcodecs.IMREAD_COLOR).also { open[i] = it }
      }
      Mats().use { mats ->
        val all = width / TILE
        val half = mats.add(Mat(rows / 2, width / 2, CvType.CV_8UC3))
        val out = ByteArray(TILE * rows * 3)
        val mask = ByteArray(TILE * rows)
        val tile = mats.add(Mat(rows, TILE, CvType.CV_8UC3))
        val tiles = ArrayList<ByteArray>(all)
        for (t in 0 until all) {
          check()
          out.fill(0)
          strips(ring, width, top, rows, t * TILE, (t + 1) * TILE, 3, ::image, out, mask)
          for (k in out.indices) out[k] = lift[out[k].toInt() and 0xFF]
          tile.put(0, 0, out)
          tiles.add(encode(".jpg", tile, TILE_QUALITY))
          val place = mats.add(half.submat(Rect(t * TILE / 2, 0, TILE / 2, rows / 2)))
          Imgproc.resize(tile, place, place.size(), 0.0, 0.0, Imgproc.INTER_AREA)
          onTile(t + 1, all)
        }
        val small = mats.add(Mat())
        val high = max(1, (rows.toDouble() * PREVIEW_W / width).roundToInt())
        Imgproc.resize(half, small, Size(PREVIEW_W.toDouble(), high.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
        return encode(".jpg", small, PREVIEW_QUALITY) to tiles
      }
    } finally {
      open.values.forEach { it.release() }
    }
  }

  /**
   * The tiles as they are, or packed again when the entry gets big: sealing it takes the phone longer than packing. That is not
   * worth losing the band for, so it is only done when there is time, unless it has to be. RoomFiles has the last word.
   */
  private fun fit(preview: ByteArray, tiles: List<ByteArray>, seenBytes: Int): List<ByteArray> {
    val size = preview.size + seenBytes + tiles.sumOf { it.size }
    if (size <= GOOD_BYTES) return tiles
    if (size <= MAX_BYTES && deadline - SystemClock.elapsedRealtime() < PACK_MS) return tiles
    return tiles.map {
      check()
      val m = decode(it, Imgcodecs.IMREAD_COLOR)
      try {
        encode(".jpg", m, TILE_QUALITY_LOW)
      } finally {
        m.release()
      }
    }
  }

  companion object {
    private const val TAG = "GlintPano"
    /** Steps reported by [finish]: matching 5, looking 1, tiles 3, done 1. */
    const val STEPS = 10

    private const val MAX_QUEUED = 2
    /** One view is kept for every so many degrees. */
    private const val BIN_DEG = 12.0
    private const val SAME_BLUR_PX = 0.5
    private const val KEEP_QUALITY = 95
    /** cos of how far up or down a view may look: 60 degrees */
    private const val MIN_LEVEL = 0.5
    private const val MIN_VIEWS = 8
    private const val MIN_TURN_DEG = 90.0
    /** Neighbours further apart than this share too little to be compared. */
    private const val MAX_GAP_DEG = 36.0

    // matching: 30 x 81 degrees of the band at half the frames' size
    private const val MATCH_W = 256
    private const val MATCH_H = 688
    private const val MATCH_STEP = 0.1171875
    private const val MATCH_TOP = 40.3125
    private const val CORNERS = 220
    private const val CORNER_QUALITY = 0.01
    private const val CORNER_APART = 12.0
    private const val LK_WINDOW = 21.0
    private const val LK_LEVELS = 3
    private const val BACK_PX = 0.7
    private const val MAX_DX = 60.0
    private const val MAX_DY = 25.0
    /** Corners must agree this well on the way up or down (0.25 degrees), and this share of them. */
    private const val SAME_DY = 2.1
    private const val MIN_AGREE = 0.7
    private const val MIN_CORNERS = 6

    // arm / distance
    private const val RHO_MIN = 0.05
    private const val RHO_MAX = 0.45
    private const val RHO_ELSE = 0.2
    private const val RHO_SEARCH = 0.6
    private const val MIN_ARM_TURN = 4.0

    private const val ANCHOR_YAW = 0.15
    private const val ANCHOR_PITCH = 0.02
    private const val MAX_FIX_DEG = 1.5
    private const val NEAR_SEAM_DEG = 9.4
    /** Seam step (90%, px of the band): over the first a plain cut, over the second discs. */
    private const val SEAM_PLAIN = 8.0
    private const val SEAM_DISCS = 20.0

    // the band
    private const val WIDTH = 8192
    private const val WIDTH_MID = 6144
    private const val WIDTH_LOW = 4096
    private val WIDTHS = intArrayOf(WIDTH, WIDTH_MID, WIDTH_LOW)
    private const val FREE_BYTES = 1_500_000_000L
    /** Never much wider than what the frames hold. */
    private const val MAX_STRETCH = 1.2
    /** Rows at most, for a band of [WIDTH]: 67.5 degrees. */
    private const val MAX_ROWS = 1536
    private const val TILE = 1024
    private const val CROSS = 0.12
    /** Columns warped at once: keeps the arrays small. */
    private const val CHUNK = 256
    private const val MAX_OPEN = 3
    private const val TILE_QUALITY = 90
    private const val TILE_QUALITY_LOW = 80
    private const val PREVIEW_W = 2048
    private const val PREVIEW_QUALITY = 80
    /** An entry may have 8 MB; the discs are the rest. */
    private const val MAX_BYTES = 7_500_000
    /** From here on the tiles are packed again, if there is this much time left. */
    private const val GOOD_BYTES = 4_000_000
    private const val PACK_MS = 1_500L

    // the small band that is made first
    private const val LOOK_W = 2048
    private const val LOOK_H = 854
    private const val LOOK_STEP = 360.0 / LOOK_W
    private const val LOOK_TOP = LOOK_H * LOOK_STEP / 2
    /** A row counts when this share of it was seen. */
    private const val MIN_ROW = 0.03
    private const val SEEN_W = 512
    private const val SEEN_H = 96
  }
}

/**
 * The sums of [RoomPano], without anything of Android. `rows` = right, up and forward of a camera, 9 numbers, in the room's
 * frame. Angles in degrees; bearings grow to the right.
 */
internal object PanoMath {
  private const val RAD = PI / 180

  /** From the sensor's device -> world matrix (row-major). The back camera looks along -z of the phone. */
  fun rows(m: FloatArray, startBearing: Double): DoubleArray {
    val c = cos(startBearing * RAD)
    val s = sin(startBearing * RAD)
    val out = DoubleArray(9)
    for (k in 0..2) {
      val sign = if (k == 2) -1 else 1
      val x = sign * m[k].toDouble()
      val y = sign * m[3 + k].toDouble()
      out[k * 3] = x * c - y * s
      out[k * 3 + 1] = x * s + y * c
      out[k * 3 + 2] = sign * m[6 + k].toDouble()
    }
    return out
  }

  fun bearing(r: DoubleArray) = atan2(r[6], r[7]) / RAD

  /** To -180..180. */
  fun wrap(d: Double): Double {
    val x = (d + 180) % 360
    return (if (x < 0) x + 360 else x) - 180
  }

  /** The camera turned [yaw] to the right around the axis and [pitch] up. */
  fun turned(r: DoubleArray, yaw: Double, pitch: Double): DoubleArray {
    val n = max(hypot(r[6], r[7]), 1e-9)
    val ax = r[7] / n
    val ay = -r[6] / n
    val cp = cos(pitch * RAD)
    val sp = sin(pitch * RAD)
    val cy = cos(yaw * RAD)
    val sy = sin(yaw * RAD)
    val out = DoubleArray(9)
    for (k in 0..2) {
      val x = r[k * 3]
      val y = r[k * 3 + 1]
      val z = r[k * 3 + 2]
      val along = (ax * x + ay * y) * (1 - cp)
      val x1 = x * cp + ay * z * sp + ax * along
      val y1 = y * cp - ax * z * sp + ay * along
      out[k * 3] = x1 * cy + y1 * sy
      out[k * 3 + 1] = -x1 * sy + y1 * cy
      out[k * 3 + 2] = z * cp + (ax * y - ay * x) * sp
    }
    return out
  }

  /** Where a ray of the camera (x right, y up, z forward) ends, as seen from the axis: rel and elevation into [out]. */
  fun axis(r: DoubleArray, rho: Double, cx: Double, cy: Double, cz: Double, out: DoubleArray) {
    val l = sqrt(cx * cx + cy * cy + cz * cz)
    val x = (cx * r[0] + cy * r[3] + cz * r[6]) / l
    val y = (cx * r[1] + cy * r[4] + cz * r[7]) / l
    val z = (cx * r[2] + cy * r[5] + cz * r[8]) / l
    val n = max(hypot(r[6], r[7]), 1e-9)
    val hx = r[6] / n
    val hy = r[7] / n
    val b = rho * (x * hx + y * hy)
    val s = -b + sqrt(b * b + 1 - rho * rho) // | rho h + s ray | = 1
    val dx = rho * hx + s * x
    val dy = rho * hy + s * y
    out[0] = atan2(dx, dy) / RAD
    out[1] = atan2(s * z, hypot(dx, dy)) / RAD
  }

  /** The other way: the direction from the axis as a ray of the camera, into [out] from [o] on. */
  fun ray(r: DoubleArray, rho: Double, rel: Double, elevation: Double, out: DoubleArray, o: Int) {
    val n = max(hypot(r[6], r[7]), 1e-9)
    val x = cos(elevation * RAD) * sin(rel * RAD) - rho * r[6] / n
    val y = cos(elevation * RAD) * cos(rel * RAD) - rho * r[7] / n
    val z = sin(elevation * RAD)
    for (k in 0..2) out[o + k] = x * r[k * 3] + y * r[k * 3 + 1] + z * r[k * 3 + 2]
  }

  /**
   * Which pixel (x, y after each other) of a w x h view, kept at [scale], belongs to each pixel of a piece of the band:
   * [cols] columns from [x0] on and [rows] rows from [top] down, [step] degrees each. Worked out at every 8th and drawn
   * straight between them: under 0.1 px off. [seen] = 1 where the view has it; returns for how many pixels that is.
   */
  fun map(
    r: DoubleArray, rho: Double, focal: Double, w: Int, h: Int, scale: Double, x0: Double, cols: Int, step: Double, top: Double, rows: Int,
    xy: FloatArray, seen: ByteArray,
  ): Int {
    val nc = (cols - 1) / GRID + 2
    val nr = (rows - 1) / GRID + 2
    val us = FloatArray(nc * nr)
    val vs = FloatArray(nc * nr)
    val d = DoubleArray(3)
    for (g in 0 until nr) for (k in 0 until nc) {
      ray(r, rho, (x0 + k * GRID + 0.5) * step, top - (g * GRID + 0.5) * step, d, 0)
      val front = d[2] >= 0.1
      us[g * nc + k] = if (front) ((w / 2.0 + focal * d[0] / d[2]) * scale - 0.5).toFloat() else Float.NaN
      vs[g * nc + k] = if (front) ((h / 2.0 - focal * d[1] / d[2]) * scale - 0.5).toFloat() else Float.NaN
    }
    val right = (w * scale - 2).toFloat()
    val low = (h * scale - 2).toFloat()
    var count = 0
    var o = 0
    for (y in 0 until rows) {
      val g = y / GRID * nc
      val f = (y % GRID) / GRID.toFloat()
      for (k in 0 until (cols - 1) / GRID + 1) {
        val a = g + k
        var u = us[a] + (us[a + nc] - us[a]) * f
        var v = vs[a] + (vs[a + nc] - vs[a]) * f
        val du = (us[a + 1] + (us[a + nc + 1] - us[a + 1]) * f - u) / GRID
        val dv = (vs[a + 1] + (vs[a + nc + 1] - vs[a + 1]) * f - v) / GRID
        for (c in k * GRID until min((k + 1) * GRID, cols)) {
          if (u > 1 && v > 1 && u < right && v < low) { // false for NaN: behind the camera
            xy[o * 2] = u
            xy[o * 2 + 1] = v
            seen[o] = 1
            count++
          } else {
            xy[o * 2] = -9f
            xy[o * 2 + 1] = -9f
            seen[o] = 0
          }
          o++
          u += du
          v += dv
        }
      }
    }
    return count
  }

  /**
   * The columns where the strips begin: the middle of every view, in order, and the first one again a whole turn later. One
   * shared list, so every column belongs to exactly one strip. [bearings] = 0 until 360, rising.
   */
  fun borders(bearings: DoubleArray, width: Int): IntArray {
    val out = IntArray(bearings.size + 1)
    for (k in bearings.indices) out[k] = (bearings[k] / 360 * width).roundToInt()
    out[bearings.size] = out[0] + width
    return out
  }

  fun median(v: DoubleArray) = share(v, 0.5)

  /** The value that [part] of all are under. NaN = there are none. */
  fun share(v: DoubleArray, part: Double): Double {
    if (v.isEmpty()) return Double.NaN
    val s = v.sortedArray()
    val at = part * (s.size - 1)
    val k = at.toInt()
    return if (k + 1 < s.size) s[k] + (s[k + 1] - s[k]) * (at - k) else s[k]
  }

  /** a x = b for the small, well-behaved systems of the ring (symmetric, heavy diagonal). Changes both. */
  fun solve(a: Array<DoubleArray>, b: DoubleArray): DoubleArray {
    val n = b.size
    for (k in 0 until n) for (i in k + 1 until n) {
      val f = a[i][k] / a[k][k]
      if (f == 0.0) continue
      for (j in k until n) a[i][j] -= f * a[k][j]
      b[i] -= f * b[k]
    }
    for (k in n - 1 downTo 0) {
      var s = b[k]
      for (j in k + 1 until n) s -= a[k][j] * b[j]
      b[k] = s / a[k][k]
    }
    return b
  }

  private const val GRID = 8
}
