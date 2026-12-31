package expo.modules.glint

import android.os.Process
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvException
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
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Random
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The sharp picture of the user's own room (docs/ROOMVIEW.md, docs/ROOM3D.md): about 45 of the torch-on frames the sweep
 * already made, at full size, joined into one band all the way round, as seen from one point, the eye.
 *
 * The phone moves on a wobbly circle round the body, so near things shift against far ones from view to view. Three steps
 * deal with that. [RoomSolve.bundle] finds where each view really stood and looked, from corners seen in two views, all the way
 * round at once. [Field] says how near things are in each direction: from those corners, and from the depth model when there is
 * one. And where two views still differ, the seam goes along the path on which one sees it least. A bad seam is never a reason
 * for having no band.
 *
 * Lengths are in "arms": the mean way from the eye to the camera is about 1. Metres only come from [DepthMath.metres].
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

  /** Free memory of the phone, for the size of the band. Asked only once the depth model has let go of its own. */
  @Volatile var freeBytes: () -> Long = { Long.MAX_VALUE }
  /** The eye above the floor, assumed: what makes metres of it. */
  @Volatile var eye = RoomPicture.EYE
  /** Dev: a folder for what the depth model said and where the views stood. */
  @Volatile var debug: File? = null

  /**
   * Where a view looked: right, up, forward (rows) in the room's own frame, x to the right of the start, y along it. And
   * where it stood ([at]), from the eye, in arms.
   */
  internal class Pose(val rows: DoubleArray, val w: Int, val h: Int, val focalPx: Double, val at: DoubleArray = PanoMath.ahead(rows)) {
    val bearing get() = PanoMath.bearing(rows)
    val tilt get() = asin(rows[8].coerceIn(-1.0, 1.0)) * 180 / PI
  }

  private class Kept(val view: Int, val pose: Pose, val jpeg: ByteArray, val blurPx: Double, val sharpness: Double)

  private class Stop(val why: String) : Exception(why)

  private val exec = Executors.newSingleThreadExecutor { r ->
    Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
      r.run()
    }, "glint-roompano")
  }
  private val queued = AtomicInteger(0)
  @Volatile private var cancelled = false
  /** The band isn't wanted, but the distances are: see [skipBand]. */
  @Volatile private var noBand = false
  @Volatile private var depth: DepthModel.Job? = null
  /** Why there are no distances: as [DepthModel.Job.why], or "views" = they did not fit each other. Null = there are. */
  @Volatile var depthWhy: String? = null
    private set

  /** The depth model can't run now because the phone is too hot: [later] then has what it needs to do it when it has cooled. */
  @Volatile var keepForLater = false
  /** Set when the band is done without distances, only because of the heat. */
  @Volatile internal var later: Later? = null
    private set

  /** A floor lap is on: [level] then gets what its photos are laid beside ([SphereBuild]). Set before [finish]. */
  @Volatile var keepLevel = false
  @Volatile internal var level: Level? = null
    private set

  /** One photo of the band: its [rows] and where it stood ([at], in arms), as the solve left them. [jpeg]: in colour and whole. */
  internal class Side(val view: Int, val rows: DoubleArray, val at: DoubleArray, val jpeg: ByteArray)

  /** The photos of the band after it is done, as they were kept for it: about 13 MB (42 of 0.3 MB), only in memory. */
  internal class Level(val sides: List<Side>) {
    /** metres of an arm: from the size of the room where the depth model knew it, else the usual one */
    @Volatile var arm = ARM_M
      private set

    internal fun sized(s: DepthMath.Size) { if (s.by == "floor") arm = s.unit }
  }

  /** The sensor's pose of every view, also of those not kept: a find can be in any of them. */
  private val poses = ConcurrentHashMap<Int, Pose>()
  private val lateOnly = AtomicInteger(0)
  private val dropped = AtomicInteger(0)

  // ---- worker thread only
  private val bins = HashMap<Int, Kept>()
  private val tilts = ArrayList<Double>()
  private var broken = false

  /** What [direction] needs, once the band is done: how each kept view was turned and where it stood, and how near things are. */
  private class Placed(val field: Field, val views: IntArray, val bearings: DoubleArray, val turns: List<DoubleArray>, val at: List<DoubleArray>)
  @Volatile private var placed: Placed? = null

  /** A find: where [view] has it, and the other views the detector saw it in, px. */
  class Mark(val id: Int, val view: Int, val px: Double, val py: Double, val at: Map<Int, DoubleArray>) {
    /** all views that have it, [view] too */
    val sights get() = at + (view to doubleArrayOf(px, py))
  }

  /** What [place] is wanted for. Set before [finish]. */
  @Volatile var marks: List<Mark> = emptyList()
  private val spots = ConcurrentHashMap<Int, DoubleArray>()

  /** Views that are not looked at yet. */
  val waiting get() = queued.get()

  /** From the camera thread; returns at once and never throws. [Shot.nv21] is upright and is only read. */
  fun offer(s: Shot, startBearing: Double) {
    if (cancelled) return
    if (poses.isEmpty()) { RoomLater.drop(); RoomFloor.drop() } // a new sweep: the phone is for that one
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

  /**
   * The turn is over and the finds are handed over: the depth model gets the views that were kept. [finish] then waits for it. It
   * never holds up a band for longer than the job's own limit.
   */
  internal fun startDepth(job: DepthModel.Job) {
    depth = job
    if (noBand) job.hurry()
    try {
      exec.execute {
        if (cancelled || broken) job.cancel() else {
          job.start(bins.values.sortedBy { (it.pose.bearing + 360) % 360 }
            .map { DepthModel.Shot(it.view, it.pose.bearing, it.jpeg, it.pose.w, it.pose.h, it.pose.focalPx) })
        }
      }
    } catch (e: Exception) { // stopped in the meantime
      job.cancel()
    }
  }

  /**
   * Nobody waits for the picture any more. The band is left out; where to go next still comes, from the views the depth model
   * has or gets in a moment.
   */
  fun skipBand() {
    noBand = true
    depth?.hurry()
  }

  /** Nothing of it is wanted. */
  fun cancel() {
    cancelled = true
    depth?.cancel()
    exec.shutdownNow().forEach { (it as? Future<*>)?.cancel(false) } // [finish] must not wait for what never starts
  }

  /** The depth model is at work for this one. */
  val deep get() = depth != null

  /** The steps [finish] will report: more when the depth model works too. */
  val steps get() = STEPS + if (depth != null) DEPTH_STEPS else 0

  /**
   * Joins the band. Blocks until it is done: at most [bandMs], after the depth model has finished or its time is up (asked then). Call it off
   * the camera and main threads, after the detector has finished. [onStep] gets the steps done, up to [steps]. [onPlan] gets the
   * layout (docs/ROOM3D.md 4.2) once, as soon as the distances are there, also when no band comes of it; null = there is none.
   * Null = discs only.
   */
  fun finish(bandMs: () -> Long, onStep: (Int) -> Unit, onPlan: (Map<String, Any?>?) -> Unit): Result? {
    deadline = SystemClock.elapsedRealtime() + bandMs() + (depth?.leftMs() ?: 0L)
    val f = try {
      exec.submit(Callable { build(bandMs, onStep, onPlan) })
    } catch (e: Exception) {
      return null
    }
    exec.shutdown()
    return try {
      var r: Result? = null
      while (true) { // the worker moves the end once the depth model is done, sooner or later than its limit
        val left = deadline - SystemClock.elapsedRealtime()
        try {
          r = f.get(max(1L, left), TimeUnit.MILLISECONDS)
          break
        } catch (e: TimeoutException) {
          if (SystemClock.elapsedRealtime() >= deadline) throw e
        }
      }
      r
    } catch (e: Exception) {
      val c = e.cause ?: e
      Log.i(TAG, "no band: ${(c as? Stop)?.why ?: c.javaClass.simpleName}")
      cancel() // the worker lets go of everything at its next step
      placed = null
      null
    }
  }

  /** Where pixel (px, py) of [view] is seen from the eye: degrees from the start and above the horizon. Null = not known. */
  fun direction(view: Int, px: Double, py: Double): DoubleArray? {
    val p = placed ?: return null
    if (cancelled) return null
    val pose = poses[view] ?: return null
    // The view itself, or what was put right in the kept view next to it.
    var k = p.views.indexOf(view)
    var aside = 0.0
    if (k < 0) {
      val b = pose.bearing
      k = p.bearings.indices.minByOrNull { abs(PanoMath.wrap(p.bearings[it] - b)) } ?: return null
      aside = PanoMath.wrap(b - p.bearings[k])
    }
    val rows = PanoMath.times(pose.rows, p.turns[k])
    val out = DoubleArray(2)
    PanoMath.axis(
      rows, PanoMath.round(p.at[k], aside), p.field,
      (px + 0.5 - pose.w / 2.0) / pose.focalPx, -(py + 0.5 - pose.h / 2.0) / pose.focalPx, 1.0, out,
    )
    return out
  }

  /** Where the band shows the find: degrees from the start and above the horizon. Null = not known. */
  fun place(m: Mark): DoubleArray? = if (cancelled) null else spots[m.id] ?: direction(m.view, m.px, m.py)

  // ---------------------------------------------------------------- worker: during the turn

  private fun keep(s: Shot, pose: Pose) {
    if (hypot(pose.rows[6], pose.rows[7]) < MIN_LEVEL) return // looks far up or down: no part of the band
    tilts.add(pose.tilt)
    val usual = tilts.sorted()[tilts.size / 2]
    val bin = floor((pose.bearing + 360) % 360 / BIN_DEG).toInt()
    val blur = s.gyroSpeed * s.exposureNs * 1e-9 * s.focalPx
    val old = bins[bin]
    if (old != null) {
      // A look at the floor on the way leaves the band without its upper part there, so a view held as usual comes first.
      val odd = abs(pose.tilt - usual) > ODD_TILT_DEG
      val wasOdd = abs(old.pose.tilt - usual) > ODD_TILT_DEG
      val better = if (odd != wasOdd) wasOdd
        else if (abs(blur - old.blurPx) <= SAME_BLUR_PX) s.sharpness > old.sharpness else blur < old.blurPx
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

  @Volatile private var deadline = Long.MAX_VALUE
  /** The layout is given, or there is none: nothing but the band is left to do. */
  private var planned = false

  private fun check() {
    if (cancelled) throw Stop("cancelled")
    if (noBand && planned) throw Stop("not wanted")
    if (SystemClock.elapsedRealtime() > deadline) throw Stop("out of time")
  }

  private fun build(bandMs: () -> Long, onStep: (Int) -> Unit, onPlan: (Map<String, Any?>?) -> Unit): Result {
    // the sweep is over and the user is waiting
    Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT)
    val job = depth
    planned = job == null
    var clock = SystemClock.elapsedRealtime()
    val ms = JSONObject()
    fun lap(name: String) {
      val now = SystemClock.elapsedRealtime()
      ms.put(name, now - clock)
      clock = now
    }
    var mine = 0
    fun step(k: Int) {
      mine = k
      if (!cancelled) onStep(k + if (job == null) 0 else (DEPTH_STEPS * job.share()).toInt())
    }

    if (broken) throw Stop("memory")
    val views = bins.values.sortedBy { (it.pose.bearing + 360) % 360 }
    bins.clear()
    val gaps = DoubleArray(views.size) {
      val next = views[(it + 1) % views.size].pose.bearing - views[it].pose.bearing
      (next % 360 + 360) % 360
    }
    val turned = gaps.filter { it <= MAX_GAP_DEG }.sum()
    // Too little for a band. A short look at one corner still says how far that corner is.
    val short = if (views.size < MIN_VIEWS) "views ${views.size}" else if (turned < MIN_TURN_DEG) "turned ${turned.roundToInt()}" else null
    if (short != null && (job == null || views.size < DEPTH_VIEWS)) throw Stop(short)
    GlintPipeline.ensureOpenCv()

    Mats().use { small ->
      val halves = views.map { check(); small.add(decode(it.jpeg, Imgcodecs.IMREAD_REDUCED_GRAYSCALE_2)) }
      // the inside view draws from them whole and in colour. Not packed again: that would cost time and drawing
      val sides = if (keepLevel) views.map { it.jpeg } else null
      lap("read")
      val pairs = ArrayList<RoomSolve.Pair>()
      for (i in views.indices) {
        check()
        val j = (i + 1) % views.size
        if (gaps[i] <= MAX_GAP_DEG) pairs.add(match(i, j, gaps[i], views[i].pose, views[j].pose, halves[i], halves[j]))
        step(1 + 4 * (i + 1) / views.size)
      }
      lap("match")

      val solved = RoomSolve.bundle(pairs, views.map { it.pose.rows }, IntArray(views.size) { views[it].view })
      val poses = views.indices.map { k -> views[k].pose.let { Pose(solved.rows[k], it.w, it.h, it.focalPx, solved.at[k]) } }
      val sparse = RoomSolve.field(solved.points, null)
      val ids = views.map { it.view }
      lap("solve")

      // How near things are: the depth model knows it everywhere, the corners know it well where there are some.
      val far = if (job == null) null else {
        val said = job.await { step(mine) }
        deadline = SystemClock.elapsedRealtime() + bandMs()
        lap("depth")
        check()
        val f = if (said == null) null else runCatching { distances(said, ids, poses, solved.points) to said }.getOrElse {
          Log.w(TAG, "depth not used: ${(it as? Stop)?.why ?: it.javaClass.simpleName}")
          null
        }
        depthWhy = if (f != null) null else if (said == null || job.why == "hot") job.why ?: "failed" else "views"
        // At once: the band takes a few seconds more, and may not come at all.
        val plan = f?.let { (far, from) -> runCatching { layout(far, from, ids, poses) }.getOrNull() }
        if (!cancelled) onPlan(plan)
        planned = true
        lap("merge")
        check()
        f?.first
      }
      if (short != null) throw Stop(short)
      val field = far?.let { nearer(it, sparse, solved.points) } ?: sparse
      debug?.let { d -> runCatching { File(d, "poses.json").writeText(told(views, poses, field)) } }

      val focal = views.minOf { it.pose.focalPx }
      val rho = PanoMath.median(DoubleArray(field.q.size) { field.q[it].toDouble() }).coerceIn(RHO_MIN, RHO_MAX)
      val frames = focal * PI / 180 / (1 - rho) // px a degree the frames have, seen from the eye
      val wish = if (lowMemory) WIDTH_LOW else if (freeBytes() < FREE_BYTES) WIDTH_MID else WIDTH
      val width = WIDTHS.firstOrNull { it <= wish && it <= MAX_STRETCH * 360 * frames } ?: WIDTHS.last()
      val steps = seams(pairs, poses, field, width / 360.0)
      val order = views.indices.sortedBy { (poses[it].bearing + 360) % 360 } // two close views can have changed places
      val ring = Ring(order.map { poses[it] }, field, paths(order.map { poses[it] }, field, order.map { halves[it] }))
      val visible = ring.seams.flatMap { s -> s.differ.map { it.toDouble() } }.toDoubleArray()
      lap("paths")

      // A small grey band first: which rows were seen, and how bright the whole picture is.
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
        .put("turned", turned.roundToInt()).put("corners", JSONArray(pairs.map { it.n })).put("rms", round2(solved.rms))
        .put("seam", round2(PanoMath.share(steps, 0.5))).put("seam90", round2(PanoMath.share(steps, 0.9)))
        // what is left to see along the seams, in grey levels of 255
        .put("differ", round2(PanoMath.share(visible, 0.5))).put("differ90", round2(PanoMath.share(visible, 0.9)))
        .put("differ99", round2(PanoMath.share(visible, 0.99)))
        .put("rho", round2(rho)).put("blur", round2(views.sumOf { it.blurPx } / views.size))
        .put("focal", focal.roundToInt()).put("gain", round2(gain.toDouble()))
        .put("bytes", preview.size + seen.size + packed.sumOf { it.size }).put("kept", views.sumOf { it.jpeg.size })
        .put("w", width).put("h", rows).put("top", round2(top))
      if (sides != null) level = Level(views.indices.map { Side(views[it].view, poses[it].rows, poses[it].at, sides[it]) }).also { l -> far?.size?.let { l.sized(it) } }
      if (sides != null) log.put("level", sides.sumOf { it.size })
      if (job != null) log.put("depth", job.told())
      if (far != null) {
        log.put("sign", round2(far.sign)).put("overlap", round2(far.overlap)).put("unit", round2(far.size.unit)).put("by", far.size.by)
          .put("ceil", round2((far.size.ceil ?: Double.NaN) * far.size.unit)).put("known", round2(far.cells.count { it > 0 } / far.cells.size.toDouble()))
      }
      check()
      placed = Placed(
        field, IntArray(views.size) { views[it].view }, DoubleArray(views.size) { views[it].pose.bearing },
        views.indices.map { PanoMath.between(views[it].pose.rows, poses[it].rows) }, poses.map { it.at },
      )
      if (marks.isNotEmpty()) log.put("marks", settle(ring, order, views))
      lap("marks")
      Log.i(TAG, log.toString())
      if (far == null && (job == null && keepForLater || job != null && depthWhy == "hot")) {
        val shots = views.map { DepthModel.Shot(it.view, it.pose.bearing, it.jpeg, it.pose.w, it.pose.h, it.pose.focalPx) }
        later = runCatching { Later(DepthModel.wanted(shots), ids, poses, solved.points, top, high) }.getOrNull()
      }
      step(STEPS)
      val source = PanoSource(
        width, rows, top.toFloat(), high.toFloat(), min(frames, width / 360.0).toFloat(), preview, seen, packed, far?.let { map(it, top, high) },
      )
      return Result(source, views.size, rho, log)
    }
  }

  /**
   * Puts each mark where the band shows the thing: in the view that the band is made of there ([RoomPlace] says why). What the
   * detector saw in that view counts, unless it lies so far off that it was something else; if it saw nothing, the thing is
   * looked for. Whatever goes wrong, [place] still has the direction from the find's own view.
   */
  private fun settle(ring: Ring, order: List<Int>, views: List<Kept>): JSONObject {
    val until = min(SystemClock.elapsedRealtime() + MARKS_MS, deadline - 1000)
    val index = HashMap<Int, Int>().also { m -> order.forEachIndexed { i, k -> m[views[k].view] = i } }
    var seen = 0
    var matched = 0
    var not = 0
    val open = LinkedHashMap<Int, Mat>()
    fun image(i: Int): Mat {
      open.remove(i)?.let { open[i] = it; return it }
      while (open.size >= MAX_OPEN) open.remove(open.keys.first())?.release()
      return decode(views[order[i]].jpeg, Imgcodecs.IMREAD_GRAYSCALE).also { open[i] = it }
    }
    try {
      for (m in marks) {
        if (cancelled || SystemClock.elapsedRealtime() > until) break
        try {
          var at = direction(m.view, m.px, m.py) ?: continue
          val sights = (m.at + (m.view to doubleArrayOf(m.px, m.py))).mapNotNull { (view, xy) ->
            val i = index[view] ?: return@mapNotNull null
            val p = ring.poses[i]
            if (xy[0] < MARK_EDGE || xy[1] < MARK_EDGE || xy[0] > p.w - MARK_EDGE || xy[1] > p.h - MARK_EDGE) null else i to xy
          }.toMap()
          val tried = HashSet<Int>()
          for (round in 0 until MARK_ROUNDS) {
            val o = shownBy(ring, at[0], at[1])
            if (views[order[o]].view == m.view || !tried.add(o)) break
            val p = ring.poses[o]
            fun put(x: Double, y: Double) = DoubleArray(2).also {
              PanoMath.axis(p.rows, p.at, ring.field, (x + 0.5 - p.w / 2.0) / p.focalPx, -(y + 0.5 - p.h / 2.0) / p.focalPx, 1.0, it)
            }
            val known = sights[o]?.let { put(it[0], it[1]) }
            if (known != null && hypot(PanoMath.wrap(known[0] - at[0]), known[1] - at[1]) < MARK_SAME_DEG) {
              at = known
              seen++
              continue
            }
            val c = DoubleArray(3)
            PanoMath.ray(p.rows, p.at, ring.field.at(at[0], at[1]).toDouble(), at[0], at[1], c, 0)
            val from = sights.filterKeys { it != o }.entries.sortedBy { abs(PanoMath.wrap(ring.poses[it.key].bearing - p.bearing)) }.take(2)
            val got = if (c[2] < 0.1 || from.isEmpty()) null else RoomPlace.find(
              from.map { (i, xy) -> RoomPlace.Seen(image(i), xy[0], xy[1]) }, image(o),
              p.w / 2.0 + p.focalPx * c[0] / c[2] - 0.5, p.h / 2.0 - p.focalPx * c[1] / c[2] - 0.5,
            )
            if (got == null) { not++; break }
            at = put(got[0], got[1])
            matched++
          }
          spots[m.id] = at
        } catch (e: Exception) {
          Log.w(TAG, "mark ${m.id} stays: ${e.javaClass.simpleName}")
        }
      }
    } finally {
      open.values.forEach { it.release() }
    }
    return JSONObject().put("of", marks.size).put("seen", seen).put("matched", matched).put("not", not)
  }

  /** Which view of [ring] the band shows in this direction: the one that [strips] gives more than half there. */
  private fun shownBy(ring: Ring, rel: Double, elevation: Double): Int {
    val n = ring.poses.size
    fun turn(k: Int) = (ring.poses[k].bearing + 360) % 360
    val r = (rel % 360 + 360) % 360
    val i = (0 until n).lastOrNull { turn(it) <= r } ?: (n - 1)
    val j = (i + 1) % n
    val wide = ((turn(j) - turn(i)) % 360 + 360) % 360
    val along = ((r - turn(i)) % 360 + 360) % 360
    val t = ((PATH_TOP - elevation) / PATH_STEP - 0.5).coerceIn(0.0, PATH_H - 1.0)
    val a = min(t.toInt(), PATH_H - 2)
    val seam = ring.seams[i].at
    val at = seam[a] + (seam[a + 1] - seam[a]) * (t - a)
    val first = wide <= 0 || along / wide < at
    fun has(k: Int): Boolean {
      val p = ring.poses[k]
      val c = DoubleArray(3)
      PanoMath.ray(p.rows, p.at, ring.field.at(rel, elevation).toDouble(), rel, elevation, c, 0)
      return c[2] >= 0.1 && abs(c[0] / c[2]) * p.focalPx < p.w / 2.0 - 2 && abs(c[1] / c[2]) * p.focalPx < p.h / 2.0 - 2
    }
    val k = if (first) i else j
    val other = if (first) j else i
    return if (!has(k) && has(other)) other else k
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

  // ---- depth

  /** What came of [Later]. */
  internal class Shape(val depth: RoomDepth, /** as onPlan of [finish] */ val layout: Map<String, Any?>?)

  /**
   * Everything the distances need, after the sweep: about 11 views (a few MB) with where they stood and the corners. Only in memory.
   * The band stays as it is; the map that comes of it is in the band's own directions ([top], [high]).
   */
  internal inner class Later(
    private val shots: List<DepthModel.Shot>, private val ids: List<Int>, private val at: List<Pose>, private val points: RoomSolve.Points,
    private val top: Double, private val high: Double,
  ) {
    /** Why [measure] gave nothing: as [depthWhy], or "cancelled" when the job was stopped from outside. */
    @Volatile var why: String? = null
      private set

    /** Blocks. [onTick] about four times a second while the model is at work: it may cancel the job. */
    fun measure(job: DepthModel.Job, onTick: () -> Unit): Shape? {
      why = null
      job.start(shots)
      val said = job.await(onTick)
      if (said == null) { why = job.why ?: "failed"; return null }
      deadline = SystemClock.elapsedRealtime() + LATER_MS
      return try {
        val far = distances(said, ids, at, points)
        level?.sized(far.size)
        Log.i(TAG, "later: ${job.told().put("overlap", round2(far.overlap)).put("unit", round2(far.size.unit)).put("by", far.size.by)}")
        Shape(map(far, top, high), runCatching { layout(far, said, ids, at) }.getOrNull())
      } catch (e: Throwable) { // incl. OutOfMemoryError
        Log.w(TAG, "later: not used: ${(e as? Stop)?.why ?: e.javaClass.simpleName}")
        why = "views"
        null
      }
    }

    /** How far it is where the band has something in this direction. */
    fun metres(d: RoomDepth, rel: Double, elevation: Double) = d.metres(rel, elevation, top, high)
  }

  /** Distances from the eye in arms, [DepthMath.MAP_W] x [FAR_ROWS] cells from [FAR_TOP] down. 0 = not known. */
  private class Far(val cells: FloatArray, val size: DepthMath.Size, val sign: Double, val overlap: Double)

  private fun distances(said: List<DepthModel.Seen>, ids: List<Int>, poses: List<Pose>, points: RoomSolve.Points): Far {
    fun taken(inverse: Boolean) = said.mapNotNull { s ->
      val k = ids.indexOf(s.view)
      if (k < 0) return@mapNotNull null
      val z = if (!inverse) s.z else { val m = DepthMath.medianOf(s.z).toFloat(); FloatArray(s.z.size) { m * m / max(s.z[it], 0.02f * m) } }
      DepthMath.View(poses[k].rows, poses[k].at, s.fx, s.fy, s.w, s.h, z)
    }
    debug?.let { d ->
      for (s in said) runCatching {
        val b = ByteBuffer.allocate(s.z.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        b.asFloatBuffer().put(s.z)
        File(d, "depth_v${s.view}_${s.w}x${s.h}.f32").writeBytes(b.array())
      }
    }
    var list = taken(false)
    // The model says depth, not its inverse: far = large. The corners know better, should that ever be wrong.
    val sign = DepthMath.sign(list, points)
    if (sign < -SURE_SIGN) list = taken(true)
    check()
    val fit = DepthMath.fit(list, points)
    if (!(fit.overlap < MAX_OVERLAP)) throw Stop("views differ by ${round2(fit.overlap)}") // NaN: most don't fit at all
    check()
    val cells = DepthMath.merge(list, fit, FAR_TOP, FAR_HIGH, DepthMath.MAP_W, FAR_ROWS)
    if (cells.count { it > 0 } < cells.size / 8) throw Stop("little depth")
    val arm = poses.sumOf { hypot(it.at[0], it.at[1]) } / poses.size
    return Far(cells, DepthMath.metres(cells, DepthMath.MAP_W, FAR_ROWS, FAR_TOP, FAR_HIGH, arm, eye), sign, fit.overlap)
  }

  /** The model's shapes, put right in the large by the corners: the band needs an exact shift more than a nice surface. */
  private fun nearer(f: Far, sparse: Field, points: RoomSolve.Points): Field {
    val w = DepthMath.MAP_W
    val side = 20
    val q = FloatArray(w * FAR_ROWS) { k ->
      if (f.cells[k] > 0) 1 / f.cells[k] else sparse.at((k % w + 0.5) * 360 / w, FAR_TOP - (k / w + 0.5) * FAR_HIGH / FAR_ROWS).toFloat()
    }
    Mats().use { mats -> // a little softer, all the way round
      val wide = w + 2 * side
      val m = mats.add(Mat(FAR_ROWS, wide, CvType.CV_32FC1))
      val a = FloatArray(FAR_ROWS * wide) { k -> q[k / wide * w + Math.floorMod(k % wide - side, w)] }
      m.put(0, 0, a)
      Imgproc.GaussianBlur(m, m, Size(0.0, 0.0), FAR_SOFT)
      m.get(0, 0, a)
      for (k in q.indices) q[k] = a[k / w * wide + k % w + side]
    }
    val soft = Field(w, FAR_ROWS, FAR_TOP, FAR_HIGH, q)
    val right = RoomSolve.field(points, soft)
    return Field(w, FAR_ROWS, FAR_TOP, FAR_HIGH, FloatArray(q.size) { k ->
      q[k] * right.at((k % w + 0.5) * 360 / w, FAR_TOP - (k / w + 0.5) * FAR_HIGH / FAR_ROWS).toFloat()
    })
  }

  /** The distance map in the frame of the band. */
  private fun map(f: Far, top: Double, high: Double): RoomDepth {
    val w = DepthMath.MAP_W
    val h = max(1, (high / 360 * w).roundToInt())
    val mm = DepthMath.millimetres(f.cells, f.size.unit)
    val out = ShortArray(w * h)
    for (r in 0 until h) {
      val from = floor((FAR_TOP - (top - (r + 0.5) * high / h)) / FAR_HIGH * FAR_ROWS).toInt()
      if (from in 0 until FAR_ROWS) System.arraycopy(mm, from * w, out, r * w, w)
    }
    val slices = slices(f)
    return RoomDepth(
      w, h, out, -eye.toFloat(), f.size.ceil?.let { (it * f.size.unit).toFloat() }, eye.toFloat(), f.size.by,
      slices.indices.filter { slices[it].open }.toIntArray(),
    )
  }

  private fun slices(f: Far) =
    DepthMath.slices(f.cells, DepthMath.MAP_W, FAR_ROWS, FAR_TOP, FAR_HIGH, f.size.unit, eye, f.size.ceil?.let { it * f.size.unit })

  /**
   * RoomLayout for JS: 72 slices clockwise from the start of this sweep. `sure` = the floor was found, so the size is known; else it
   * comes from how far people usually hold a phone, which can be off by half: nothing in metres is then worth saying.
   */
  private fun layout(f: Far, said: List<DepthModel.Seen>, ids: List<Int>, poses: List<Pose>): Map<String, Any?> {
    val slices = slices(f)
    val shares = shares(f, said, ids, poses, slices.size)
    fun known(v: Double) = if (v.isNaN()) null else Math.round(v * 100) / 100.0
    return mapOf(
      "floor" to -eye, "ceiling" to f.size.ceil?.let { known(it * f.size.unit) }, "sure" to (f.size.by == "floor"),
      "slices" to slices.mapIndexed { k, x ->
        val seen = shares[k]
        // a direction nobody turned to, or the depth model never got to: what the map has there was only filled in from its sides
        if (seen < 0.05) mapOf("wall" to null, "hidden" to 0.0, "behind" to null, "seen" to 0.0)
        else mapOf("wall" to known(x.wall), "hidden" to (known(x.hidden) ?: 0.0), "behind" to known(x.behind), "seen" to known(seen))
      },
    )
  }

  /** The part of each slice that is in a view the depth model saw, of the heights that such a view reaches. */
  private fun shares(f: Far, said: List<DepthModel.Seen>, ids: List<Int>, poses: List<Pose>, n: Int): DoubleArray {
    val from = said.mapNotNull { s -> ids.indexOf(s.view).takeIf { it >= 0 }?.let { poses[it] to s } }
    val rows = FAR_ROWS / SHARE_STEP
    val hit = Array(rows) { BooleanArray(n * SHARE_COLUMNS) }
    val ray = DoubleArray(3)
    for (r in 0 until rows) for (c in 0 until n * SHARE_COLUMNS) {
      val rel = (c + 0.5) * 360 / (n * SHARE_COLUMNS)
      val row = r * SHARE_STEP + SHARE_STEP / 2
      val el = FAR_TOP - (row + 0.5) * FAR_HIGH / FAR_ROWS
      val d = f.cells[row * DepthMath.MAP_W + (rel / 360 * DepthMath.MAP_W).toInt()].toDouble().let { if (it > 0) it else 1 / RoomSolve.NEAR_USUAL }
      ray[0] = sin(rel * PI / 180) * cos(el * PI / 180) * d
      ray[1] = cos(rel * PI / 180) * cos(el * PI / 180) * d
      ray[2] = sin(el * PI / 180) * d
      hit[r][c] = from.any { (p, s) ->
        val x = ray[0] - p.at[0]
        val y = ray[1] - p.at[1]
        val z = ray[2] - p.at[2]
        val ahead = x * p.rows[6] + y * p.rows[7] + z * p.rows[8]
        ahead > 0.05 && abs(x * p.rows[0] + y * p.rows[1] + z * p.rows[2]) * s.fx < ahead * s.w / 2 &&
          abs(x * p.rows[3] + y * p.rows[4] + z * p.rows[5]) * s.fy < ahead * s.h / 2
      }
    }
    val used = hit.filter { line -> line.any { it } }
    return DoubleArray(n) { k ->
      if (used.isEmpty()) 0.0 else used.sumOf { line -> (k * SHARE_COLUMNS until (k + 1) * SHARE_COLUMNS).count { line[it] } } / (used.size * SHARE_COLUMNS).toDouble()
    }
  }

  /** Dev: where the views stood and looked, to go on with it on a computer. */
  private fun told(views: List<Kept>, poses: List<Pose>, field: Field): String {
    fun list(a: DoubleArray) = JSONArray().also { j -> a.forEach { j.put(it) } }
    val out = JSONArray()
    for (k in views.indices) out.put(JSONObject().put("view", views[k].view).put("sensor", list(views[k].pose.rows)).put("rows", list(poses[k].rows)).put("at", list(poses[k].at)))
    return JSONObject().put("views", out).put("near", JSONObject().put("w", field.w).put("h", field.h).put("top", field.top).put("high", field.high)).toString()
  }

  // ---- neighbours

  /** Corners of view [i] found again in view [j], both warped to the same piece of the band at half size. */
  private fun match(i: Int, j: Int, turn: Double, a: Pose, b: Pose, imgA: Mat, imgB: Mat): RoomSolve.Pair {
    val from = (a.bearing + turn / 2) / MATCH_STEP - MATCH_W / 2.0 // columns; needn't be whole here
    val top = MATCH_TOP + (a.tilt + b.tilt) / 2
    val none = RoomSolve.Pair(i, j, DoubleArray(0), DoubleArray(0))
    val same = Field.same(RHO_ELSE)
    Mats().use { mats ->
      val seenA = ByteArray(MATCH_W * MATCH_H)
      val seenB = ByteArray(MATCH_W * MATCH_H)
      fun piece(p: Pose, img: Mat, seen: ByteArray): Mat {
        val xy = FloatArray(MATCH_W * MATCH_H * 2)
        PanoMath.map(p.rows, p.at, same, p.focalPx, p.w, p.h, img.cols().toDouble() / p.w, from, MATCH_W, MATCH_STEP, top, MATCH_H, xy, seen)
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
      val ia = ByteArray(MATCH_W * MATCH_H).also { pa.get(0, 0, it) }
      val ib = ByteArray(MATCH_W * MATCH_H).also { pb.get(0, 0, it) }
      val all = p.indices.filter {
        s1[it].toInt() != 0 && s2[it].toInt() != 0 && hypot(p[it].x - r[it].x, p[it].y - r[it].y) < BACK_PX &&
          abs(q[it].x - p[it].x) < MAX_DX && abs(q[it].y - p[it].y) < MAX_DY && alike(ia, p[it], ib, q[it]) > ALIKE
      }
      val ra = DoubleArray(all.size * 3)
      val rb = DoubleArray(all.size * 3)
      all.forEachIndexed { k, c ->
        PanoMath.ray(a.rows, a.at, RHO_ELSE, (from + p[c].x + 0.5) * MATCH_STEP, top - (p[c].y + 0.5) * MATCH_STEP, ra, k * 3)
        PanoMath.ray(b.rows, b.at, RHO_ELSE, (from + q[c].x + 0.5) * MATCH_STEP, top - (q[c].y + 0.5) * MATCH_STEP, rb, k * 3)
      }
      val good = straight(all, p, q).ifEmpty { moved(ra, rb, mats) }
      if (good.isEmpty()) return none
      fun of(v: DoubleArray) = DoubleArray(good.size * 3) { v[good[it / 3] * 3 + it % 3] }
      return RoomSolve.Pair(i, j, of(ra), of(rb))
    }
  }

  /**
   * Like [straight], for a view that stood quite somewhere else, as the last one of the turn may beside the first: the rays
   * [a] and [b] must fit one move of the camera. It lets a wrong corner through more easily, so it is only the second try.
   */
  private fun moved(a: DoubleArray, b: DoubleArray, mats: Mats): List<Int> {
    val n = a.size / 3
    if (n < MIN_MOVED) return emptyList()
    fun flat(v: DoubleArray) = mats.add(MatOfPoint2f(*Array(n) { Point(v[it * 3] / v[it * 3 + 2], v[it * 3 + 1] / v[it * 3 + 2]) }))
    val ok = mats.add(Mat())
    val e = try {
      mats.add(Calib3d.findEssentialMat(flat(a), flat(b), mats.add(Mat.eye(3, 3, CvType.CV_64F)), Calib3d.RANSAC, 0.999, SAME_RAY, MOVED_TRIES, ok))
    } catch (e: CvException) { // corners it can't work with: this pair then has none
      return emptyList()
    }
    if (e.rows() != 3 || ok.total() != n.toLong()) return emptyList()
    val said = ByteArray(n).also { ok.get(0, 0, it) }
    val good = (0 until n).filter { said[it].toInt() != 0 }
    return if (good.size < max(MIN_MOVED.toDouble(), n * MIN_AGREE)) emptyList() else good
  }

  /** How alike two small pieces are, -1..1. On a bare wall there is only noise, which can be followed too, but is never alike. */
  private fun alike(a: ByteArray, p: Point, b: ByteArray, q: Point): Double {
    val x = floor(p.x + 0.5).toInt()
    val y = floor(p.y + 0.5).toInt()
    val u = floor(q.x + 0.5).toInt()
    val v = floor(q.y + 0.5).toInt()
    val r = ALIKE_HALF
    if (min(x, u) < r || min(y, v) < r || max(x, u) >= MATCH_W - r || max(y, v) >= MATCH_H - r) return -1.0
    var sa = 0.0
    var sb = 0.0
    var aa = 0.0
    var bb = 0.0
    var ab = 0.0
    for (j in -r..r) for (i in -r..r) {
      val m = (a[(y + j) * MATCH_W + x + i].toInt() and 0xFF).toDouble()
      val n = (b[(v + j) * MATCH_W + u + i].toInt() and 0xFF).toDouble()
      sa += m; sb += n; aa += m * m; bb += n * n; ab += m * n
    }
    val all = (2 * r + 1) * (2 * r + 1)
    return (ab - sa * sb / all) / sqrt(max((aa - sa * sa / all) * (bb - sb * sb / all), 1e-9))
  }

  /**
   * Which of [all] really are the same corner, as places in it. Near things move more to the side than far ones, and a wrong tilt or roll
   * moves them up or down, but always smoothly: a plane goes through most of them. On a plain wall "corners" are noise and go
   * anywhere: nothing is left then.
   */
  private fun straight(all: List<Int>, p: Array<Point>, q: Array<Point>): List<Int> {
    if (all.size < MIN_SAME) return emptyList()
    val f = Array(all.size) { k -> val c = all[k]; doubleArrayOf(1.0, (q[c].x - p[c].x) / 30, (p[c].x - MATCH_W / 2.0) / 128, (p[c].y - MATCH_H / 2.0) / 344) }
    val up = DoubleArray(all.size) { q[all[it]].y - p[all[it]].y }
    val dice = Random(1)
    var best = emptyList<Int>()
    repeat(TRIES) {
      val four = LinkedHashSet<Int>()
      while (four.size < 4) four.add(dice.nextInt(all.size))
      val x = PanoMath.solve4(four.map { f[it] }, four.map { up[it] }) ?: return@repeat
      if (abs(x[1]) > 15 || abs(x[2]) > 12 || abs(x[3]) > 25) return@repeat // no hand does that
      val fits = f.indices.filter { k -> abs(x[0] + x[1] * f[k][1] + x[2] * f[k][2] + x[3] * f[k][3] - up[k]) < SAME_DY }
      if (fits.size > best.size) best = fits
    }
    return if (best.size < max(MIN_SAME.toDouble(), all.size * MIN_AGREE)) emptyList() else best
  }

  /** The steps that are left near the seams, in px of the band. */
  private fun seams(pairs: List<RoomSolve.Pair>, poses: List<Pose>, field: Field, ppd: Double): DoubleArray {
    val out = ArrayList<Double>()
    val p = DoubleArray(2)
    val q = DoubleArray(2)
    for (m in pairs) {
      val a = poses[m.i]
      val b = poses[m.j]
      val seam = a.bearing + PanoMath.wrap(b.bearing - a.bearing) / 2
      for (k in 0 until m.n) {
        PanoMath.axis(a.rows, a.at, field, m.a[k * 3], m.a[k * 3 + 1], m.a[k * 3 + 2], p)
        if (abs(PanoMath.wrap(p[0] - seam)) >= NEAR_SEAM_DEG) continue
        PanoMath.axis(b.rows, b.at, field, m.b[k * 3], m.b[k * 3 + 1], m.b[k * 3 + 2], q)
        out.add(hypot(PanoMath.wrap(q[0] - p[0]), q[1] - p[1]) * ppd)
      }
    }
    return out.toDoubleArray()
  }

  // ---- strips

  /** Where one view gives way to the next, for each row of [PATH_H]: 0..1 between their middles, and how different the two are there. */
  private class Seam(val at: FloatArray, val differ: FloatArray)

  /** The views in order round the band. Every column belongs to exactly one pair of neighbours. */
  private class Ring(val poses: List<Pose>, val field: Field, val seams: List<Seam>)

  /** For every two neighbours the way down on which one sees least of the change: round a chair leg, not through it. */
  private fun paths(poses: List<Pose>, field: Field, halves: List<Mat>): List<Seam> {
    val n = poses.size
    val borders = PanoMath.borders(DoubleArray(n) { (poses[it].bearing + 360) % 360 }, PATH_W)
    return List(n) { i ->
      check()
      val cols = borders[i + 1] - borders[i]
      if (cols < 6) return@List Seam(FloatArray(PATH_H) { 0.5f }, FloatArray(PATH_H) { 0.2f })
      Mats().use { mats ->
        val xy = FloatArray(cols * PATH_H * 2)
        val seen = Array(2) { ByteArray(cols * PATH_H) }
        val two = List(2) { s ->
          val k = (i + s) % n
          val p = poses[k]
          PanoMath.map(
            p.rows, p.at, field, p.focalPx, p.w, p.h, halves[k].cols().toDouble() / p.w, borders[i].toDouble(), cols, PATH_STEP, PATH_TOP, PATH_H, xy, seen[s],
          )
          val m = mats.add(Mat(PATH_H, cols, CvType.CV_32FC2))
          m.put(0, 0, xy)
          val warped = mats.add(Mat())
          Imgproc.remap(halves[k], warped, m, mats.add(Mat()), Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, Scalar(0.0))
          mats.add(Mat()).also { warped.convertTo(it, CvType.CV_32F) }
        }
        // the difference in detail counts, one in brightness hardly: the change is soft there
        val by = mats.add(Mat())
        Core.subtract(two[0], two[1], by)
        val slow = mats.add(Mat())
        Imgproc.GaussianBlur(by, slow, Size(0.0, 0.0), PATH_SOFT)
        val fine = mats.add(Mat())
        Core.absdiff(by, slow, fine)
        val near = mats.add(Mat())
        Imgproc.blur(fine, near, Size(3.0, 3.0))
        val round = mats.add(Mat())
        Imgproc.blur(fine, round, Size(5.0, 9.0))
        val size = cols * PATH_H
        val b = FloatArray(size).also { by.get(0, 0, it) }
        val c = FloatArray(size).also { near.get(0, 0, it) }
        val r = FloatArray(size).also { round.get(0, 0, it) }
        for (k in 0 until size) {
          val x = (k % cols + 0.5f) / cols
          val both = seen[0][k].toInt() != 0 && seen[1][k].toInt() != 0
          c[k] = (if (both) c[k] + 0.1f * abs(b[k]) + 0.5f else 3f) + 4 * (x - 0.5f) * (x - 0.5f)
          if (x < PATH_SIDE || x > 1 - PATH_SIDE) c[k] += 1e4f
          if (!both) r[k] = 0f
        }
        val way = PanoMath.path(c, cols, PATH_H)
        Seam(FloatArray(PATH_H) { (way[it] + 0.5f) / cols }, FloatArray(PATH_H) { r[it * cols + way[it]] })
      }
    }
  }

  /**
   * Columns [from] until [until] of a band ([width] round) into [out] ([channels] bytes a pixel) and [mask] (1 = seen), both
   * [until] - [from] wide. Between the middles of two neighbours one gives way to the other along their seam: over a wide part
   * where they agree, at once where they don't. Towards the upper and lower end of a view the other one takes over.
   */
  private fun strips(
    ring: Ring, width: Int, top: Double, rows: Int, from: Int, until: Int, channels: Int, image: (Int) -> Mat, out: ByteArray, mask: ByteArray,
  ) {
    val n = ring.poses.size
    val step = 360.0 / width
    val borders = PanoMath.borders(DoubleArray(n) { (ring.poses[it].bearing + 360) % 360 }, width)
    val span = until - from
    val xy = arrayOf(FloatArray(CHUNK * rows * 2), FloatArray(CHUNK * rows * 2))
    val seen = arrayOf(ByteArray(CHUNK * rows), ByteArray(CHUNK * rows))
    val px = arrayOf(ByteArray(CHUNK * rows * channels), ByteArray(CHUNK * rows * channels))
    val high = FloatArray(2)
    val used = BooleanArray(2)
    for (i in 0 until n) for (round in 0..1) { // the last pair goes over the end of the band into its start
      val start = borders[i] - round * width
      val end = borders[i + 1] - round * width
      val seam = ring.seams[i]
      var x0 = max(start, from)
      while (x0 < min(end, until)) {
        check()
        val cols = min(CHUNK, min(end, until) - x0)
        for (s in 0..1) {
          val k = (i + s) % n
          val p = ring.poses[k]
          val img = image(k)
          high[s] = img.rows().toFloat()
          used[s] = PanoMath.map(
            p.rows, p.at, ring.field, p.focalPx, p.w, p.h, img.cols().toDouble() / p.w, x0.toDouble(), cols, step, top, rows, xy[s], seen[s],
          ) > 0
          if (!used[s]) continue
          Mats().use { mats ->
            val m = mats.add(Mat(rows, cols, CvType.CV_32FC2))
            m.put(0, 0, xy[s]) // the array can be longer: only what fits is taken
            val warped = mats.add(Mat())
            Imgproc.remap(img, warped, m, mats.add(Mat()), Imgproc.INTER_LINEAR, Core.BORDER_CONSTANT, Scalar(0.0, 0.0, 0.0))
            if (warped.channels() != channels) throw Stop("a view has other colours")
            warped.get(0, 0, px[s])
          }
        }
        if (used[0] || used[1]) for (r in 0 until rows) {
          val t = ((PATH_TOP - top + (r + 0.5) * step) / PATH_STEP - 0.5).coerceIn(0.0, PATH_H - 1.0)
          val a0 = min(t.toInt(), PATH_H - 2)
          val af = (t - a0).toFloat()
          val at = seam.at[a0] + (seam.at[a0 + 1] - seam.at[a0]) * af
          val differ = seam.differ[a0] + (seam.differ[a0 + 1] - seam.differ[a0]) * af
          val wide = min((CROSS - (differ - CROSS_FROM) * CROSS_LESS).coerceIn(CROSS_LEAST, CROSS), 2 * min(at, 1 - at))
          var k = r * cols
          var o = r * span + x0 - from
          for (c in 0 until cols) {
            val a = used[0] && seen[0][k].toInt() != 0
            val b = used[1] && seen[1][k].toInt() != 0
            if (a || b) {
              val w = if (!a) 256 else if (!b) 0 else { // share of the second view, of 256
                val x = (x0 + c + 0.5f - start) / (end - start)
                val v = ((x - at) / wide + 0.5f).coerceIn(0f, 1f)
                ((v * inside(xy[1][k * 2 + 1], high[1]) + (1 - v) * (1 - inside(xy[0][k * 2 + 1], high[0]))) * 256).roundToInt()
              }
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

  /** 0 at the upper and lower end of a view, 1 from a little way in. */
  private fun inside(y: Float, high: Float) = (min(y, high - 1 - y) / (END_PART * high)).coerceIn(0f, 1f)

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
    /** Steps reported by [finish]: matching 5, looking 1, tiles 3, done 1. And what the depth model adds. */
    const val STEPS = 10
    const val DEPTH_STEPS = 10

    private const val MAX_QUEUED = 2
    /**
     * One view is kept for every so many degrees. Closer views differ less by where they stood: in the simulated furnished room
     * the steps at the seams (90%) went from 23 px with 12 degrees to 13 px with 8. A view more costs about 0.3 MB and 40 ms.
     */
    private const val BIN_DEG = 8.0
    private const val SAME_BLUR_PX = 0.5
    /** Further than this from how the phone is usually held: a look at the floor on the way. */
    private const val ODD_TILT_DEG = 12.0
    private const val KEEP_QUALITY = 95
    /** The usual arm, as the sums of the photo sphere were tried with (work on the laptop: geo.py, UNIT). */
    private const val ARM_M = 0.4
    /** cos of how far up or down a view may look: 60 degrees */
    private const val MIN_LEVEL = 0.5
    private const val MIN_VIEWS = 8
    private const val MIN_TURN_DEG = 90.0
    /** So many are enough for the distances alone: two neighbours and one more, a corner of a room. */
    private const val DEPTH_VIEWS = 3
    /** How finely the seen part of a slice is counted: rows of the map, and columns in a slice. */
    private const val SHARE_STEP = 6
    private const val SHARE_COLUMNS = 3
    /** Neighbours further apart than this share too little to be compared. */
    private const val MAX_GAP_DEG = 36.0

    // matching: 30 x 81 degrees of the band at half the frames' size, from MATCH_TOP above the way the two views look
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
    /** Corners must agree this well with a common way up or down (0.25 degrees), this share of them, and so many. */
    private const val SAME_DY = 2.1
    private const val MIN_AGREE = 0.5
    private const val MIN_SAME = 8
    /**
     * And so alike must 15 x 15 pixels round the two be. In pure noise it is 0.34 at most; in the first recorded room 99 of 100
     * corners have more than 0.77.
     */
    private const val ALIKE = 0.6
    private const val ALIKE_HALF = 7
    private const val TRIES = 120
    /** The second try, for a camera that moved a lot: so many corners, this far off at most (tan; 0.17 degrees). */
    private const val MIN_MOVED = 15
    private const val SAME_RAY = 0.003
    private const val MOVED_TRIES = 1000

    /** arm / distance where nothing else is known */
    private const val RHO_ELSE = 0.2
    private const val RHO_MIN = 0.05
    private const val RHO_MAX = 0.45
    private const val NEAR_SEAM_DEG = 9.4

    // the distance map while it is worked on: 1024 x 300 cells of 0.35 degrees, +45 to -60 degrees
    private const val FAR_TOP = 45.0
    private const val FAR_ROWS = 300
    private const val FAR_HIGH = FAR_ROWS * 360.0 / 1024
    private const val FAR_SOFT = 1.5
    private const val SURE_SIGN = 0.2
    /** Middle difference between two views' depths where they overlap; a made-up room with bad depth has 0.07. */
    private const val MAX_OVERLAP = 0.15
    /** For the sums of [Later], after the model: well under a second on the A52s, but nobody waits. */
    private const val LATER_MS = 20_000L

    // where the seams go: worked out on a small band, +45 to -67 degrees
    private const val PATH_W = 2048
    private const val PATH_H = 640
    private const val PATH_STEP = 360.0 / PATH_W
    private const val PATH_TOP = 45.0
    private const val PATH_SOFT = 6.0
    private const val PATH_SIDE = 0.08f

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
    /** The change from one view to the next takes this share of the way between them, less where they differ (grey levels). */
    private const val CROSS = 0.8f
    private const val CROSS_LEAST = 0.04f
    private const val CROSS_FROM = 3f
    private const val CROSS_LESS = 0.08f
    /** The part of a view's height at each end over which its neighbour takes over. */
    private const val END_PART = 0.06f
    /** Columns warped at once: keeps the arrays small. */
    private const val CHUNK = 256
    private const val MAX_OPEN = 3

    // the marks
    private const val MARKS_MS = 4000L
    private const val MARK_EDGE = 6.0
    /** Further apart it was another thing: glints that lie together are sometimes taken for one. */
    private const val MARK_SAME_DEG = 8.0
    private const val MARK_ROUNDS = 3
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
 * How near things are in each direction from the eye: arm / distance. [w] cells round, [h] cells from [top] down over [high]
 * degrees; smooth between them.
 */
internal class Field(val w: Int, val h: Int, val top: Double, val high: Double, val q: FloatArray) {
  fun at(rel: Double, elevation: Double): Double {
    val x = (rel / 360 - floor(rel / 360)) * w - 0.5
    val y = ((top - elevation) / high * h - 0.5).coerceIn(0.0, h - 1.0)
    val fx = floor(x)
    val a = Math.floorMod(fx.toInt(), w)
    val b = (a + 1) % w
    val r = min(y.toInt(), h - 2)
    val u = x - fx
    val v = y - r
    return (q[r * w + a] * (1 - u) + q[r * w + b] * u) * (1 - v) + (q[(r + 1) * w + a] * (1 - u) + q[(r + 1) * w + b] * u) * v
  }

  companion object {
    fun same(q: Double) = Field(2, 2, 90.0, 180.0, FloatArray(4) { q.toFloat() })
  }
}

/** Where the views stood and looked, and how near things are. No Android in here; tools/test_roompano.py does the same sums. */
internal object RoomSolve {
  private const val RAD = PI / 180

  /** The same corners in two views, as rays of each camera (x, y, z after each other). */
  class Pair(val i: Int, val j: Int, val a: DoubleArray, val b: DoubleArray) {
    val n get() = a.size / 3
  }

  /**
   * The corners in the room: [x] from the eye, in arms. [off] = degrees between the two views, [par] = how far apart they stood
   * across the ray, [near] = 1 / distance from the first.
   */
  class Points(val x: DoubleArray, val off: DoubleArray, val par: DoubleArray, val near: DoubleArray) {
    val n get() = off.size
  }

  class Solved(val rows: List<DoubleArray>, val at: List<DoubleArray>, val points: Points, /** degrees */ val rms: Double)

  /**
   * All views at once: a small turn and a place for each, a distance for each corner, so that the corners meet and the last view
   * fits the first. The sensor is trusted in the small (it hardly drifts from one view to the next) and a little in the large,
   * and an arm moves smoothly. [sensor] = rows, round the circle; [order] = their numbers, in the order they were taken.
   */
  fun bundle(pairs: List<Pair>, sensor: List<DoubleArray>, order: IntArray): Solved {
    val n = sensor.size
    val rows = Array(n) { sensor[it].copyOf() }
    val home = Array(n) { PanoMath.ahead(sensor[it]) }
    val at = Array(n) { home[it].copyOf() }
    val turn = Array(n) { DoubleArray(3) }
    val a = pairs.map { lengths1(it.a) }
    val b = pairs.map { lengths1(it.b) }
    val near = pairs.map { DoubleArray(it.n) { NEAR_START } }
    val ua = DoubleArray(3)
    val ub = DoubleArray(3)
    val m = DoubleArray(3)
    val t = Array(2) { DoubleArray(3) }
    val j = Array(2) { DoubleArray(12) }
    val jv = DoubleArray(2)
    val e = DoubleArray(2)
    val at12 = IntArray(12)
    var rms = Double.NaN
    repeat(ROUNDS) { round ->
      val cut = max(CUT_LAST, CUT_FIRST * CUT_LESS.pow(round)) * RAD
      val h = Array(6 * n) { DoubleArray(6 * n) }
      val g = DoubleArray(6 * n)
      /** What unknown [p] (less [q], if there is one) should be nought within [sd]; it is [value] now. */
      fun prior(p: Int, q: Int, value: Double, sd: Double) {
        val w = 1 / (sd * sd)
        g[p] -= w * value
        h[p][p] += w
        if (q >= 0) { g[q] += w * value; h[q][q] += w; h[p][q] -= w; h[q][p] -= w }
      }
      for (i in 0 until n) {
        prior(6 * i, -1, turn[i][0], TILT_SD * RAD)
        prior(6 * i + 1, -1, turn[i][1], TILT_SD * RAD)
        prior(6 * i + 2, -1, turn[i][2], YAW_SD * RAD)
        val k = (i + 1) % n
        val gap = abs(order[i] - order[k])
        prior(6 * k + 2, 6 * i + 2, turn[k][2] - turn[i][2], (YAW_STEP_SD + YAW_DRIFT_SD * gap) * RAD)
        for (c in 0..2) {
          val off = at[i][c] - home[i][c]
          prior(6 * i + 3 + c, -1, off, if (c < 2) PLACE_SD else HEIGHT_SD)
          prior(6 * k + 3 + c, 6 * i + 3 + c, at[k][c] - home[k][c] - off, min((if (c < 2) MOVE_SD else RISE_SD) * sqrt(gap + 1.0), 0.5))
        }
      }
      val back = pairs.map { DoubleArray(it.n * 14) } // what gives the change of a distance, once the views' changes are known
      var sum = 0.0
      var count = 0
      for ((p, pair) in pairs.withIndex()) {
        val block = Array(12) { DoubleArray(12) }
        val right = DoubleArray(12)
        val from = at[pair.i]
        val to = at[pair.j]
        val bx = from[0] - to[0]
        val by = from[1] - to[1]
        val bz = from[2] - to[2]
        for (k in 0 until pair.n) {
          val v = near[p][k]
          PanoMath.world(rows[pair.i], a[p], k * 3, ua)
          PanoMath.world(rows[pair.j], b[p], k * 3, ub)
          m[0] = ua[0] + v * bx; m[1] = ua[1] + v * by; m[2] = ua[2] + v * bz
          val l = sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2])
          for (c in 0..2) m[c] /= l
          val s = max(hypot(ub[0], ub[1]), 1e-9)
          t[0][0] = ub[1] / s; t[0][1] = -ub[0] / s; t[0][2] = 0.0
          cross(t[0], ub, t[1])
          for (d in 0..1) {
            val x = t[d]
            e[d] = x[0] * m[0] + x[1] * m[1] + x[2] * m[2]
            val y = j[d]
            y[0] = (ua[1] * x[2] - ua[2] * x[1]) / l; y[1] = (ua[2] * x[0] - ua[0] * x[2]) / l; y[2] = (ua[0] * x[1] - ua[1] * x[0]) / l
            y[6] = -(m[1] * x[2] - m[2] * x[1]); y[7] = -(m[2] * x[0] - m[0] * x[2]); y[8] = -(m[0] * x[1] - m[1] * x[0])
            for (c in 0..2) { y[3 + c] = v * x[c] / l; y[9 + c] = -y[3 + c] }
            jv[d] = (x[0] * bx + x[1] * by + x[2] * bz) / l
          }
          val ee = e[0] * e[0] + e[1] * e[1]
          val w = 1 / (1 + ee / (cut * cut)) / (CORNER_SD * RAD * CORNER_SD * RAD)
          val hvv = w * (jv[0] * jv[0] + jv[1] * jv[1]) + 1 / (NEAR_SD * NEAR_SD)
          val gv = w * (jv[0] * e[0] + jv[1] * e[1]) + (v - NEAR_USUAL) / (NEAR_SD * NEAR_SD)
          val o = k * 14
          back[p][o + 12] = hvv
          back[p][o + 13] = gv
          for (c in 0 until 12) back[p][o + c] = w * (jv[0] * j[0][c] + jv[1] * j[1][c])
          for (c in 0 until 12) {
            val hc = back[p][o + c]
            right[c] += w * (j[0][c] * e[0] + j[1][c] * e[1]) - hc * gv / hvv
            for (d in 0 until 12) block[c][d] += w * (j[0][c] * j[0][d] + j[1][c] * j[1][d]) - hc * back[p][o + d] / hvv
          }
          sum += min(ee, cut * cut)
          count++
        }
        for (c in 0 until 12) at12[c] = 6 * (if (c < 6) pair.i else pair.j) + c % 6
        for (c in 0 until 12) {
          g[at12[c]] -= right[c]
          for (d in 0 until 12) h[at12[c]][at12[d]] += block[c][d]
        }
      }
      rms = if (count == 0) Double.NaN else sqrt(sum / count) / RAD
      val x = PanoMath.solve(h, g)
      for ((p, pair) in pairs.withIndex()) for (k in 0 until pair.n) {
        val o = k * 14
        var s = back[p][o + 13]
        for (c in 0 until 12) s += back[p][o + c] * x[6 * (if (c < 6) pair.i else pair.j) + c % 6]
        near[p][k] = (near[p][k] - s / back[p][o + 12]).coerceIn(NEAR_LEAST, NEAR_MOST)
      }
      for (i in 0 until n) {
        rows[i] = PanoMath.times(rows[i], PanoMath.back(PanoMath.rot(x[6 * i], x[6 * i + 1], x[6 * i + 2])))
        for (c in 0..2) { turn[i][c] += x[6 * i + c]; at[i][c] += x[6 * i + 3 + c] }
      }
    }
    // The first view keeps its direction: the start of the scan stays the left edge of the band.
    val first = order.indices.minByOrNull { order[it] } ?: 0
    val g = PanoMath.back(PanoMath.rot(0.0, 0.0, -turn[first][2]))
    for (i in 0 until n) {
      rows[i] = PanoMath.times(rows[i], g)
      at[i] = PanoMath.times(at[i], g)
    }
    return Solved(rows.toList(), at.toList(), points(pairs, a, b, near, rows, at), rms)
  }

  private fun points(
    pairs: List<Pair>, a: List<DoubleArray>, b: List<DoubleArray>, near: List<DoubleArray>, rows: Array<DoubleArray>, at: Array<DoubleArray>,
  ): Points {
    val n = pairs.sumOf { it.n }
    val x = DoubleArray(n * 3)
    val off = DoubleArray(n)
    val par = DoubleArray(n)
    val v = DoubleArray(n)
    val ua = DoubleArray(3)
    val ub = DoubleArray(3)
    val side = DoubleArray(3)
    val base = DoubleArray(3)
    var o = 0
    for ((p, pair) in pairs.withIndex()) for (k in 0 until pair.n) {
      PanoMath.world(rows[pair.i], a[p], k * 3, ua)
      PanoMath.world(rows[pair.j], b[p], k * 3, ub)
      v[o] = near[p][k]
      var l = 0.0
      var along = 0.0
      for (c in 0..2) {
        base[c] = at[pair.i][c] - at[pair.j][c]
        x[o * 3 + c] = at[pair.i][c] + ua[c] / v[o]
        val w = ua[c] + v[o] * base[c]
        l += w * w
        along += w * ub[c]
      }
      off[o] = acos((along / sqrt(l)).coerceIn(-1.0, 1.0)) / RAD
      cross(ua, base, side)
      par[o] = sqrt(side[0] * side[0] + side[1] * side[1] + side[2] * side[2])
      o++
    }
    return Points(x, off, par, v)
  }

  /**
   * How near things are round about, from the corners: a small sloping plane through those close to each cell, as walls and floors
   * are, that doesn't mind a few strays. With [over] it is what that has to be multiplied by.
   */
  fun field(p: Points, over: Field?): Field {
    val az = ArrayList<Double>()
    val el = ArrayList<Double>()
    val q = ArrayList<Double>()
    val say = ArrayList<Double>()
    for (k in 0 until p.n) {
      if (!(p.off[k] < 0.3) || p.near[k] <= 0.021 || p.near[k] >= 2) continue
      val x = p.x[k * 3]
      val y = p.x[k * 3 + 1]
      val z = p.x[k * 3 + 2]
      val r = sqrt(x * x + y * y + z * z)
      val a = atan2(x, y) / RAD
      val b = asin((z / r).coerceIn(-1.0, 1.0)) / RAD
      val v = if (over == null) 1 / r else 1 / r / over.at(a, b)
      if (over != null && (v <= 0.4 || v >= 2.5)) continue
      az.add(a); el.add(b); q.add(v)
      say.add(p.par[k] * p.par[k] / (p.par[k] * p.par[k] + FIELD_PAR * FIELD_PAR))
    }
    if (q.size < FIELD_CORNERS) return if (over == null) Field.same(FIELD_ELSE) else Field.same(1.0)
    val all = PanoMath.median(q.toDoubleArray())
    val stray = if (over == null) 0.03 else 0.1
    val cells = DoubleArray(FIELD_W * FIELD_H)
    val w = DoubleArray(q.size)
    val dx = DoubleArray(q.size)
    val dy = DoubleArray(q.size)
    for (cy in 0 until FIELD_H) for (cx in 0 until FIELD_W) {
      val a = (cx + 0.5) * 360 / FIELD_W
      val b = FIELD_TOP - (cy + 0.5) * FIELD_HIGH / FIELD_H
      val flat = cos(b * RAD)
      for (k in q.indices) { dx[k] = PanoMath.wrap(az[k] - a) * flat; dy[k] = el[k] - b }
      var wide = 0.0
      for (s in FIELD_WIDE) {
        wide = s
        var sum = 0.0
        for (k in q.indices) {
          val d = (dx[k] * dx[k] + dy[k] * dy[k]) / (2 * s * s)
          w[k] = if (d > 7) 0.0 else exp(-d) * say[k]
          sum += w[k]
        }
        if (sum >= FIELD_NEED) break
      }
      val near = q.indices.filter { w[it] > 1e-3 }
      if (near.isEmpty()) { cells[cy * FIELD_W + cx] = all; continue }
      val f = doubleArrayOf(PanoMath.median(DoubleArray(near.size) { q[near[it]] }), 0.0, 0.0)
      repeat(4) {
        val h = Array(3) { i -> DoubleArray(3).also { it[i] = if (i == 0) 0.01 else 0.6 } }
        val g = doubleArrayOf(0.01 * all, 0.0, 0.0)
        for (k in near) {
          val u = dx[k] / wide
          val v = dy[k] / wide
          val e = q[k] - f[0] - f[1] * u - f[2] * v
          val s = w[k] / (1 + e * e / (stray * stray))
          h[0][0] += s; h[0][1] += s * u; h[0][2] += s * v
          h[1][1] += s * u * u; h[1][2] += s * u * v; h[2][2] += s * v * v
          g[0] += s * q[k]; g[1] += s * q[k] * u; g[2] += s * q[k] * v
        }
        h[1][0] = h[0][1]; h[2][0] = h[0][2]; h[2][1] = h[1][2]
        PanoMath.solve(h, g)
        g.copyInto(f)
      }
      cells[cy * FIELD_W + cx] = f[0].coerceIn(near.minOf { q[it] }, near.maxOf { q[it] })
    }
    // a little softer
    val g1 = exp(-1 / (2 * FIELD_SOFT * FIELD_SOFT))
    val side = g1 / (1 + 2 * g1)
    val mid = 1 / (1 + 2 * g1)
    val soft = DoubleArray(cells.size) { k ->
      val r = k / FIELD_W * FIELD_W
      val c = k % FIELD_W
      side * (cells[r + (c + FIELD_W - 1) % FIELD_W] + cells[r + (c + 1) % FIELD_W]) + mid * cells[k]
    }
    return Field(FIELD_W, FIELD_H, FIELD_TOP, FIELD_HIGH, FloatArray(cells.size) { k ->
      val r = k / FIELD_W
      val c = k % FIELD_W
      val up = if (r == 0) 1 else r - 1
      val low = if (r == FIELD_H - 1) FIELD_H - 2 else r + 1
      (side * (soft[up * FIELD_W + c] + soft[low * FIELD_W + c]) + mid * soft[k]).toFloat()
    })
  }

  private fun cross(a: DoubleArray, b: DoubleArray, out: DoubleArray) {
    out[0] = a[1] * b[2] - a[2] * b[1]
    out[1] = a[2] * b[0] - a[0] * b[2]
    out[2] = a[0] * b[1] - a[1] * b[0]
  }

  private fun lengths1(v: DoubleArray) = DoubleArray(v.size) { k ->
    val o = k / 3 * 3
    v[k] / sqrt(v[o] * v[o] + v[o + 1] * v[o + 1] + v[o + 2] * v[o + 2])
  }

  private const val ROUNDS = 10
  /** A corner is good to so many degrees; further off than the cut it counts less and less. The cut shrinks as things fall into place. */
  private const val CORNER_SD = 0.08
  private const val CUT_FIRST = 1.2
  private const val CUT_LESS = 0.6
  private const val CUT_LAST = 0.2
  // 1 / distance, in arms: a room is about 4 arms round the eye
  const val NEAR_USUAL = 0.25
  private const val NEAR_START = 0.22
  private const val NEAR_SD = 0.3
  private const val NEAR_LEAST = 0.02
  private const val NEAR_MOST = 2.2
  // the sensor, degrees: up and down is gravity; the direction drifts by a few degrees in a turn, but slowly
  private const val TILT_SD = 0.4
  private const val YAW_SD = 1.5
  private const val YAW_STEP_SD = 0.08
  private const val YAW_DRIFT_SD = 0.012
  // the arm: a third longer or shorter than the mean, and from one view to the next hardly different
  private const val PLACE_SD = 0.35
  private const val HEIGHT_SD = 0.15
  private const val MOVE_SD = 0.03
  private const val RISE_SD = 0.02

  // the field: 5 degree cells, +45 to -60; as wide a look round as it takes to have some corners
  private const val FIELD_W = 72
  private const val FIELD_H = 21
  private const val FIELD_TOP = 45.0
  private const val FIELD_HIGH = 105.0
  private val FIELD_WIDE = doubleArrayOf(5.0, 10.0, 20.0, 60.0)
  private const val FIELD_NEED = 6.0
  private const val FIELD_PAR = 0.05
  private const val FIELD_SOFT = 0.7
  private const val FIELD_CORNERS = 12
  private const val FIELD_ELSE = 0.2
}

/**
 * The sums of [RoomPano], without anything of Android. `rows` = right, up and forward of a camera, 9 numbers, in the room's
 * frame; `at` = where it stood, from the eye, in arms. Angles in degrees; bearings grow to the right.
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

  /** One arm ahead of the eye, the way a camera looks: where it stood if the arm was as usual. */
  fun ahead(r: DoubleArray): DoubleArray {
    val n = max(hypot(r[6], r[7]), 1e-9)
    return doubleArrayOf(r[6] / n, r[7] / n, 0.0)
  }

  /** [a] (rows of 3) times the 3 x 3 matrix [m]. */
  fun times(a: DoubleArray, m: DoubleArray) = DoubleArray(a.size) { k ->
    val o = k / 3 * 3
    a[o] * m[k % 3] + a[o + 1] * m[3 + k % 3] + a[o + 2] * m[6 + k % 3]
  }

  /** The other way round: rows and columns of a 3 x 3 matrix changed. */
  fun back(m: DoubleArray) = DoubleArray(9) { m[it % 3 * 3 + it / 3] }

  /** What turns the rows [a] into the rows [b]. */
  fun between(a: DoubleArray, b: DoubleArray) = times(back(a), b)

  /** A turn about the axis (x, y, z), as long as the angle in radians. */
  fun rot(x: Double, y: Double, z: Double): DoubleArray {
    val a = sqrt(x * x + y * y + z * z)
    if (a < 1e-12) return doubleArrayOf(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
    val u = x / a
    val v = y / a
    val w = z / a
    val s = sin(a)
    val c = 1 - cos(a)
    return doubleArrayOf(
      1 - c * (v * v + w * w), c * u * v - s * w, c * u * w + s * v,
      c * u * v + s * w, 1 - c * (u * u + w * w), c * v * w - s * u,
      c * u * w - s * v, c * v * w + s * u, 1 - c * (u * u + v * v),
    )
  }

  /** A place turned [deg] to the right round the eye. */
  fun round(p: DoubleArray, deg: Double): DoubleArray {
    val c = cos(deg * RAD)
    val s = sin(deg * RAD)
    return doubleArrayOf(p[0] * c + p[1] * s, -p[0] * s + p[1] * c, p[2])
  }

  /** A ray of the camera, at [o] in [v], in the room's frame. */
  fun world(r: DoubleArray, v: DoubleArray, o: Int, out: DoubleArray) {
    for (k in 0..2) out[k] = v[o] * r[k] + v[o + 1] * r[3 + k] + v[o + 2] * r[6 + k]
  }

  /** Where a ray of the camera (x right, y up, z forward) ends, as seen from the eye: rel and elevation into [out]. */
  fun axis(r: DoubleArray, at: DoubleArray, field: Field, cx: Double, cy: Double, cz: Double, out: DoubleArray) {
    val l = sqrt(cx * cx + cy * cy + cz * cz)
    val x = (cx * r[0] + cy * r[3] + cz * r[6]) / l
    val y = (cx * r[1] + cy * r[4] + cz * r[7]) / l
    val z = (cx * r[2] + cy * r[5] + cz * r[8]) / l
    val along = at[0] * x + at[1] * y + at[2] * z
    val far = at[0] * at[0] + at[1] * at[1] + at[2] * at[2]
    out[0] = atan2(x, y) / RAD
    out[1] = atan2(z, hypot(x, y)) / RAD
    repeat(AXIS_ROUNDS) { // how near it is depends on where it ends, which depends on how near it is
      val q = field.at(out[0], out[1])
      val b = q * along
      val s = -b + sqrt(max(0.0, b * b + 1 - q * q * far)) // | q at + s ray | = 1
      val dx = q * at[0] + s * x
      val dy = q * at[1] + s * y
      out[0] = atan2(dx, dy) / RAD
      out[1] = atan2(q * at[2] + s * z, hypot(dx, dy)) / RAD
    }
  }

  /** The other way: the direction from the eye as a ray of the camera, into [out] from [o] on. [q] = arm / distance there. */
  fun ray(r: DoubleArray, at: DoubleArray, q: Double, rel: Double, elevation: Double, out: DoubleArray, o: Int) {
    val x = cos(elevation * RAD) * sin(rel * RAD) - q * at[0]
    val y = cos(elevation * RAD) * cos(rel * RAD) - q * at[1]
    val z = sin(elevation * RAD) - q * at[2]
    for (k in 0..2) out[o + k] = x * r[k * 3] + y * r[k * 3 + 1] + z * r[k * 3 + 2]
  }

  /**
   * Which pixel (x, y after each other) of a w x h view, kept at [scale], belongs to each pixel of a piece of the band:
   * [cols] columns from [x0] on and [rows] rows from [top] down, [step] degrees each. Worked out at every 8th and drawn
   * straight between them. [seen] = 1 where the view has it; returns for how many pixels that is.
   */
  fun map(
    r: DoubleArray, at: DoubleArray, field: Field, focal: Double, w: Int, h: Int, scale: Double, x0: Double, cols: Int, step: Double,
    top: Double, rows: Int, xy: FloatArray, seen: ByteArray,
  ): Int {
    val nc = (cols - 1) / GRID + 2
    val nr = (rows - 1) / GRID + 2
    val us = FloatArray(nc * nr)
    val vs = FloatArray(nc * nr)
    val d = DoubleArray(3)
    for (g in 0 until nr) for (k in 0 until nc) {
      val rel = (x0 + k * GRID + 0.5) * step
      val elevation = top - (g * GRID + 0.5) * step
      ray(r, at, field.at(rel, elevation), rel, elevation, d, 0)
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
   * The cheapest way down through [cost] ([cols] x [rows]), at most one column aside from a row to the next: a column for each
   * row. Changes [cost].
   */
  fun path(cost: FloatArray, cols: Int, rows: Int): IntArray {
    val from = ByteArray(cost.size)
    for (r in 1 until rows) for (c in 0 until cols) {
      val up = (r - 1) * cols + c
      var best = Float.MAX_VALUE
      for (s in -1..1) {
        if (c + s !in 0 until cols) continue
        val v = cost[up + s] + if (s == 0) 0f else ASIDE
        if (v < best) { best = v; from[r * cols + c] = s.toByte() }
      }
      cost[r * cols + c] += best
    }
    val out = IntArray(rows)
    var c = 0
    for (k in 1 until cols) if (cost[(rows - 1) * cols + k] < cost[(rows - 1) * cols + c]) c = k
    for (r in rows - 1 downTo 0) {
      out[r] = c
      c += from[r * cols + c].toInt()
    }
    return out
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

  /** Four equations with four unknowns. Null = they say too little. */
  fun solve4(a: List<DoubleArray>, b: List<Double>): DoubleArray? {
    val m = Array(4) { DoubleArray(5).also { row -> a[it].copyInto(row); row[4] = b[it] } }
    for (k in 0..3) {
      val p = (k..3).maxByOrNull { abs(m[it][k]) } ?: return null
      if (abs(m[p][k]) < 1e-6) return null
      m[k] = m[p].also { m[p] = m[k] }
      for (i in 0..3) if (i != k) {
        val f = m[i][k] / m[k][k]
        for (j in k..4) m[i][j] -= f * m[k][j]
      }
    }
    return DoubleArray(4) { m[it][4] / m[it][it] }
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
  private const val AXIS_ROUNDS = 4
  private const val ASIDE = 0.6f
}
