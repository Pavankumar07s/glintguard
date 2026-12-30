package expo.modules.glint

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * Room scan: the user turns in place while the torch pulses. Views arrive with the camera's
 * world orientation; overlapping windows of [WINDOW] consecutive views go through the normal
 * glint pipeline. Each candidate gets a second look in the full-size colour picture ([LensLook]),
 * is joined with what earlier windows found (by its place in the views both have seen, else by its
 * direction), and keeps the photo and the direction of the view that shows it best. The second look
 * decides the order; what the detector finds strongest is always in the list. Python twin: tools/room.py.
 * Only a few views stay in RAM; the camera holds back when analysis falls behind.
 *
 * Threading: add()/coveredBins()/pending() on the camera thread; windows, merging and the final
 * result on the single [exec] thread (spots are only touched there).
 */
class RoomProcessor(
  private val focalPx: Double,
  given: GlintPipeline.Params,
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
    const val MAX_LOOK = 3
    /** What the result lists at most; what is left out is counted (notListed). */
    const val MAX_LIST = 20
    /** The strongest by the detector alone (look closer in [MIN_LOOK_WINDOWS] windows) are always in the list. */
    const val SURE = 5
    /** Look closer: this much like a lens ([LensLook.like], median over the views). */
    const val LOOK_LIKE = 0.60
    /** To stop the person while turning: more, and in [STOP_VIEWS] views. */
    const val STOP_LIKE = 0.75
    const val STOP_VIEWS = 4
    /**
     * Surely like a lens in one view. A bright point alone gives 1 at most, so it has some colour of its own or a dark disc too.
     * That is little: on a nearly black thing a faint tint is enough (drawn: colour 0.07 gives 1.05). So it takes [LENS_VIEWS]
     * views, and both numbers rest on one webcam in one room: in 081338 its views were 1.06 to 1.55.
     */
    const val LENS_LIKE = 1.0
    /** In one view: a little like a lens. The rim of our webcam's housing had 0.0 there when it lay [APART_PX] from the lens. */
    const val PART_LIKE = 0.30
    /** In so many views: look closer, whatever the detector says. The webcam had 4 to 7 such views, any other thing 1 at most. */
    const val LENS_VIEWS = 3
    /** In one view: the dark round disc around the point is more there than not ([LensLook.disc]). */
    const val EYE_DISC = 0.5
    /**
     * Look closer, whatever the detector says: in [LENS_VIEWS] views it has such a disc and is this much like a lens. Between what
     * we have: the lens of a phone had 0.97, the loop of a cable on a white wall 0.80 (at 0.75 it stopped the person while turning).
     */
    const val EYE_LIKE = 0.85
    /** degrees: views are taken every 5 or 6, so what the phone turned by less lies between neighbours */
    const val NEXT_VIEW = 8.0
    /** Likeness of what was only seen at the edge of the picture. */
    const val UNKNOWN = 0.3
    /** full px: two windows that point here in the same view mean the same thing */
    const val SAME_PX = 6.0
    /** full px: and this far apart in the same view they are two things, however close their directions are */
    const val APART_PX = 24.0
    /** half the side of the photo of a glint */
    const val CROP = 120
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
      val params = GlintPipeline.Params().ofRoom()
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
      listOf(b.view, b.x, b.y, b.area, b.peak, b.gain, b.litPeak, b.unlitMean, b.circularity, b.region, b.instability, b.unlitNear, b.half, b.aspect, b.x0, b.y0)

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
    var cropGx: Int = CROP, var cropGy: Int = CROP,
  ) {
    var windows = 1
    var lookWindows = 0
    /** view -> the second look; null = too near the edge to tell */
    internal val looks = HashMap<Int, LensLook?>()
    /** view -> where it is there, full px */
    val at = HashMap<Int, DoubleArray>()
    /** how good the view is that the photo and the direction come from */
    var photo = -1.0

    private fun middle(of: (LensLook) -> Double): Double? {
      val got = looks.values.filterNotNull().map(of).sorted()
      return if (got.isEmpty()) null else (got[(got.size - 1) / 2] + got[got.size / 2]) / 2
    }

    /** So much like a lens in its dark round disc it is in [LENS_VIEWS] views, 0 = not in so many. */
    val eye: Double get() =
      looks.values.filter { it != null && it.disc >= EYE_DISC }.map { it!!.like }.sortedDescending().getOrElse(LENS_VIEWS - 1) { 0.0 }

    /**
     * The median over the views. A disc in several views counts more: beside a lens there are often other glints (its rim, the
     * flash of a phone), and the views that show one of those say nothing against the lens.
     */
    val like: Double get() = middle { it.like }?.let { maxOf(it, eye) } ?: UNKNOWN
    val colour: Double get() = middle { it.colour } ?: 0.0
    /** it lies in a dark round disc, as a lens does in its housing */
    val disc: Double get() = middle { it.disc } ?: 0.0
    val clearViews: Int get() = looks.values.count { it != null }
    /** in how many views it is surely like a lens */
    val sure: Int get() = looks.values.count { it != null && it.like >= LENS_LIKE }
    /** The score of the result, 0..1. The detector's own [score] is above 0.9 for half of everything in a room. */
    val rank: Double get() = 0.35 * score + 0.65 * minOf(1.0, like)
  }

  private val params = given.ofRoom()
  private val exec = Executors.newSingleThreadExecutor()
  private val buffer = ArrayList<RoomView>() // guarded by this
  private var nextStart = 0
  private var arrived = 0
  private var dropped = 0
  private val spots = ArrayList<Spot>() // exec thread only
  private val cache = if (cacheOn) GlintPipeline.RoomCache() else null // exec thread only
  private val matrices = HashMap<Int, FloatArray>() // of every view so far, exec thread only
  private val looked = HashMap<Triple<Int, Double, Double>, LensLook?>() // windows overlap: each blob once, exec thread only
  private var frameW = 0 // exec thread only
  private var frameH = 0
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
      val t0 = System.nanoTime()
      frameW = views[0].width; frameH = views[0].height
      win.forEachIndexed { k, rv -> rv.matrix?.let { matrices[from + k] = it } }
      // in the order of the turn: a near thing that slid is one track per view, and each is compared with the view next to it
      for (t in a.tracks.sortedBy { x -> x.blobs.minOf { it.view } }) {
        if (cancelled) return
        if (t.dropped == null && t.band != "ordinary") join(from, win, t, a.scale)
      }
      Log.i(TAG, "window $from ${a.ms} looks ${(System.nanoTime() - t0) / 1_000_000}")
    } catch (e: Throwable) { // incl. OutOfMemoryError: never kill the worker silently
      Log.e(TAG, "window $from failed", e)
    } finally {
      windowsDone++
      releaseBefore(from + STRIDE)
      cache?.dropBefore(from + STRIDE)
      looked.keys.removeAll { it.first < from + STRIDE }
      if (!cancelled) onWindow(live())
    }
  }

  /**
   * The spots, each lens once: while the sweep ran, two could begin that only later views show to be one. The one known from
   * more views stays, or the first.
   */
  private fun once(): List<Spot> {
    val lenses = spots.filter { it.sure > 0 }.sortedByDescending { it.sure }.map { it to asLens(it.at, it.looks) }
    val twice = lenses.filterIndexed { i, (_, it) -> lenses.take(i).any { (_, more) -> apart(more, it) < MERGE_DEG } }.map { it.first }.toSet()
    return spots.filter { it !in twice }
  }

  /** Seen in one window only: mostly chance, unless it looks like a lens. */
  private fun kept(): List<Spot> =
    once().filter { it.windows >= MIN_WINDOWS || windowsDone < MIN_WINDOWS || it.like >= LOOK_LIKE }

  /**
   * What the result calls "look closer": the detector says so in several windows and it is like a lens, or it is surely like a
   * lens in several views. The second way is for a lens that slides: no window sees it stay in its place, so the detector never says it.
   */
  private fun strong(): List<Spot> =
    once().filter { it.windows >= MIN_WINDOWS && it.lookWindows >= MIN_LOOK_WINDOWS || it.sure >= LENS_VIEWS || it.eye >= EYE_LIKE }
      .filter { it.like >= LOOK_LIKE }
      .sortedByDescending { it.rank }.take(MAX_LOOK)

  /** What is worth stopping the person for, while the sweep runs. */
  private fun stops(): List<Spot> = strong().filter { it.like >= STOP_LIKE && it.clearViews >= STOP_VIEWS }

  /** What the result holds, in its order. The second look orders the list; it never takes out what the detector itself found strongest. */
  private fun listed(): List<Spot> {
    val strong = strong().toSet()
    val kept = kept()
    val order = compareBy<Spot>({ if (it in strong) 0 else 1 }, { -it.rank })
    val sure = kept.filter { it.lookWindows >= MIN_LOOK_WINDOWS }.sortedByDescending { it.score }.take(SURE).toSet() + strong
    val rest = kept.filter { it !in sure }.sortedWith(order).take(maxOf(0, MAX_LIST - sure.size))
    return (sure + rest).sortedWith(order)
  }

  /**
   * The spots the final result would list now, by the same rules as [buildResult]; "look" is stricter than there, because it
   * interrupts the person. Reads only. The id is the spot's place in [spots], which only ever grows, so it stays the same for
   * the whole sweep (and is "liveId" in the result).
   */
  private fun live(): Live {
    val stops = stops()
    val asked = synchronized(this) { nextStart / STRIDE }
    return Live(
      stops.size,
      listed().map { mapOf("id" to spots.indexOf(it), "bearing" to round1(it.bearing), "elevation" to round1(it.elevation), "look" to (it in stops)) },
      windowsDone, maxOf(asked, windowsDone),
    )
  }

  private fun direction(view: Int, x: Double, y: Double): Pair<Double, Double>? =
    matrices[view]?.let { OrientationTracker.pixelToAngles(it, x, y, frameW, frameH, focalPx) }

  /** 1 = the phone pointed the same way in both views (cosine of the angle between them). */
  private fun alike(a: FloatArray, b: FloatArray): Float = a[2] * b[2] + a[5] * b[5] + a[8] * b[8]

  /**
   * One lens, however many glints the windows make of it: the rim of a housing beside it must not decide which spot it is. So the
   * views in which it is surely like a lens go first. -> the spot that is this lens, and the spots that are surely another one.
   */
  private fun sameLens(it: Map<Int, DoubleArray>): Pair<Spot?, Set<Spot>> {
    class Lens(val d: Double, val views: Int, val q: Spot)
    val lenses = spots.mapNotNull { q -> q.sure.let { n -> if (n == 0) null else Lens(apart(asLens(q.at, q.looks), it), n, q) } }
    val near = lenses.filter { x -> x.d < MERGE_DEG }.minWithOrNull(compareBy<Lens>({ x -> x.d }, { x -> -x.views }))
    return near?.q to lenses.filter { x -> x.d == Double.POSITIVE_INFINITY }.map { x -> x.q }.toSet()
  }

  /** view -> where it is there, and how much like a lens: only the views in which it is at least a little like one. */
  private fun asLens(at: Map<Int, DoubleArray>, looks: Map<Int, LensLook?>): Map<Int, DoubleArray> =
    at.mapNotNull { (k, xy) -> looks[k]?.takeIf { it.like >= PART_LIKE }?.let { k to doubleArrayOf(xy[0], xy[1], it.like) } }.toMap()

  /**
   * Degrees between two lenses, by the views in which each is surely one ([asLens]). In a view that both have, the picture itself
   * says it: the same point is one lens (0), two points are two (infinite). Two points in a view are also two when they are only
   * a little like a lens there, but clearly apart: of two lenses side by side, each can be the brighter one from another side.
   */
  private fun apart(a: Map<Int, DoubleArray>, b: Map<Int, DoubleArray>): Double {
    val both = b.keys.filter { it in a }.map { k ->
      val one = a.getValue(k); val two = b.getValue(k)
      hypot(one[0] - two[0], one[1] - two[1]) to minOf(one[2], two[2])
    }
    val sure = both.filter { it.second >= LENS_LIKE }.map { it.first }
    if (sure.isNotEmpty()) return if (sure.min() < SAME_PX) 0.0 else Double.POSITIVE_INFINITY
    if (both.any { it.first >= APART_PX }) return Double.POSITIVE_INFINITY
    val one = a.filter { (k, v) -> v[2] >= LENS_LIKE && k in matrices }; val two = b.filter { (k, v) -> v[2] >= LENS_LIKE && k in matrices }
    if (one.isEmpty() || two.isEmpty()) return MERGE_DEG // the phone's direction is not known: not to be told
    return two.minOf { (j, xy) ->
      val (bearing, elevation) = direction(j, xy[0], xy[1])!!
      val (be, ee) = expected(one, j, bearing)
      angularSep(be, ee, bearing, elevation)
    }
  }

  /**
   * Where a lens that was seen in some views should be in view [j]. A near thing slides against the turn, because the arm moves
   * the phone (our webcam: 2 to 3 degrees per view, at most as much as the turn). It goes on as it did between the views it was
   * seen in; after a single view that is not known, and in the next one any slide will do: the one to [bearing].
   */
  private fun expected(seen: Map<Int, DoubleArray>, j: Int, bearing: Double): Pair<Double, Double> {
    fun turn(a: Int, b: Int) =
      OrientationTracker.angleDiff(OrientationTracker.forward(matrices.getValue(a)).first, OrientationTracker.forward(matrices.getValue(b)).first)
    fun of(k: Int) = direction(k, seen.getValue(k)[0], seen.getValue(k)[1])!!
    val i = seen.keys.minBy { abs(turn(j, it)) }
    val h = seen.keys.maxBy { abs(turn(i, it)) }
    val (b, e) = of(i)
    val slide = when {
      abs(turn(i, h)) > 1 -> OrientationTracker.angleDiff(b, of(h).first) / turn(i, h)
      abs(turn(j, i)).let { it > 1 && it <= NEXT_VIEW } -> OrientationTracker.angleDiff(bearing, b) / turn(j, i)
      else -> 0.0
    }
    return b + slide.coerceIn(-1.0, 0.0) * turn(j, i) to e
  }

  /**
   * Which spot is this? A near thing changes its direction while the arm turns, and a shine beside a lens has nearly its
   * direction. So first by the views that both were seen in: the same place there = the same thing, clearly another place =
   * another thing. Only without such views by direction, from where the phone pointed most alike.
   */
  private fun same(at: Map<Int, DoubleArray>, others: Set<Spot>): Spot? {
    var best: Spot? = null; var bestD = 1.0
    for (q in spots) {
      if (q in others) continue
      val both = at.keys.filter { it in q.at }.map { k -> hypot(q.at.getValue(k)[0] - at.getValue(k)[0], q.at.getValue(k)[1] - at.getValue(k)[1]) }.sorted()
      val d = if (both.isNotEmpty()) {
        if (both[0] < SAME_PX) both[0] / SAME_PX * 0.5
        else 0.5 + 0.5 * (both[(both.size - 1) / 2] + both[both.size / 2]) / 2 / APART_PX
      } else {
        var most = -2f; var i = -1; var j = -1 // no angles here: a room can have 150 spots
        for (a in q.at.keys) for (b in at.keys) {
          val s = alike(matrices[a] ?: continue, matrices[b] ?: continue)
          if (s > most) { most = s; i = a; j = b }
        }
        val one = q.at[i]?.let { direction(i, it[0], it[1]) } ?: continue
        val two = at[j]?.let { direction(j, it[0], it[1]) } ?: continue
        0.5 + 0.5 * angularSep(one.first, one.second, two.first, two.second) / MERGE_DEG
      }
      if (d < bestD) { best = q; bestD = d }
    }
    return best
  }

  /** Adds what one window says about one glint to the spots. */
  private fun join(window: Int, win: List<RoomView>, t: GlintPipeline.Track, scale: Double) {
    val top = t.blobs.maxByOrNull { it.peak } ?: return
    val (b, el) = direction(window + top.view, top.x / scale, top.y / scale) ?: return // no orientation: can't place it in the room
    val look = t.band == "look_closer"
    val looks = LinkedHashMap<Int, LensLook?>(); val at = HashMap<Int, DoubleArray>()
    for (c in t.blobs) {
      val v = win.getOrNull(c.view)?.view ?: continue
      val k = window + c.view
      val key = Triple(k, c.x, c.y)
      if (key !in looked) {
        val reach = (c.half / scale + 6).coerceIn(LensLook.REACH, LensLook.MAX_REACH)
        looked[key] = LensLook.at(v.lit, v.width, v.height, c.x / scale, c.y / scale, reach)
      }
      val one = looked[key]
      looks[k] = one
      at[k] = if (one != null) doubleArrayOf(one.x, one.y) else doubleArrayOf(c.x / scale, c.y / scale)
    }

    val sure = looks.values.any { it != null && it.like >= LENS_LIKE }
    val (lens, others) = if (sure) sameLens(asLens(at, looks)) else null to emptySet()
    var q = lens ?: same(at, others)
    if (q == null) {
      q = Spot(b, el, t.score, t.features, t.reasons, null, null, window, window + top.view, top.x / scale, top.y / scale)
      if (look) q.lookWindows = 1
      spots.add(q)
    } else {
      if (q.lastWindow != window) {
        q.windows++
        if (look) q.lookWindows++
        q.lastWindow = window
      } else if (look && q.lookWindows == 0) {
        q.lookWindows = 1
      }
      if (t.score > q.score) { q.score = t.score; q.features = t.features; q.reasons = t.reasons }
    }

    // The best look at each view. The best view gives the photo, the place and the direction: the point clear, and so far from
    // the edge that the whole photo fits
    var better = false
    for ((k, one) in looks) {
      val had = q.looks[k]
      if (k !in q.at || one != null && (had == null || one.like > had.like)) q.at[k] = at.getValue(k)
      if (had != null && (one == null || one.like <= had.like)) continue
      q.looks[k] = one
      val (x, y) = at.getValue(k)
      val inside = (minOf(minOf(x, y), minOf(frameW - 1 - x, frameH - 1 - y)) / CROP).coerceIn(0.0, 1.0)
      val good = inside * (0.05 + (one?.like ?: 0.0))
      if (good <= q.photo) continue
      val (bearing, elevation) = direction(k, x, y) ?: continue
      q.photo = good; q.view = k; q.px = x; q.py = y
      q.bearing = bearing; q.elevation = elevation
      better = true
    }
    val v = win.getOrNull(q.view - window)?.view
    if ((better || q.cropLit == null) && v != null) {
      val x = q.px.toInt(); val y = q.py.toInt()
      q.cropLit = GlintPipeline.crop(v.lit, v.width, v.height, x, y, CROP)
      q.cropUnlit = GlintPipeline.crop(v.unlit, v.width, v.height, x, y, CROP)
      val (gx, gy) = GlintPipeline.cropOffset(v.width, v.height, x, y, CROP)
      q.cropGx = gx; q.cropGy = gy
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
        .put("like", s.like).put("colour", s.colour).put("rank", s.rank).put("clearViews", s.clearViews)
        .put("looks", JSONObject().also { o ->
          s.looks.toSortedMap().forEach { (k, one) ->
            o.put(k.toString(), if (one == null) JSONObject.NULL else JSONArray().put(round1(one.x)).put(round1(one.y)).put(round3(one.like)).put(round3(one.pin)).put(round3(one.colour)).put(round3(one.disc)))
          }
        })
        .put("features", RoomRecorder.plain(s.features)).put("reasons", RoomRecorder.plain(s.reasons)))
    }
  }

  private fun emptyResult(error: String?) = mapOf<String, Any?>(
    "spots" to emptyList<Any>(), "flaggedCount" to 0, "uncertainCount" to 0, "views" to arrived,
    "notListed" to 0, "windows" to windowsDone, "coveredDeg" to coveredBins() * 10, "coverage" to coverage(),
    "startBearing" to (startBearing ?: 0.0), "error" to error,
  )

  private fun buildResult(): Map<String, Any?> {
    val start = startBearing ?: 0.0
    val strong = strong().toSet()
    val ordered = listed()
    val out = ordered.mapIndexed { i, s ->
      mapOf(
        "id" to i,
        "liveId" to spots.indexOf(s),
        "bearing" to round1(s.bearing),
        "relBearing" to round1(OrientationTracker.angleDiff(s.bearing, start)),
        "elevation" to round1(s.elevation),
        // the order of the list; the detector's own score is in the features
        "score" to round3(s.rank),
        "band" to if (s in strong) "look_closer" else "uncertain",
        "windows" to s.windows,
        "lookWindows" to s.lookWindows,
        "features" to s.features + mapOf("lens" to round3(s.like), "colour" to round3(s.colour), "disc" to round3(s.disc), "clearViews" to s.clearViews, "detector" to round3(s.score)),
        "reasons" to s.reasons + listOfNotNull(if (s.windows > 1) "Found again in ${s.windows} overlapping parts of the sweep" else null),
        "cropLit" to s.cropLit,
        "cropUnlit" to s.cropUnlit,
        "cropGx" to s.cropGx, "cropGy" to s.cropGy,
        "view" to s.view, "px" to s.px, "py" to s.py,
        // [view, px, py] of every view it was seen in: the picture of the room can show it from another one than [view]
        "sights" to s.at.entries.sortedBy { it.key }.map { (k, xy) -> listOf(k, xy[0], xy[1]) },
      )
    }
    return mapOf(
      "spots" to out,
      "flaggedCount" to out.count { it["band"] == "look_closer" },
      "uncertainCount" to out.count { it["band"] == "uncertain" },
      "notListed" to spots.size - out.size,
      "views" to arrived,
      "windows" to windowsDone,
      "coveredDeg" to coveredBins() * 10,
      "coverage" to coverage(),
      "startBearing" to round1(start),
    )
  }

  private fun round1(v: Double) = Math.round(v * 10) / 10.0
  private fun round3(v: Double) = Math.round(v * 1000) / 1000.0
}
