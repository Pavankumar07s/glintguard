package expo.modules.glint

import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.hypot

/**
 * Room scan: the user turns in place while the torch pulses. Views arrive with the camera's
 * world orientation; overlapping windows of [WINDOW] consecutive views go through the normal
 * glint pipeline (alignment, torch residual, persistence, drift, crowding...). Each candidate is
 * turned into a world direction (bearing / elevation) and merged with earlier ones by angle.
 * Only a few views are held in RAM at a time, so a full 360° sweep fits in memory.
 */
class RoomProcessor(
  private val focalPx: Double,
  private val params: GlintPipeline.Params,
  private val onCandidates: (Int, Int) -> Unit, // (look closer, uncertain) so far
) {
  companion object {
    const val WINDOW = 5
    const val STRIDE = 2
    const val MERGE_DEG = 3.5
    private const val TAG = "RoomProcessor"
  }

  class RoomView(val view: ViewPair, val matrix: FloatArray?)

  class Spot(
    var bearing: Double, var elevation: Double, var score: Double, var band: String,
    var features: Map<String, Any>, var reasons: List<String>,
    var cropLit: String?, var cropUnlit: String?,
  ) {
    var windows = 1
    var lookWindows = 0
  }

  private val exec = Executors.newSingleThreadExecutor()
  private val buffer = ArrayList<RoomView>() // guarded by this
  private var nextStart = 0 // index (in arrival order) of the next window's first view
  private var arrived = 0
  private var dropped = 0 // views removed from the front of buffer
  private val spots = ArrayList<Spot>() // touched on exec only
  @Volatile var windowsDone = 0; private set
  @Volatile var startBearing: Double? = null; private set
  private val covered = BooleanArray(36)

  fun coveredBins(): Int = synchronized(covered) { covered.count { it } }

  fun add(v: ViewPair, matrix: FloatArray?) {
    matrix?.let {
      val (b, _) = OrientationTracker.forward(it)
      if (startBearing == null) startBearing = b
      synchronized(covered) { covered[((b / 10).toInt()) % 36] = true }
    }
    synchronized(this) {
      buffer.add(RoomView(v, matrix))
      arrived++
      // schedule every complete window that isn't scheduled yet
      while (nextStart + WINDOW <= arrived) {
        val from = nextStart
        nextStart += STRIDE
        exec.execute { runWindow(from, WINDOW) }
      }
    }
  }

  private fun windowViews(from: Int, n: Int): List<RoomView> = synchronized(this) {
    val i0 = from - dropped
    if (i0 < 0 || i0 + n > buffer.size) emptyList() else buffer.subList(i0, i0 + n).toList()
  }

  private fun releaseBefore(index: Int) = synchronized(this) {
    while (dropped < index && buffer.isNotEmpty()) { buffer.removeAt(0); dropped++ }
  }

  private fun runWindow(from: Int, n: Int) {
    val win = windowViews(from, n)
    if (win.size < 2) return
    try {
      val scan = Scan("room_w$from", System.currentTimeMillis())
      win.forEachIndexed { k, rv ->
        val v = rv.view
        scan.views.add(ViewPair(k, v.width, v.height, v.lit, v.unlit, v.meta, v.lit2))
      }
      val a = GlintPipeline.analyze(scan, params)
      val v0 = win[0]
      val m = v0.matrix
      for (t in a.tracks) {
        if (t.dropped != null || t.band == "ordinary") continue
        val x = t.x0 / a.scale; val y = t.y0 / a.scale
        val (b, el) = if (m != null) OrientationTracker.pixelToAngles(m, x, y, v0.view.width, v0.view.height, focalPx) else (0.0 to 0.0)
        merge(b, el, t, v0.view, x, y)
      }
    } catch (e: Exception) {
      Log.e(TAG, "window $from failed", e)
    } finally {
      windowsDone++
      // views before the next window's start are no longer needed
      releaseBefore(from + STRIDE)
      onCandidates(spots.count { it.band == "look_closer" }, spots.count { it.band == "uncertain" })
    }
  }

  private fun merge(b: Double, el: Double, t: GlintPipeline.Track, v0: ViewPair, x: Double, y: Double) {
    val near = spots.minByOrNull { hypot(OrientationTracker.angleDiff(it.bearing, b), it.elevation - el) }
    val d = near?.let { hypot(OrientationTracker.angleDiff(it.bearing, b), it.elevation - el) } ?: 1e9
    val look = t.band == "look_closer"
    if (near != null && d < MERGE_DEG) {
      near.windows++
      if (look) near.lookWindows++
      if (t.score > near.score) {
        near.score = t.score; near.features = t.features; near.reasons = t.reasons
        near.cropLit = GlintPipeline.crop(v0.lit, v0.width, v0.height, x.toInt(), y.toInt(), 120)
        near.cropUnlit = GlintPipeline.crop(v0.unlit, v0.width, v0.height, x.toInt(), y.toInt(), 120)
        // keep the direction of the best detection
        near.bearing = b; near.elevation = el
      }
      if (look) near.band = "look_closer"
    } else {
      spots.add(Spot(b, el, t.score, t.band, t.features, t.reasons,
        GlintPipeline.crop(v0.lit, v0.width, v0.height, x.toInt(), y.toInt(), 120),
        GlintPipeline.crop(v0.unlit, v0.width, v0.height, x.toInt(), y.toInt(), 120)).also { if (look) it.lookWindows = 1 })
    }
  }

  /** Flush: analyse a final partial-overlap window, wait for the queue, return the room result. */
  fun finish(): Map<String, Any?> {
    // Let scheduled windows finish, then analyse the views no window covered yet (2-4 of them),
    // or the whole sweep if it was shorter than one window.
    exec.execute {
      val (from, n) = synchronized(this) {
        val coveredUpTo = if (nextStart == 0) 0 else nextStart - STRIDE + WINDOW
        if (arrived > coveredUpTo) dropped to (arrived - dropped) else 0 to 0
      }
      if (n >= 2) runWindow(from, n)
    }
    exec.shutdown()
    exec.awaitTermination(60, TimeUnit.SECONDS)
    val start = startBearing ?: 0.0
    val out = spots
      .sortedWith(compareBy({ if (it.band == "look_closer") 0 else 1 }, { -it.score }))
      .take(12)
      .mapIndexed { i, s ->
        mapOf(
          "id" to i,
          "bearing" to round1(s.bearing),
          "relBearing" to round1(OrientationTracker.angleDiff(s.bearing, start)),
          "elevation" to round1(s.elevation),
          "score" to (s.score * 1000).toInt() / 1000.0,
          "band" to s.band,
          "windows" to s.windows,
          "lookWindows" to s.lookWindows,
          "features" to s.features,
          "reasons" to s.reasons + listOfNotNull(if (s.windows > 1) "Found again in ${s.windows} overlapping parts of the sweep" else null),
          "cropLit" to s.cropLit,
          "cropUnlit" to s.cropUnlit,
        )
      }
    val bins = synchronized(covered) { covered.map { it } }
    return mapOf(
      "spots" to out,
      "flaggedCount" to out.count { it["band"] == "look_closer" },
      "uncertainCount" to out.count { it["band"] == "uncertain" },
      "views" to arrived,
      "windows" to windowsDone,
      "coveredDeg" to bins.count { it } * 10,
      "coverage" to bins,
      "startBearing" to round1(start),
    )
  }

  private fun round1(v: Double) = Math.round(v * 10) / 10.0
}

