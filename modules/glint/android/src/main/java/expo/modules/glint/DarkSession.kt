package expo.modules.glint

import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

const val DARK_TAG = "GLINT_DARK"

/** Request tag for the Lights-off repeating request: seq counts stimulus changes, so the first frame with a new
 *  seq is the ack (docs/DARK_TRIGGER.md §4.2). */
data class DarkTag(val seq: Int, val stim: Boolean)

/** Request tag for the image probe frames. */
data class DarkProbeTag(val bright: Boolean)

/**
 * State of one Lights-off test run (docs/DARK_TRIGGER.md §4.2). A plain object owned by GlintCamera and touched only
 * on the camera thread, so it needs no locks. Every time is ms on the SystemClock.elapsedRealtimeNanos() clock.
 */
class DarkSession(val opts: GlintCamera.DarkOptions, private val tsRealtime: Boolean) {
  /** "manual" | "ae-lock" */
  var exposureMode = "manual"
  var lockedExpNs = 0L
  var lockedIso = 0
  var check: ExposureCheck? = null
  var lockedFocus = 0f
  var probe: ExposureProbe? = null
  var probeLog: Map<String, Any?>? = null
  /** stimulus request counter and the last one acked by onCaptureStarted */
  var seq = 0
  var ackedSeq = 0
  var stimOn = false
  /** frame number of the ack frame, so its FLASH_STATE can be logged (log only) */
  var ackFrame = -1L
  var ackT = 0.0
  var tsOffsetNs = 0L
  private var offsetFrames = 0
  /** analyse every n-th frame (2 when the p95 process time is over 25 ms) */
  var stride = 1
  var frames = 0
  private var analysed = 0

  /** camera-thread scratch: image ts -> [exposure, iso] from the capture results, and probe bookkeeping */
  val results = LinkedHashMap<Long, LongArray>()
  val probeTs = HashMap<Long, Boolean>()
  val probeMeans = HashMap<Long, Float>()

  private val samples = ArrayList<MutableMap<String, Any?>>()
  /** Samples whose image came before its capture result (Camera2 doesn't order them): ts -> sample, ex set later. */
  private val waiting = HashMap<Long, MutableMap<String, Any?>>()
  private var lastFlushMs = 0.0
  private var lastStatMs = 0.0
  private val procMs = ArrayList<Float>()
  private var statFrames = 0
  private var lastMean = 0.0
  private var lastDets: List<IrDetector.Det> = emptyList()

  /** stimMeasuredT (§4.4): the first frame whose mean crosses halfway between before and lit/unlit after a switch */
  private var stimWatch: StimWatch? = null
  private class StimWatch(val on: Boolean, val t: Double, val before: Double, val src: String) {
    val pts = ArrayList<Pair<Double, Double>>()
  }

  fun timestampMs(imgTs: Long): Double = (imgTs + tsOffsetNs) / 1e6

  /** Non-REALTIME timestamp sources: offset = min over the first 10 frames of elapsedRealtimeNanos() - ts. */
  fun observeOffset(imgTs: Long) {
    if (tsRealtime || offsetFrames >= 10) return
    val o = SystemClock.elapsedRealtimeNanos() - imgTs
    tsOffsetNs = if (offsetFrames == 0) o else minOf(tsOffsetNs, o)
    offsetFrames++
  }

  fun putResult(ts: Long, exp: Long?, iso: Int?) {
    val r = longArrayOf(exp ?: -1L, (iso ?: -1).toLong())
    // the image came first: its sample is still unflushed, so set its ex now
    waiting.remove(ts)?.let { it["ex"] = movedFlag(r); return }
    results[ts] = r
    while (results.size > 64) results.remove(results.keys.first())
  }

  private fun movedFlag(r: LongArray): Int {
    val c = check ?: return 0
    return if (c.moved(r[0].takeIf { it >= 0 }, r[1].toInt().takeIf { it >= 0 }, null)) 1 else 0
  }

  /** 1 = this frame's exposure or ISO moved more than 2% from the locked value (review 8); null = no result yet. */
  private fun exFlag(imgTs: Long): Int? {
    if (check == null) return 0
    val r = results.remove(imgTs) ?: return null
    results.keys.removeAll { it < imgTs }
    return movedFlag(r)
  }

  private fun r3(v: Double) = (v * 1000).roundToInt() / 1000.0

  fun add(imgTs: Long, tMs: Double, mean: Double, gyro: Double, dets: List<IrDetector.Det>) {
    val d = dets.sortedByDescending { it.strength }.take(6).map {
      listOf(r3(it.x), r3(it.y), it.strength, if (it.strong) 1 else 0, if (it.white) 1 else 0)
    }
    val ex = exFlag(imgTs)
    val sample = mutableMapOf<String, Any?>("t" to r3(tMs), "mean" to (mean * 10).roundToInt() / 10.0, "gyro" to r3(gyro),
      "ex" to (ex ?: 0), "d" to d)
    if (ex == null) waiting[imgTs] = sample
    samples.add(sample)
    lastMean = mean
    lastDets = dets
    analysed++
    statFrames++
    stimWatch?.let { w ->
      w.pts.add(tMs to mean)
      if (tMs - w.t > 1000) { stimLog = finishWatch(w); stimWatch = null }
    }
  }

  fun noteProc(ms: Float) {
    procMs.add(ms)
    if (procMs.size > 120) procMs.removeAt(0)
  }

  /**
   * Every 200 ms: {kind:'samples', s:[...]}. P1 lux batches are not built (LightProbe is P1). A sample still
   * waiting for its capture result is held back (with the ones after it, to keep the order) for up to 250 ms;
   * after that it goes out as ex 0, since a result that never came can't show a move.
   */
  fun flushIfDue(nowMs: Double, force: Boolean = false): Map<String, Any?>? {
    if (samples.isEmpty()) return null
    if (!force && nowMs - lastFlushMs < 200) return null
    var n = samples.size
    if (!force && waiting.isNotEmpty()) {
      val young = samples.indexOfFirst { s -> waiting.values.any { it === s } && nowMs - (s["t"] as Double) < 250.0 }
      if (young >= 0) n = young
    }
    if (n == 0) return null
    lastFlushMs = nowMs
    val out = ArrayList(samples.subList(0, n))
    samples.subList(0, n).clear()
    // flushed maps are on their way to JS: never touch them again
    waiting.values.removeAll { w -> out.any { it === w } }
    return mapOf("kind" to "samples", "s" to out)
  }

  private fun pct(p: Double): Float {
    if (procMs.isEmpty()) return 0f
    val s = procMs.sorted()
    return s[((s.size - 1) * p).roundToInt()]
  }

  /** The 1 s `stat` log line (§7); also switches to stride 2 when analysis is too slow. */
  fun statIfDue(nowMs: Double): String? {
    if (lastStatMs == 0.0) { lastStatMs = nowMs; return null }
    if (nowMs - lastStatMs < 1000) return null
    val fps = statFrames * 1000.0 / (nowMs - lastStatMs) * stride
    lastStatMs = nowMs
    statFrames = 0
    val p95 = pct(0.95)
    var strideNote = ""
    if (stride == 1 && p95 > 25f && procMs.size >= 20) { stride = 2; strideNote = ",\"strideChanged\":2" }
    val top = lastDets.maxByOrNull { it.strength }
    val o = JSONObject()
      .put("t", r3(nowMs)).put("fps", (fps * 10).roundToInt() / 10.0).put("stride", stride)
      .put("procP50", pct(0.5).toDouble()).put("procP95", p95.toDouble()).put("mean", (lastMean * 10).roundToInt() / 10.0)
      .put("nd", lastDets.size)
      .put("top", top?.let { JSONArray(listOf(r3(it.x), r3(it.y), it.strength, if (it.strong) 1 else 0, if (it.white) 1 else 0)) } ?: JSONObject.NULL)
      .put("lux", JSONObject.NULL)
    return "stat " + o.toString().dropLast(1) + strideNote + "}"
  }

  /** A stimulus switch (torch ack or screen vsync): watch the next second of frames for the measured switch time. */
  fun noteStim(on: Boolean, tMs: Double, src: String) {
    stimWatch = StimWatch(on, tMs, lastMean, src)
  }

  /** set when a watch completes; GlintCamera logs and clears it */
  var stimLog: String? = null

  private fun finishWatch(w: StimWatch): String {
    val after = w.pts.filter { it.first > w.t + 300 }.map { it.second }
    val level = if (after.isEmpty()) w.before else after.sorted()[after.size / 2]
    val half = (w.before + level) / 2
    val hit = w.pts.firstOrNull { if (level > w.before) it.second >= half else it.second <= half }
    val o = JSONObject().put("on", w.on).put("src", w.src).put("ack", r3(w.t))
      .put("before", (w.before * 10).roundToInt() / 10.0).put("after", (level * 10).roundToInt() / 10.0)
      .put("stimMeasuredT", hit?.first?.let { r3(it) } ?: JSONObject.NULL)
      .put("lagMs", hit?.let { r3(it.first - w.t) } ?: JSONObject.NULL)
    return "stimMeasured $o"
  }
}
