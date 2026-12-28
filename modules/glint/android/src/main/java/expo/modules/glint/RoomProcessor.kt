package expo.modules.glint

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.sin

/**
 * Room scan: the user turns in place while the torch pulses. Views arrive with the camera's
 * world orientation; overlapping windows of [WINDOW] consecutive views go through the normal
 * glint pipeline. Each candidate becomes a world direction (bearing / elevation) taken from the
 * view where it was detected most strongly, and is merged with earlier ones by true angular
 * separation. Only a few views stay in RAM; the camera holds back when analysis falls behind.
 *
 * Threading: add()/coveredBins()/pending() on the camera thread; windows, merging and the final
 * result on the single [exec] thread (spots are only touched there).
 */
class RoomProcessor(
  private val focalPx: Double,
  private val params: GlintPipeline.Params,
  private val onWindow: (Live) -> Unit, // after each analysed part of the sweep, on the analysis thread
) {
  companion object {
    const val WINDOW = 5
    const val STRIDE = 2
    const val MERGE_DEG = 3.5
    /** A real lens stays in view for a big part of the turn, so it is found in several windows. */
    const val MIN_WINDOWS = 2
    /** Turning in place can't separate surface glints from lenses (no parallax), so only spots
     *  that were strong candidates in several windows are "look closer", and only the strongest few. */
    const val MIN_LOOK_WINDOWS = 2
    const val MAX_LOOK = 5
    /** Max views waiting for analysis before the camera holds back ("slow down"). */
    const val MAX_PENDING = WINDOW + 3 * STRIDE
    private const val TAG = "RoomProcessor"
    /** Views in one comparison of [parity]: four overlapping windows and a shorter last one, as at the end of a sweep. */
    private const val PARITY_VIEWS = WINDOW + 3 * STRIDE + 1

    @Volatile private var cacheOn = false

    /**
     * Reads the switch `room.cache`: "on" = work out each view once ([GlintPipeline.analyzeRoom]), anything else = as always.
     * For the sweeps that start after this.
     */
    fun readSwitch(ctx: Context) {
      cacheOn = runCatching {
        ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.cache", null) == "on"
      }.getOrDefault(false)
    }

    /** True angle between two directions (deg). */
    fun angularSep(b1: Double, e1: Double, b2: Double, e2: Double): Double {
      fun v(b: Double, e: Double): Triple<Double, Double, Double> {
        val br = Math.toRadians(b); val er = Math.toRadians(e)
        return Triple(cos(er) * sin(br), cos(er) * cos(br), sin(er))
      }
      val (x1, y1, z1) = v(b1, e1); val (x2, y2, z2) = v(b2, e2)
      return Math.toDegrees(acos((x1 * x2 + y1 * y2 + z1 * z2).coerceIn(-1.0, 1.0)))
    }

    /**
     * Dev: is the analysis with `room.cache` on the same as without, to the last bit? Runs both over every scan that is saved
     * on this phone, in the windows of a sweep. JSON `[{id, windows, equal, firstDiff}]`; windows = how many were compared.
     * Slow: call it off the main thread. Loads each scan into [ScanStore] and drops it again.
     */
    fun parity(ctx: Context): String {
      val root = ctx.getExternalFilesDir(null)
      val dirs = listOf("scans", "synth").flatMap { (File(root, it).listFiles() ?: emptyArray()).sortedBy { d -> d.name } }
        .filter { File(it, "meta.json").exists() }
      val out = JSONArray()
      for (dir in dirs) {
        var windows = 0
        var diff: String? = null
        try {
          val scan = ScanStore.load(dir)
          ScanStore.drop(scan.id)
          if (scan.views.isEmpty()) diff = "no views"
          else compare(sweepOf(scan.views)) { from, d -> windows++; diff = d?.let { "window $from: $it" } }
        } catch (e: Throwable) { // incl. OutOfMemoryError: the other scans still count
          diff = "error: ${e.message ?: e.javaClass.simpleName}"
        }
        Log.i(TAG, "parity ${dir.name} windows=$windows ${diff ?: "equal"}")
        out.put(JSONObject().put("id", dir.name).put("windows", windows).put("equal", diff == null).put("firstDiff", diff ?: JSONObject.NULL))
      }
      return out.toString()
    }

    /** Saved scans are short: go through one there and back until it is long enough for windows that overlap. */
    private fun sweepOf(views: List<ViewPair>): List<ViewPair> {
      if (views.size >= PARITY_VIEWS) return views
      val n = views.size
      val round = maxOf(1, 2 * (n - 1))
      return List(PARITY_VIEWS) { i -> (i % round).let { views[if (it < n) it else round - it] } }
    }

    /** The windows that [add] and [finish] would make of these views, analysed both ways. Stops after the first difference. */
    private fun compare(views: List<ViewPair>, onWindow: (Int, String?) -> Unit) {
      val params = GlintPipeline.Params(persistenceInFrame = true)
      val cache = GlintPipeline.RoomCache()
      val windows = ArrayList<IntRange>()
      var next = 0
      while (next + WINDOW <= views.size) { windows.add(next until next + WINDOW); next += STRIDE }
      val coveredUpTo = if (next == 0) 0 else next - STRIDE + WINDOW
      if (views.size > coveredUpTo && views.size - next >= 2) windows.add(next until views.size)
      for (w in windows) {
        val win = views.slice(w)
        val d = difference(GlintPipeline.analyze(windowScan(w.first, win), params, withBaseline = false),
          GlintPipeline.analyzeRoom(win, w.first, cache, params))
        onWindow(w.first, d)
        if (d != null) return
        cache.dropBefore(w.first + STRIDE)
      }
    }

    /** Null when both say exactly the same. Doubles are compared bit by bit (Double.equals), the time it took isn't. */
    private fun difference(a: GlintPipeline.Analysis, b: GlintPipeline.Analysis): String? {
      fun of(what: String, x: Any?, y: Any?): String? = if (x == y) null else "$what: $x, with the cache $y"
      of("aligned views", a.alignedViews, b.alignedViews)?.let { return it }
      of("scale", a.scale, b.scale)?.let { return it }
      of("tracks", a.tracks.size, b.tracks.size)?.let { return it }
      for (i in a.tracks.indices) {
        val t = a.tracks[i]; val u = b.tracks[i]
        of("track $i", trackValues(t), trackValues(u))?.let { return it }
        for (k in t.blobs.indices) of("track $i blob $k", blobValues(t.blobs[k]), blobValues(u.blobs[k]))?.let { return it }
      }
      return null
    }

    private fun trackValues(t: GlintPipeline.Track): List<Any?> =
      listOf(t.id, t.x0, t.y0, t.score, t.band, t.dropped, t.blobs.size, t.seenViews, t.features, t.reasons)

    private fun blobValues(b: GlintPipeline.Blob): List<Any?> =
      listOf(b.view, b.x, b.y, b.area, b.peak, b.gain, b.litPeak, b.unlitMean, b.circularity, b.region, b.instability, b.unlitNear, b.x0, b.y0)

    private fun windowScan(from: Int, win: List<ViewPair>): Scan {
      val scan = Scan("room_w$from", System.currentTimeMillis())
      win.forEachIndexed { k, v -> scan.views.add(ViewPair(k, v.width, v.height, v.lit, v.unlit, v.meta, v.lit2)) }
      return scan
    }
  }

  class RoomView(val view: ViewPair, val matrix: FloatArray?)

  /** What the sweep knows so far, for the live screen. Read-only copies. */
  class Live(
    val look: Int, // spots to check so far
    val spots: List<Map<String, Any>>, // {id, bearing, elevation, look}
    val done: Int, // windows analysed, of [total] asked for so far
    val total: Int,
  )

  class Spot(
    var bearing: Double, var elevation: Double, var score: Double,
    var features: Map<String, Any>, var reasons: List<String>,
    var cropLit: String?, var cropUnlit: String?,
    var lastWindow: Int,
    /** where the bearing, the elevation and the crops come from: number of the view in the sweep, px in its upright lit frame */
    var view: Int, var px: Double, var py: Double,
    /** glint position inside cropLit (px), for Find it's visual lock */
    var cropGx: Int = 120, var cropGy: Int = 120,
  ) {
    var windows = 1
    var lookWindows = 0
  }

  private val exec = Executors.newSingleThreadExecutor()
  private val buffer = ArrayList<RoomView>() // guarded by this
  private var nextStart = 0
  private var arrived = 0
  private var dropped = 0
  private val spots = ArrayList<Spot>() // exec thread only
  private val cache = if (cacheOn) GlintPipeline.RoomCache() else null // exec thread only
  @Volatile private var cancelled = false
  @Volatile var windowsDone = 0; private set
  @Volatile var startBearing: Double? = null; private set
  /** 36 bins of 10°, RELATIVE to the start bearing (same grid for the dial, auto-finish and map). */
  private val covered = BooleanArray(36)

  fun coveredBins(): Int = synchronized(covered) { covered.count { it } }
  fun coverage(): List<Boolean> = synchronized(covered) { covered.toList() }
  fun pending(): Int = synchronized(this) { arrived - dropped }

  /** Adds a view; returns the relative coverage bin it fell into (or -1 without orientation). */
  fun add(v: ViewPair, matrix: FloatArray?): Int {
    if (cancelled) return -1
    var bin = -1
    matrix?.let {
      val (b, _) = OrientationTracker.forward(it)
      if (startBearing == null) startBearing = b
      val rel = ((OrientationTracker.angleDiff(b, startBearing!!) % 360) + 360) % 360
      bin = (rel / 10).toInt() % 36
      synchronized(covered) { covered[bin] = true }
    }
    synchronized(this) {
      buffer.add(RoomView(v, matrix))
      arrived++
      while (nextStart + WINDOW <= arrived) {
        val from = nextStart
        nextStart += STRIDE
        runCatching { exec.execute { runWindow(from, WINDOW) } }
      }
    }
    return bin
  }

  private fun windowViews(from: Int, n: Int): List<RoomView> = synchronized(this) {
    val i0 = from - dropped
    if (i0 < 0 || i0 + n > buffer.size) emptyList() else buffer.subList(i0, i0 + n).toList()
  }

  private fun releaseBefore(index: Int) = synchronized(this) {
    while (dropped < index && buffer.isNotEmpty()) { buffer.removeAt(0); dropped++ }
  }

  private fun runWindow(from: Int, n: Int) {
    if (cancelled) return
    val win = windowViews(from, n)
    if (win.size < 2) return
    try {
      val views = win.map { it.view }
      val a = if (cache != null) GlintPipeline.analyzeRoom(views, from, cache, params)
        else GlintPipeline.analyze(windowScan(from, views), params, withBaseline = false)
      Log.i(TAG, "window $from ${a.ms}")
      for (t in a.tracks) {
        if (cancelled) return
        if (t.dropped != null || t.band == "ordinary") continue
        // direction + crop from the view where this glint was strongest (view 0 may not contain it)
        val best = t.blobs.maxByOrNull { it.peak } ?: continue
        val rv = win.getOrNull(best.view) ?: continue
        val m = rv.matrix ?: continue // no orientation: can't place it in the room
        val x = best.x / a.scale; val y = best.y / a.scale
        val (b, el) = OrientationTracker.pixelToAngles(m, x, y, rv.view.width, rv.view.height, focalPx)
        merge(from, from + best.view, b, el, t, rv.view, x, y)
      }
    } catch (e: Throwable) { // incl. OutOfMemoryError: never kill the worker silently
      Log.e(TAG, "window $from failed", e)
    } finally {
      windowsDone++
      releaseBefore(from + STRIDE)
      cache?.dropBefore(from + STRIDE)
      if (!cancelled) onWindow(live())
    }
  }

  private fun lookCount() = spots.count { it.windows >= MIN_WINDOWS && it.lookWindows >= MIN_LOOK_WINDOWS }.coerceAtMost(MAX_LOOK)

  /**
   * The spots the final result would list now, by the same rules as [buildResult]. Reads only. The id is the spot's place
   * in [spots], which only ever grows, so it stays the same for the whole sweep (and is "liveId" in the result).
   */
  private fun live(): Live {
    val kept = spots.indices.filter { spots[it].windows >= MIN_WINDOWS }
    val strong = kept.filter { spots[it].lookWindows >= MIN_LOOK_WINDOWS }.sortedByDescending { spots[it].score }.take(MAX_LOOK).toSet()
    val listed = kept.sortedWith(compareBy({ if (it in strong) 0 else 1 }, { -spots[it].score })).take(12)
    val asked = synchronized(this) { nextStart / STRIDE }
    return Live(
      lookCount(),
      listed.map {
        val s = spots[it]
        mapOf("id" to it, "bearing" to round1(s.bearing), "elevation" to round1(s.elevation), "look" to (it in strong))
      },
      windowsDone, maxOf(asked, windowsDone),
    )
  }

  private fun merge(window: Int, view: Int, b: Double, el: Double, t: GlintPipeline.Track, v: ViewPair, x: Double, y: Double) {
    val look = t.band == "look_closer"
    val near = spots.minByOrNull { angularSep(it.bearing, it.elevation, b, el) }
    if (near != null && angularSep(near.bearing, near.elevation, b, el) < MERGE_DEG) {
      if (near.lastWindow != window) {
        near.windows++
        if (look) near.lookWindows++
        near.lastWindow = window
      } else if (look && near.lookWindows == 0) {
        near.lookWindows = 1
      }
      if (t.score > near.score) {
        near.score = t.score; near.features = t.features; near.reasons = t.reasons
        near.cropLit = GlintPipeline.crop(v.lit, v.width, v.height, x.toInt(), y.toInt(), 120)
        near.cropUnlit = GlintPipeline.crop(v.unlit, v.width, v.height, x.toInt(), y.toInt(), 120)
        val (gx, gy) = GlintPipeline.cropOffset(v.width, v.height, x.toInt(), y.toInt(), 120)
        near.cropGx = gx; near.cropGy = gy
        near.bearing = b; near.elevation = el
        near.view = view; near.px = x; near.py = y
      }
    } else {
      spots.add(Spot(b, el, t.score, t.features, t.reasons,
        GlintPipeline.crop(v.lit, v.width, v.height, x.toInt(), y.toInt(), 120),
        GlintPipeline.crop(v.unlit, v.width, v.height, x.toInt(), y.toInt(), 120), window, view, x, y).also {
        if (look) it.lookWindows = 1
        val (gx, gy) = GlintPipeline.cropOffset(v.width, v.height, x.toInt(), y.toInt(), 120)
        it.cropGx = gx; it.cropGy = gy
      })
    }
  }

  /** Stops analysis now and frees the views (scan cancelled / camera closed). */
  fun cancel() {
    cancelled = true
    exec.shutdownNow()
    synchronized(this) { buffer.clear(); dropped = arrived }
  }

  /** Runs queued windows + a final window over unanalysed views, then builds the result on [exec]. */
  fun finish(): Map<String, Any?> {
    val f = try {
      exec.submit(Callable {
        val (from, n) = synchronized(this) {
          val coveredUpTo = if (nextStart == 0) 0 else nextStart - STRIDE + WINDOW
          if (arrived > coveredUpTo) dropped to (arrived - dropped) else 0 to 0
        }
        if (n >= 2) runWindow(from, n)
        buildResult()
      })
    } catch (e: Exception) {
      return emptyResult("The room scan was stopped")
    }
    exec.shutdown()
    return try {
      f.get(90, TimeUnit.SECONDS)
    } catch (e: Exception) {
      cancel()
      emptyResult("The room map took too long to build")
    } finally {
      synchronized(this) { buffer.clear() }
    }
  }

  /** Dev: every spot, also those the result leaves out. Only after [finish]. */
  fun everySpot(): JSONArray = JSONArray().also { a ->
    spots.toList().forEach { s ->
      a.put(JSONObject().put("bearing", round1(s.bearing)).put("elevation", round1(s.elevation)).put("score", s.score)
        .put("windows", s.windows).put("lookWindows", s.lookWindows).put("view", s.view).put("px", s.px).put("py", s.py)
        .put("features", RoomRecorder.plain(s.features)).put("reasons", RoomRecorder.plain(s.reasons)))
    }
  }

  private fun emptyResult(error: String?) = mapOf<String, Any?>(
    "spots" to emptyList<Any>(), "flaggedCount" to 0, "uncertainCount" to 0, "views" to arrived,
    "windows" to windowsDone, "coveredDeg" to coveredBins() * 10, "coverage" to coverage(),
    "startBearing" to (startBearing ?: 0.0), "error" to error,
  )

  private fun buildResult(): Map<String, Any?> {
    val start = startBearing ?: 0.0
    val kept = spots.filter { it.windows >= MIN_WINDOWS || windowsDone < MIN_WINDOWS }
    val strong = kept.filter { it.lookWindows >= MIN_LOOK_WINDOWS }.sortedByDescending { it.score }.take(MAX_LOOK).toSet()
    val ordered = kept.sortedWith(compareBy({ if (it in strong) 0 else 1 }, { -it.score })).take(12)
    val out = ordered.mapIndexed { i, s ->
      mapOf(
        "id" to i,
        "liveId" to spots.indexOf(s),
        "bearing" to round1(s.bearing),
        "relBearing" to round1(OrientationTracker.angleDiff(s.bearing, start)),
        "elevation" to round1(s.elevation),
        "score" to (s.score * 1000).toInt() / 1000.0,
        "band" to if (s in strong) "look_closer" else "uncertain",
        "windows" to s.windows,
        "lookWindows" to s.lookWindows,
        "features" to s.features,
        "reasons" to s.reasons + listOfNotNull(if (s.windows > 1) "Found again in ${s.windows} overlapping parts of the sweep" else null),
        "cropLit" to s.cropLit,
        "cropUnlit" to s.cropUnlit,
        "cropGx" to s.cropGx, "cropGy" to s.cropGy,
        "view" to s.view, "px" to s.px, "py" to s.py,
      )
    }
    return mapOf(
      "spots" to out,
      "flaggedCount" to out.count { it["band"] == "look_closer" },
      "uncertainCount" to out.count { it["band"] == "uncertain" },
      "views" to arrived,
      "windows" to windowsDone,
      "coveredDeg" to coveredBins() * 10,
      "coverage" to coverage(),
      "startBearing" to round1(start),
    )
  }

  private fun round1(v: Double) = Math.round(v * 10) / 10.0
}
