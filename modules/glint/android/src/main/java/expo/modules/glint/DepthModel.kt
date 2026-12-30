package expo.modules.glint

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import com.google.ai.edge.litert.Accelerator
import com.google.ai.edge.litert.CompiledModel
import com.google.ai.edge.litert.TensorBuffer
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Rect
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.max
import kotlin.math.min

/**
 * Depth Anything 3 Small on the graphics chip (docs/ROOM3D.md): from one view, how far everything in it is. It says DEPTH, straight
 * ahead of the camera, up to an unknown scale; far things have large numbers (its head ends in exp, and its paper builds points as
 * place + depth * ray). [DepthMath.sign] checks that against the room all the same.
 *
 * It is loaded for one [Job] and let go of right after. Every reason not to use it means only that the room gets no real shape.
 * Its speed on the A52s has not been measured. The runtime is the one LiteRT-LM brings along (build.gradle).
 */
internal object DepthModel {
  private const val TAG = "GlintDepth"
  /** What the file takes: 1 x 3 x 896 x 504, red, green, blue, less the mean and by the spread of ImageNet. */
  private const val IN_W = 504
  private const val IN_H = 896
  private val MEAN = floatArrayOf(0.485f, 0.456f, 0.406f)
  private val SPREAD = floatArrayOf(0.229f, 0.224f, 0.225f)
  /** Kept at half that: 252 x 448, a third of a degree a cell. */
  private const val LESS = 2

  /** From the end of the turn until it is over or given up. Measured on the A52s: 4.3 s to load, then 1.1 s a view. */
  const val LIMIT_MS = 24_000L
  /**
   * From here on it never runs: "the platform has done everything to reduce power", and next parts of the phone are switched off. One
   * step below (SEVERE) the phone is slowed down, which is what a sweep leaves it at, and the camera and the torch of the next one
   * still work there. Measured on the A52s at SEVERE, camera closed: two runs from 41.7 and 40.1 degrees of skin, at most 1.3 more, back
   * within 20 s, the status stayed. Not measured: a run that begins at 43 or 44. It is asked again before every view.
   */
  private const val TOO_HOT = PowerManager.THERMAL_STATUS_CRITICAL
  /** Free memory it needs: the file is 55 MB, the graphics chip's copy and its work several times that. An estimate. */
  private const val NEEDS_BYTES = 800_000_000L
  /**
   * At most this part of a view's width from one view to the next, by where they really look, the best first. A view is all of the
   * frame, on the A52s 56 degrees wide: so 40 and 44 degrees. Neighbours that share nothing have no common size: a wall gets two distances there. The middle of the frame alone (43
   * degrees, sharper) needs 13 to 15 views; on a real room its map was not better than that of 10 whole ones.
   */
  private val STEPS = doubleArrayOf(0.71, 0.79)
  /** How finely [choose] looks for the most even row. */
  private const val EVEN_DEG = 0.5
  /** The part of a full turn that may be missing between two views before it counts as not turned. */
  private const val OPEN_DEG = 36.0
  /**
   * After so many tries that ended badly, or never ended, one way of running it isn't used again (the next one is, then none). Only
   * one where it has never yet ended well: a crash in a graphics driver takes the whole app with it.
   */
  private const val TRIES = 2
  /** The ways of running it, the best first: the chip's own (half) precision, then the full one. */
  private const val WAYS = 2
  /** The part of the time left that is planned with: views get slower as the phone gets warm. */
  private const val RESERVE = 0.85
  /** Too slow stays true this long; on a warm phone it says little. */
  private const val SLOW_MS = 7 * 24 * 3600_000L
  private const val SLOW_WARM_MS = 3600_000L
  /**
   * What is left of its time when the picture isn't wanted any more: enough for a few more views, short for a person who waits.
   * It runs from the end of the load; the load itself gets [HURRY_LOAD_MS], for without it all of the work is lost.
   */
  private const val HURRY_MS = 4_000L
  private const val HURRY_LOAD_MS = 8_000L
  /** A run says something about the speed of the phone only if it had this part of the whole limit. */
  private const val FULL = 0.9
  /** The next way is tried in the same sweep only with this part of the limit left. Else the next sweep begins with it. */
  private const val AGAIN = 0.5
  /** So long a job waits for the one before to let go of the chip; and after so long that one counts as hanging. */
  private const val GATE_MS = 3_000L
  private const val HANGS_MS = LIMIT_MS + 10_000L
  /** A run that was stopped still helps with so many views in a row. The others are a direction that is not known. */
  private const val PART_VIEWS = 4
  /** Neighbours this part of a view apart, or less, see enough of the same. */
  private const val LINKED = 0.85
  /** So many views that are the same everywhere, and more than half of them: not flat walls but a chip that can't do it. */
  private const val FLAT_VIEWS = 3
  /** Before a way that has never yet ended well: JS needs a moment to store the finds, and a crash would take the app with it. */
  private const val STORE_MS = 700L
  private const val KNOWN = "depth.known"

  class Shot(val view: Int, val bearing: Double, val jpeg: ByteArray, val w: Int, val h: Int, val focalPx: Double) {
    /** Degrees it is wide. */
    val wide get() = 2 * atan(w / 2.0 / focalPx) * 180 / PI
  }

  /** [z] = depth, [w] x [h], and the focal lengths in its cells. */
  class Seen(val view: Int, val bearing: Double, val z: FloatArray, val w: Int, val h: Int, val fx: Double, val fy: Double) {
    /** Degrees it is wide. */
    val wide get() = 2 * atan(w / 2.0 / fx) * 180 / PI
  }

  /** For [Job]; anything but the defaults is for tuning (roomRebuild). */
  class Options(
    val ignoreHeat: Boolean = false, val limitMs: Long = LIMIT_MS, /** 0 = as many as there is time for */ val views: Int = 0,
    val cpu: Boolean = false, val fp32: Boolean = false,
  )

  // ---------------------------------------------------------------- may it run

  private fun prefs(ctx: Context) = ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE)

  /** What earlier runs of this very app and model file showed. A new version of either starts afresh. */
  private class Known(val key: String) {
    /** Which of [WAYS] is used; [WAYS] = none works. */
    var way = 0
    /** Tries of this way that have not ended well (yet). */
    var tried = 0
    /** Wall clock: when a try began that has not ended. 0 = none. */
    var began = 0L
    /** This way has ended well before. */
    var well = false
    /** Wall clock: until then it counts as too slow. */
    var slowUntil = 0L

    /** After an error, a crash or nonsense in the numbers. Never because its views don't fit each other: that is the room, or our sums. */
    fun worse() { way++; tried = 0; began = 0; well = false }
    fun spent() = tried >= (if (well) TRIES else 1)
  }

  private fun known(ctx: Context): Known {
    // the install time and not the version number: two builds of one version can differ
    val key = "${ctx.packageManager.getPackageInfo(ctx.packageName, 0).lastUpdateTime} ${ModelCatalog.depth.id}"
    val k = Known(key)
    val j = runCatching { JSONObject(prefs(ctx).getString(KNOWN, null) ?: "") }.getOrNull() ?: return k
    if (j.optString("key") != key) return k
    k.way = j.optInt("way")
    k.tried = j.optInt("tried")
    k.well = j.optBoolean("well")
    k.slowUntil = j.optLong("slowUntil")
    k.began = j.optLong("began")
    if (k.began > 0 && (!gate.isLocked || gate.isHeldByCurrentThread)) { // nothing is at work, so the app ended with it
      if (innocent(ctx, k.began)) k.tried = max(0, k.tried - 1) else if (k.spent()) k.worse()
      k.began = 0
      keep(ctx, k)
    }
    return k
  }

  /** The app ended after [since] because somebody closed it or the memory was needed, not through a crash. Not known = false. */
  private fun innocent(ctx: Context, since: Long): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    val ends = runCatching {
      (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getHistoricalProcessExitReasons(null, 0, 10)
    }.getOrNull() ?: return false
    val first = ends.filter { it.timestamp >= since }.minByOrNull { it.timestamp } ?: return false
    return when (first.reason) {
      ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED, ApplicationExitInfo.REASON_LOW_MEMORY -> true
      ApplicationExitInfo.REASON_SIGNALED -> first.status == 9 // SIGKILL: how some phones make room
      else -> false
    }
  }

  /** On the disk before it goes on: a crash in a graphics driver takes the app with it. */
  private fun keep(ctx: Context, k: Known) {
    val j = JSONObject().put("key", k.key).put("way", k.way).put("tried", k.tried).put("well", k.well).put("slowUntil", k.slowUntil)
      .put("began", k.began)
    prefs(ctx).edit().putString(KNOWN, j.toString()).commit()
  }

  /** The file is new: it may be tried again. */
  fun forgive(ctx: Context) { prefs(ctx).edit().remove(KNOWN).commit() }

  private fun heat(ctx: Context) = DeviceState.thermal(ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)

  private fun memory(ctx: Context) = ActivityManager.MemoryInfo().also {
    (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it)
  }

  /**
   * Null = it can run now. Else why not: absent, unsupported, failed, slow, hot, memory. [cool] = only on a phone that isn't slowed
   * down by its heat any more: for what nobody waits for ([RoomLater]).
   */
  fun whyNot(ctx: Context, ignoreHeat: Boolean = false, cool: Boolean = false): String? {
    val m = memory(ctx)
    val k = known(ctx)
    val slow = k.slowUntil - System.currentTimeMillis()
    return when {
      !LlmEngine.supported || (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).isLowRamDevice -> "unsupported"
      !ModelStore.isInstalled(ctx, ModelCatalog.depth) -> "absent"
      !ignoreHeat && k.way >= WAYS -> "failed"
      taken.let { it > 0 && SystemClock.elapsedRealtime() - it > HANGS_MS } -> "failed" // it hangs, until the app is started again
      !ignoreHeat && slow in 1..SLOW_MS -> "slow" // more than that: the clock was changed
      !ignoreHeat && heat(ctx) >= (if (cool) PowerManager.THERMAL_STATUS_SEVERE else TOO_HOT) -> "hot"
      m.lowMemory || m.availMem < NEEDS_BYTES -> "memory"
      else -> null
    }
  }

  /** Shape = TS DepthStatus. */
  fun status(ctx: Context): Map<String, Any?> {
    val s = ModelCatalog.depth
    val why = whyNot(ctx)
    val now = ModelStore.current?.takeIf { it["modelId"] == s.id }
    return mapOf(
      "supported" to (why != "unsupported"), "installed" to ModelStore.isInstalled(ctx, s), "whyNot" to why, "later" to RoomLater.pictureId,
      "floor" to RoomFloor.news, "floorShare" to RoomFloor.share,
      "name" to s.name, "maker" to s.maker, "bytes" to s.bytes.toDouble(), "partialBytes" to ModelStore.partialBytes(ctx, s).toDouble(),
      "license" to s.license, "licenseUrl" to s.licenseUrl,
      "downloading" to now?.let { mapOf("bytes" to it["bytes"], "total" to it["total"]) },
      "freeBytes" to ModelStore.freeBytes(ctx).toDouble(), "metered" to ModelStore.metered(ctx),
    )
  }

  // ---------------------------------------------------------------- the work

  /** One at a time: a run that was given up may still be letting go of the chip. */
  private val gate = ReentrantLock()

  /** The views a run would take if it had all the time it wants: what has to be kept for one that comes later. */
  fun wanted(shots: List<Shot>): List<Shot> = if (shots.isEmpty()) shots else round(shots).let { s -> choose(s, STEPS[0] * s[0].wide).map { s[it] } }

  /** When the run that has it began. 0 = nobody has it. */
  @Volatile private var taken = 0L

  /** One room. Its time runs from the moment it is made. */
  class Job(ctx: Context, private val o: Options = Options()) {
    private val ctx = ctx.applicationContext
    private val born = SystemClock.elapsedRealtime()
    private val over = CountDownLatch(1)
    @Volatile private var cancelled = false
    @Volatile private var hurried = false
    @Volatile private var loaded = false
    /** This run has nearly the whole limit: only then does running out of it mean that the phone is slow. */
    @Volatile private var full = false
    @Volatile private var limit = o.limitMs
    @Volatile private var out: List<Seen>? = null
    @Volatile private var plan = 0
    /** A way asked for by hand says nothing about the usual one. */
    private val byHand = o.cpu || o.fp32
    private val done = CopyOnWriteArrayList<Seen>()
    private val log = JSONObject()

    /** Why there is no depth, or not of every direction: hot, memory, failed, slow, time, cancelled. Null = nothing went wrong. */
    @Volatile var why: String? = null
      private set

    /** For the log line of the band. A copy: a run that was given up may still be ending on its own thread. */
    fun told() = synchronized(log) { JSONObject(log.toString()) }

    fun leftMs() = if (over.count == 0L) 0L else max(0L, born + limit - SystemClock.elapsedRealtime())

    /** 0..1 */
    fun share() = if (over.count == 0L) 1.0 else if (plan == 0) 0.0 else min(1.0, done.size.toDouble() / plan)

    /** Nobody wants it any more. */
    fun cancel() {
      cancelled = true
      if (why == null) why = "cancelled"
      over.countDown()
    }

    /** Someone waits: what it can still do in a moment, and then what it has. */
    fun hurry() {
      if (hurried) return
      hurried = true
      sooner()
    }

    private fun sooner() {
      limit = min(o.limitMs, SystemClock.elapsedRealtime() - born + if (loaded) HURRY_MS else HURRY_LOAD_MS)
    }

    /** The time is up and nothing came of it. */
    private fun late() = if (!hurried && full) "slow" else "time"

    fun start(shots: List<Shot>) {
      if (cancelled) return
      Thread({
        Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT)
        try {
          if (!gate.tryLock(min(leftMs(), GATE_MS), TimeUnit.MILLISECONDS)) throw Stop("failed", "the one before is not over")
          try {
            taken = SystemClock.elapsedRealtime()
            work(shots)
          } finally {
            taken = 0
            gate.unlock()
          }
        } catch (e: Throwable) { // incl. OutOfMemoryError and a missing library
          failed(e)
        } finally {
          over.countDown()
        }
      }, "glint-depth").start()
    }

    private fun failed(e: Throwable) {
      val what = if (e is Stop) e.message else "${e.javaClass.simpleName} ${e.message?.take(120)}"
      if (why == null) why = (e as? Stop)?.kind ?: if (e is OutOfMemoryError) "memory" else "failed"
      synchronized(log) { log.put("why", what) }
      Log.w(TAG, "stopped: $what")
    }

    /** Waits until it is over, cancelled or its time is up. Null = no depth this time. [onTick] now and then, for the progress. */
    fun await(onTick: () -> Unit): List<Seen>? {
      while (!over.await(250, TimeUnit.MILLISECONDS)) {
        if (leftMs() == 0L) { // a view that has begun can't be stopped: it ends by itself, unused
          val some = part()
          if (why == null) why = if (some == null) late() else "time"
          out = some
          over.countDown()
          break
        }
        onTick()
      }
      return if (cancelled) null else out
    }

    private inner class Stop(val kind: String, message: String = kind) : Exception(message)

    private fun check() {
      if (cancelled) throw Stop("cancelled")
      if (leftMs() == 0L) throw Stop("time")
      if (!o.ignoreHeat && heat(ctx) >= TOO_HOT) throw Stop("hot")
      if (memory(ctx).lowMemory) throw Stop("memory")
    }

    /** The longest row of views that each see a part of the next, if it is worth something. */
    private fun part(): List<Seen>? {
      val s = done.sortedBy { turn(it.bearing) }
      if (s.size < PART_VIEWS) return null
      fun linked(k: Int) = turn(s[(k + 1) % s.size].bearing - s[k].bearing) <= LINKED * (s[k].wide + s[(k + 1) % s.size].wide) / 2
      val breaks = s.indices.filter { !linked(it) }
      if (breaks.isEmpty()) return s
      val best = breaks.indices.map { b ->
        val from = breaks[b] + 1
        val n = (breaks[(b + 1) % breaks.size] - breaks[b] + s.size - 1) % s.size + 1
        List(n) { s[(from + it) % s.size] }
      }.maxByOrNull { it.size }
      return best?.takeIf { it.size >= PART_VIEWS }
    }

    private fun work(shots: List<Shot>) {
      if (shots.isEmpty()) throw Stop("cancelled", "no views")
      check()
      GlintPipeline.ensureOpenCv()
      while (true) {
        val k = known(ctx)
        val way = if (o.fp32) 1 else min(k.way, WAYS - 1)
        try {
          return one(shots, k, way)
        } catch (e: Stop) {
          // It ran and gave nonsense: the other way may still work, now ([one] has seen to it that there is time).
          Log.w(TAG, "way $way: ${e.message}")
          done.clear()
          plan = 0
          check()
        }
      }
    }

    /** One run in one [way]. The result is handed over before anything is let go of: that can take long, or crash. */
    private fun one(shots: List<Shot>, k: Known, way: Int) {
      val before = k.tried
      val had = leftMs()
      full = had >= FULL * LIMIT_MS
      if (!byHand) {
        k.tried = before + 1
        k.began = System.currentTimeMillis()
        keep(ctx, k)
      }
      var again = false // the next way at once, so nobody is told yet
      var bad: Throwable? = null
      var model: CompiledModel? = null
      var inputs: List<TensorBuffer> = emptyList()
      var outputs: List<TensorBuffer> = emptyList()
      if (!byHand && !k.well) Thread.sleep(STORE_MS)
      val began = SystemClock.elapsedRealtime()
      try {
        val options = CompiledModel.Options(if (o.cpu) Accelerator.CPU else Accelerator.GPU)
        if (!o.cpu && way > 0) options.gpuOptions = CompiledModel.GpuOptions(precision = CompiledModel.GpuOptions.Precision.FP32)
        val m = CompiledModel.create(ModelStore.file(ctx, ModelCatalog.depth).path, options)
        model = m
        inputs = m.createInputBuffers()
        outputs = m.createOutputBuffers()
        synchronized(log) { log.put("way", if (o.cpu) "cpu" else if (way > 0) "fp32" else "gpu").put("loadMs", SystemClock.elapsedRealtime() - began) }
        loaded = true
        if (hurried) sooner()
        views(shots, m, inputs, outputs)
        out = done.toList()
      } catch (e: Throwable) {
        bad = e
        // hot, no memory or out of time: what there is may do. A chip that gives nonsense, or an error, gives nothing.
        if (e is Stop && e.kind != "failed" && !cancelled) out = part()
        again = e is Stop && e.kind == "failed" && !byHand && !hurried && way + 1 < WAYS && leftMs() > AGAIN * LIMIT_MS
        if (again) throw e
        if (e is Stop && e.kind == "time" && out == null && why == null) why = late()
        failed(e)
      } finally {
        if (!again) over.countDown()
        val used = SystemClock.elapsedRealtime() - began
        for (b in inputs + outputs) runCatching { b.close() }
        runCatching { model?.close() }
        // Only now is it over without a crash.
        if (!byHand) settle(k, bad, before)
        Log.i(TAG, "ran=${done.size} of $plan, over after $used ms, heat ${heat(ctx)}")
      }
    }

    /** What this run says about the next one. */
    private fun settle(k: Known, bad: Throwable?, before: Int) {
      k.began = 0
      val kind = (bad as? Stop)?.kind
      when {
        bad == null -> { k.tried = 0; k.well = true; k.slowUntil = 0 }
        kind == "failed" -> k.worse() // nonsense: no need to see it twice
        kind != null || bad is OutOfMemoryError -> { // not the chip's fault; and a view that ran says that it can
          if (done.isEmpty()) k.tried = before else { k.tried = 0; k.well = true }
          if (!hurried && full && (kind == "slow" || kind == "time" && out == null)) {
            val warm = heat(ctx) >= PowerManager.THERMAL_STATUS_MODERATE
            k.slowUntil = System.currentTimeMillis() + if (warm) SLOW_WARM_MS else SLOW_MS
          }
        }
        else -> if (k.spent()) k.worse() // an error of the runtime
      }
      keep(ctx, k)
    }

    private fun views(shots: List<Shot>, m: CompiledModel, inputs: List<TensorBuffer>, outputs: List<TensorBuffer>) {
      val times = JSONArray()
      var flat = 0
      fun view(s: Shot) {
        check()
        val t = SystemClock.elapsedRealtime()
        val (chw, crop) = picture(s)
        inputs[0].writeFloat(chw)
        m.run(inputs, outputs)
        val got = seen(s, crop, outputs[0].readFloat())
        if (even(got.z)) flat++ // one plain wall from straight ahead is that too
        if (flat >= FLAT_VIEWS && flat * 2 > done.size + 1) throw Stop("failed", "nonsense: the same everywhere")
        done.add(got)
        synchronized(log) { // [told] reads the times too
          times.put(SystemClock.elapsedRealtime() - t)
          log.put("ms", times).put("views", done.size)
        }
      }
      val order = round(shots)
      if (hurried) return row(order, ::view)
      // One after the other round the room, never one here and one there: should it have to stop, what it has hangs together.
      val wide = order[0].wide
      val best = choose(order, STEPS[0] * wide)
      plan = best.size
      view(order[best[0]])
      // The second one tells how fast it is: in the first there is work that comes only once.
      val t = SystemClock.elapsedRealtime()
      if (best.size > 1) view(order[best[1]])
      val each = max(1L, SystemClock.elapsedRealtime() - t)
      if (hurried) return row(order, ::view)
      val had = best.take(2)
      val fits = if (o.views > 0) o.views else had.size + (RESERVE * leftMs() / each).toInt()
      val ways = STEPS.map { choose(order, it * wide, had) }
      val picks = ways.firstOrNull { it.size <= fits } ?: ways.last()
      // Not even that all the way round: then a part of the room, but one that hangs together.
      if (picks.size > fits && fits < PART_VIEWS) throw Stop(late(), "too slow, $each ms a view")
      plan = picks.size
      for (k in picks.drop(had.size)) view(order[k])
    }

    /** No time for all of the room: one view after the other from where it is, until the time is up. [part] takes what is there. */
    private fun row(order: List<Shot>, view: (Shot) -> Unit) {
      val had = done.map { d -> order.indexOfFirst { it.view == d.view } }
      val picks = choose(order, STEPS.last() * order[0].wide, had)
      plan = picks.size
      for (k in picks.drop(had.size)) view(order[k])
    }

    /** Red, green, blue, one after the other, as the model wants them; and the frame it sees. */
    private fun picture(s: Shot): Pair<FloatArray, Rect> {
      val raw = Mat(1, s.jpeg.size, CvType.CV_8UC1)
      val all = Mat()
      val small = Mat()
      try {
        raw.put(0, 0, s.jpeg)
        val full = Imgcodecs.imdecode(raw, Imgcodecs.IMREAD_COLOR)
        full.copyTo(all)
        full.release()
        if (all.empty()) throw Stop("cancelled", "a view can't be read")
        val crop = Rect(0, 0, all.cols(), all.rows())
        Imgproc.resize(all, small, Size(IN_W.toDouble(), IN_H.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
        val bgr = ByteArray(IN_W * IN_H * 3)
        small.get(0, 0, bgr)
        // The sweep exposes for the glints, so its frames are dark; the model learnt from ordinary photos.
        val histogram = IntArray(256)
        for (k in 1 until bgr.size step 3) histogram[bgr[k].toInt() and 0xFF]++
        var bright = 255
        var above = histogram[255]
        while (bright > 1 && above < IN_W * IN_H / 20) above += histogram[--bright]
        val gain = (205f / bright).coerceIn(1f, 4f)
        val out = FloatArray(IN_W * IN_H * 3)
        for (c in 0..2) {
          val of = FloatArray(256) { (min(255f, it * gain) / 255f - MEAN[c]) / SPREAD[c] }
          val o = c * IN_W * IN_H
          for (k in 0 until IN_W * IN_H) out[o + k] = of[bgr[k * 3 + 2 - c].toInt() and 0xFF]
        }
        return out to crop
      } finally {
        raw.release()
        all.release()
        small.release()
      }
    }

    private fun seen(s: Shot, crop: Rect, z: FloatArray): Seen {
      if (z.size != IN_W * IN_H) throw Stop("failed", "the model gave ${z.size} numbers")
      val w = IN_W / LESS
      val h = IN_H / LESS
      val small = FloatArray(w * h) { k ->
        var sum = 0f
        for (j in 0 until LESS) for (i in 0 until LESS) sum += z[(k / w * LESS + j) * IN_W + k % w * LESS + i]
        sum / (LESS * LESS)
      }
      // Some graphics chips run a model and give nonsense.
      if (small.any { !it.isFinite() || it < 0 } || DepthMath.medianOf(small) <= 0) throw Stop("failed", "nonsense: not a depth")
      return Seen(s.view, s.bearing, small, w, h, s.focalPx * w / crop.width, s.focalPx * h / crop.height)
    }

    /** The same nearly everywhere. */
    private fun even(z: FloatArray): Boolean {
      val middle = DepthMath.medianOf(z)
      return z.count { abs(it / middle - 1) > 0.02 } < z.size / 20
    }
  }

  /** The views round the circle, beginning after the widest gap. */
  private fun round(shots: List<Shot>): List<Shot> {
    val s = shots.sortedBy { turn(it.bearing) }
    val from = s.indices.maxByOrNull { turn(s[(it + 1) % s.size].bearing - s[it].bearing) } ?: return s
    return List(s.size) { s[(from + 1 + it) % s.size] }
  }

  private fun turn(d: Double) = (d % 360 + 360) % 360

  /**
   * Which of [s] (from [round]) to take so that none is more than [most] degrees from the next, if there are such views: as few as
   * possible, and with that many as evenly as possible. It goes on after [had], the first ones of [s] that are already taken.
   */
  private fun choose(s: List<Shot>, most: Double, had: List<Int> = emptyList()): List<Int> {
    val at = s.map { turn(it.bearing - s[0].bearing) }
    val closed = 360 - at.last() <= OPEN_DEG
    fun walk(gap: Double): List<Int> {
      val out = (had.ifEmpty { listOf(0) }).toMutableList()
      while (out.last() < at.lastIndex && !(closed && 360 - at[out.last()] <= gap)) {
        val k = out.last()
        // the last one that is near enough; over a hole in the turn, the first one behind it
        out.add(max(k + 1, at.indexOfLast { it - at[k] <= gap }))
      }
      return out
    }
    var best = walk(most)
    var gap = most - EVEN_DEG
    while (gap > 0) {
      val t = walk(gap)
      if (t.size > best.size) break
      best = t
      gap -= EVEN_DEG
    }
    return best
  }
}
