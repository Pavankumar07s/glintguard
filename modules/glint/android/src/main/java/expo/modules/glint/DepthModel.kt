package expo.modules.glint

import android.app.ActivityManager
import android.content.Context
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.ceil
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

  /** From the end of the turn until it is over or given up. */
  const val LIMIT_MS = 20_000L
  /** Free memory it needs: the file is 55 MB, the graphics chip's copy and its work several times that. An estimate. */
  private const val NEEDS_BYTES = 800_000_000L
  /** Degrees from one view to the next with the middle of the picture (43 degrees wide), the best first, and with all of it (56). */
  private val STEPS_MIDDLE = doubleArrayOf(26.0, 30.0, 36.0)
  private const val STEP_WHOLE = 45.0
  /** The part of a full turn that may be missing between two views before it counts as not turned. */
  private const val OPEN_DEG = 36.0
  /** After so many tries that ended badly, or never ended, it isn't tried again on this phone until it is downloaded anew. */
  private const val TRIES = 2
  private const val TRIED = "depth.tried"

  class Shot(val view: Int, val bearing: Double, val jpeg: ByteArray, val w: Int, val h: Int, val focalPx: Double)

  /** [z] = depth, [w] x [h], and the focal lengths in its cells. */
  class Seen(val view: Int, val z: FloatArray, val w: Int, val h: Int, val fx: Double, val fy: Double)

  /** For [Job]; anything but the defaults is for tuning (roomRebuild). */
  class Options(
    val ignoreHeat: Boolean = false, val limitMs: Long = LIMIT_MS, /** 0 = as many as there is time for */ val views: Int = 0,
    val cpu: Boolean = false, val fp32: Boolean = false,
  )

  // ---------------------------------------------------------------- may it run

  private fun prefs(ctx: Context) = ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE)
  private fun tried(ctx: Context) = prefs(ctx).getString(TRIED, null)?.toIntOrNull() ?: 0
  /** On the disk before it goes on: a crash in a graphics driver takes the app with it. */
  private fun tried(ctx: Context, n: Int) { prefs(ctx).edit().putString(TRIED, n.toString()).commit() }

  /** The file is new: it may be tried again. */
  fun forgive(ctx: Context) = tried(ctx, 0)

  private fun heat(ctx: Context) = DeviceState.thermal(ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)

  private fun memory(ctx: Context) = ActivityManager.MemoryInfo().also {
    (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it)
  }

  /** Null = it can run now. Else why not: absent, unsupported, failed, hot, memory. */
  fun whyNot(ctx: Context, ignoreHeat: Boolean = false): String? {
    val m = memory(ctx)
    return when {
      !LlmEngine.supported || (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).isLowRamDevice -> "unsupported"
      !ModelStore.isInstalled(ctx, ModelCatalog.depth) -> "absent"
      !ignoreHeat && tried(ctx) >= TRIES -> "failed"
      !ignoreHeat && heat(ctx) >= PowerManager.THERMAL_STATUS_SEVERE -> "hot"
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
      "supported" to (why != "unsupported"), "installed" to ModelStore.isInstalled(ctx, s), "whyNot" to why,
      "name" to s.name, "maker" to s.maker, "bytes" to s.bytes.toDouble(), "partialBytes" to ModelStore.partialBytes(ctx, s).toDouble(),
      "license" to s.license, "licenseUrl" to s.licenseUrl,
      "downloading" to now?.let { mapOf("bytes" to it["bytes"], "total" to it["total"]) },
      "freeBytes" to ModelStore.freeBytes(ctx).toDouble(), "metered" to ModelStore.metered(ctx),
    )
  }

  // ---------------------------------------------------------------- the work

  /** One room. Its time runs from the moment it is made. */
  class Job(ctx: Context, private val o: Options = Options()) {
    private val ctx = ctx.applicationContext
    private val born = SystemClock.elapsedRealtime()
    private val over = CountDownLatch(1)
    @Volatile private var cancelled = false
    @Volatile private var out: List<Seen>? = null
    @Volatile private var ran = 0
    @Volatile private var plan = 0
    private val log = JSONObject()
    /** For the log line of the band. A copy: a run that was given up may still be ending on its own thread. */
    fun told() = synchronized(log) { JSONObject(log.toString()) }

    fun leftMs() = max(0L, born + o.limitMs - SystemClock.elapsedRealtime())

    /** 0..1 */
    fun share() = if (over.count == 0L) 1.0 else if (plan == 0) 0.0 else ran.toDouble() / plan

    fun cancel() { cancelled = true; over.countDown() }

    fun start(shots: List<Shot>) {
      if (cancelled) return
      Thread({
        Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT)
        try {
          val s = work(shots)
          synchronized(log) { log.put("views", s.size) }
          out = s
        } catch (e: Throwable) { // incl. OutOfMemoryError and a missing library
          val why = (e as? Stop)?.message ?: "${e.javaClass.simpleName} ${e.message?.take(120)}"
          synchronized(log) { log.put("why", why) }
          Log.w(TAG, "no depth: $why")
        } finally {
          over.countDown()
        }
      }, "glint-depth").start()
    }

    /** Waits until it is over, cancelled or its time is up. Null = no depth this time. [onTick] now and then, for the progress. */
    fun await(onTick: () -> Unit): List<Seen>? {
      while (!over.await(250, TimeUnit.MILLISECONDS)) {
        if (leftMs() == 0L) {
          synchronized(log) { log.put("why", "out of time") }
          cancel()
          return null
        }
        onTick()
      }
      return if (cancelled) null else out
    }

    private inner class Stop(why: String) : Exception(why)

    private fun check() {
      if (cancelled) throw Stop("cancelled")
      if (leftMs() == 0L) throw Stop("out of time")
      if (!o.ignoreHeat && heat(ctx) >= PowerManager.THERMAL_STATUS_SEVERE) throw Stop("hot")
      if (memory(ctx).lowMemory) throw Stop("memory")
    }

    private fun work(shots: List<Shot>): List<Seen> {
      if (shots.isEmpty()) throw Stop("no views")
      check()
      GlintPipeline.ensureOpenCv()
      val before = tried(ctx)
      tried(ctx, before + 1)
      var fine = false // it ended in a way that isn't the model's fault
      var model: CompiledModel? = null
      var inputs: List<TensorBuffer> = emptyList()
      var outputs: List<TensorBuffer> = emptyList()
      try {
        val t0 = SystemClock.elapsedRealtime()
        val options = CompiledModel.Options(if (o.cpu) Accelerator.CPU else Accelerator.GPU)
        if (!o.cpu && o.fp32) options.gpuOptions = CompiledModel.GpuOptions(precision = CompiledModel.GpuOptions.Precision.FP32)
        val m = CompiledModel.create(ModelStore.file(ctx, ModelCatalog.depth).path, options)
        model = m
        inputs = m.createInputBuffers()
        outputs = m.createOutputBuffers()
        synchronized(log) { log.put("loadMs", SystemClock.elapsedRealtime() - t0) }

        val times = JSONArray()
        val done = ArrayList<Seen>()
        fun one(s: Shot, whole: Boolean) {
          val t = SystemClock.elapsedRealtime()
          val (chw, crop) = picture(s, whole)
          inputs[0].writeFloat(chw)
          m.run(inputs, outputs)
          done.add(seen(s, crop, outputs[0].readFloat()))
          ran = done.size
          times.put(SystemClock.elapsedRealtime() - t)
        }
        val order = round(shots)
        plan = 14
        one(order[0], false)
        // The second one tells how fast it is: in the first there is work that comes only once.
        val first = choose(order, STEPS_MIDDLE[0])
        val t = SystemClock.elapsedRealtime()
        if (first.size > 1) { check(); one(order[first[1]], false) }
        val each = max(1L, SystemClock.elapsedRealtime() - t)
        val fits = if (o.views > 0) o.views else done.size + (leftMs() / each).toInt()
        val had = done.map { it.view }.toSet()
        var whole = false
        val steps = STEPS_MIDDLE.map { choose(order, it) }
        val picks = steps.firstOrNull { p -> p.count { order[it].view !in had } + done.size <= fits }
          ?: choose(order, STEP_WHOLE).also { whole = true }.takeIf { p -> p.count { order[it].view !in had } + done.size <= fits }
        if (picks == null) { fine = true; throw Stop("too slow, $each ms a view") }
        val rest = picks.map { order[it] }.filter { it.view !in had }
        plan = done.size + rest.size
        for (s in rest) { fine = true; check(); fine = false; one(s, whole) }
        fine = true
        synchronized(log) { log.put("ms", times).put("whole", whole) }
        return done
      } catch (e: Stop) {
        fine = fine || (e.message ?: "") in INNOCENT || e.message?.startsWith("too slow") == true
        throw e
      } finally {
        if (fine) tried(ctx, if (out == null && before > 0 && ran == 0) before else 0)
        for (b in inputs + outputs) runCatching { b.close() }
        runCatching { model?.close() }
        val used = SystemClock.elapsedRealtime() - born
        Log.i(TAG, "ran=$ran of $plan, over after $used ms, heat ${heat(ctx)}")
      }
    }

    /** Red, green, blue, one after the other, as the model wants them; and the part of the frame it sees. */
    private fun picture(s: Shot, whole: Boolean): Pair<FloatArray, Rect> {
      val raw = Mat(1, s.jpeg.size, CvType.CV_8UC1)
      val all = Mat()
      val small = Mat()
      try {
        raw.put(0, 0, s.jpeg)
        val full = Imgcodecs.imdecode(raw, Imgcodecs.IMREAD_COLOR)
        full.copyTo(all)
        full.release()
        if (all.empty()) throw Stop("a view can't be read")
        val wide = if (whole) all.cols() else min(all.cols(), all.rows() * IN_W / IN_H)
        val crop = Rect((all.cols() - wide) / 2, 0, wide, all.rows())
        val part = all.submat(crop)
        Imgproc.resize(part, small, Size(IN_W.toDouble(), IN_H.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
        part.release()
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
      if (z.size != IN_W * IN_H) throw Stop("the model gave ${z.size} numbers")
      val w = IN_W / LESS
      val h = IN_H / LESS
      val small = FloatArray(w * h) { k ->
        var sum = 0f
        for (j in 0 until LESS) for (i in 0 until LESS) sum += z[(k / w * LESS + j) * IN_W + k % w * LESS + i]
        sum / (LESS * LESS)
      }
      // Some graphics chips run a model and give nonsense: nothing in it, or the same everywhere.
      val middle = DepthMath.medianOf(small)
      if (small.any { !it.isFinite() || it < 0 } || middle <= 0 || small.count { abs(it / middle - 1) > 0.02 } < small.size / 20) throw Stop("nonsense")
      return Seen(s.view, small, w, h, s.focalPx * w / crop.width, s.focalPx * h / crop.height)
    }
  }

  private val INNOCENT = setOf("cancelled", "out of time", "hot", "memory", "no views", "a view can't be read")

  /** The views round the circle, beginning after the widest gap. */
  private fun round(shots: List<Shot>): List<Shot> {
    val s = shots.sortedBy { turn(it.bearing) }
    val from = s.indices.maxByOrNull { turn(s[(it + 1) % s.size].bearing - s[it].bearing) } ?: return s
    return List(s.size) { s[(from + 1 + it) % s.size] }
  }

  private fun turn(d: Double) = (d % 360 + 360) % 360

  /** Which of [s] (from [round]) to take so that they are about [step] degrees apart and reach from end to end. */
  private fun choose(s: List<Shot>, step: Double): List<Int> {
    val at = s.map { turn(it.bearing - s[0].bearing) }
    val last = at.last()
    val closed = 360 - last <= OPEN_DEG
    val n = if (closed) ceil(360 / step - 1e-9).toInt() else max(1, ceil(last / step - 1e-9).toInt()) + 1
    val every = if (closed) 360.0 / n else last / (n - 1)
    return List(n) { k -> at.indices.minByOrNull { abs(PanoMath.wrap(at[it] - k * every)) } ?: 0 }.distinct()
  }
}
