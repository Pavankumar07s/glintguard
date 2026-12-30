package expo.modules.glint

import android.content.Context
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.media.Image
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.FrameMetrics
import android.view.Window
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * What of a floor lap was seen, and when it is over. Only sums and times, no Android: a laptop can run it.
 * Bearings are degrees to the right of where the turn began, so its parts lie on the same circle as the turn's.
 */
internal class FloorTrack(private val born: Long) {
  /** [why] = why the frame is not taken, null = it is the best of its part so far. */
  class Look(val part: Int, val off: Double, val why: String?)

  private var offered = -1L
  private var began = -1L
  private var turnAt = -1L
  private var partAt = -1L
  private var wholeAt = -1L
  private val best = DoubleArray(PARTS) { NONE }
  private var last: Double? = null
  private var yaw = 0.0
  private var least = 0.0
  private var most = 0.0
  /** (time, how far it had turned) of the last [SLOW_MS] */
  private val path = ArrayDeque<Pair<Long, Double>>()
  private var slow = false
  private var fast = false
  private var tilt: String? = null
  /** Degrees below the horizon that leave no hole, for the guide on the screen. Null until the first frame. */
  private var aim: List<Double>? = null

  val running: Boolean @Synchronized get() = began >= 0
  val filled: Int @Synchronized get() = best.count { it != NONE }
  val turned: Double @Synchronized get() = most - least
  /** All parts, or nearly all with no wide hole and the whole circle turned. */
  val complete: Boolean @Synchronized get() = whole()
  /** ms from the offer to the start, and from the start to the first frame at the right tilt. -1 = never. */
  val answerMs: Long @Synchronized get() = if (began < 0 || offered < 0) -1 else began - offered
  val tiltMs: Long @Synchronized get() = if (turnAt < 0) -1 else turnAt - began

  /** JS was asked: it has [ANSWER_MS]. */
  @Synchronized fun offer(now: Long) { if (offered < 0) offered = now }

  @Synchronized fun begin(now: Long): Boolean {
    if (began >= 0) return false
    began = now
    return true
  }

  /** One frame. [rel]: bearing; [down]: degrees below the horizon; [half]: from the middle of the picture to its lower edge; [speed]: degrees a second, in any direction. */
  @Synchronized
  fun look(now: Long, rel: Double, down: Double, half: Double, speed: Double, sharp: Double, sameLens: Boolean): Look {
    val at = (rel % 360 + 360) % 360
    last?.let { yaw += OrientationTracker.angleDiff(at, it) }
    last = at
    val want = steep(half)
    if (aim == null) aim = listOf(want, want + DOWN_MORE)
    val right = down in want - DOWN_LESS..want + DOWN_MORE
    // they stop tilting where the hint goes away, so it stays until the floor under them is in the picture
    tilt = if (down < want) "high" else if (right) null else "low"
    if (right && turnAt < 0) {
      turnAt = now
      partAt = now
      least = yaw
      most = yaw
      path.clear()
    }
    if (turnAt >= 0) {
      least = min(least, yaw)
      most = max(most, yaw)
      path.addLast(now to yaw)
      while (path.size > 2 && now - path[1].first >= SLOW_MS) path.removeFirst()
      val (t3, y3) = path.first()
      slow = now - t3 >= SLOW_MS && abs(yaw - y3) * 1000 / (now - t3) < SLOW
      val (t1, y1) = path.last { now - it.first >= RATE_MS || it === path.first() }
      val rate = if (now - t1 >= RATE_MS / 2) abs(yaw - y1) * 1000 / (now - t1) else 0.0
      fast = rate > if (fast) FAST_CLEARS else FAST
    }
    val part = floor(at / PART_DEG).toInt().coerceIn(0, PARTS - 1)
    val off = at - (part + 0.5) * PART_DEG
    // Near the middle of its part a frame counts more: at the edge it must be twice as sharp
    val score = sharp * (1 - 0.5 * (off * 2 / PART_DEG) * (off * 2 / PART_DEG))
    val why = when {
      !sameLens -> "lens"
      !right -> "tilt"
      speed > TAKE_SPEED -> "fast"
      best[part] != NONE && score <= best[part] -> "worse"
      else -> null
    }
    if (why == null) {
      if (best[part] == NONE) partAt = now
      best[part] = score
    }
    if (wholeAt < 0 && whole()) wholeAt = now
    return Look(part, off, why)
  }

  private fun whole(): Boolean {
    val missing = best.indices.filter { best[it] == NONE }
    if (missing.isEmpty()) return true
    return missing.size <= PARTS - LEAST_PARTS && missing.none { (it + 1) % PARTS in missing } && most - least >= LEAST_TURN
  }

  /** Why the lap is over now; null = it goes on. The words are those of floor.json. */
  @Synchronized
  fun due(now: Long): String? = when {
    wholeAt >= 0 && now - wholeAt >= SETTLE_MS -> "done" // a moment more, for a better frame of the last part
    now - born >= ALL_MS -> "long"
    began < 0 -> if (offered >= 0 && now - offered >= ANSWER_MS) "silent" else null
    turnAt < 0 -> if (now - began >= TILT_MS) "tilt" else null
    now - partAt >= STILL_MS -> "still"
    else -> null
  }

  /** For JS: ProgressEvent.floorLap. */
  @Synchronized
  fun news(): Map<String, Any?> =
    mapOf("step" to if (turnAt < 0) "tilt" else "turn", "bins" to best.map { it != NONE }, "slow" to slow, "fast" to fast, "tilt" to tilt, "aim" to aim)

  companion object {
    const val PARTS = 18
    const val PART_DEG = 360.0 / PARTS
    /**
     * How far down the phone must look, in degrees below the horizon, so that the 18 photos leave no hole under the feet. On the A52s (35.3 degrees to the lower edge) that is 56:
     * all of the floor. At 48 a third of the last 10 degrees is seen, at 52 five sixths (measured on the scans of 30 and 31 December, docs/PLAN.md).
     */
    fun steep(half: Double) = (91.3 - half).coerceIn(DOWN_LEAST, DOWN_MOST)
    /** for a lens that says nothing sensible: with less the floor has a hole, with more there is too little in common with the turn's photos */
    private const val DOWN_LEAST = 50.0
    private const val DOWN_MOST = 60.0
    /** taken from here on, although the hint still asks for more */
    private const val DOWN_LESS = 2.0
    private const val DOWN_MORE = 11.0
    /** degrees a second */
    const val TAKE_SPEED = 36.0
    const val SLOW = 12.0
    const val FAST = 30.0
    const val FAST_CLEARS = 26.0
    const val LEAST_PARTS = 16
    const val LEAST_TURN = 350.0
    /** JS answers when every photo of the finds is stored: seconds on a warm phone. Only a dead JS side takes longer. */
    const val ANSWER_MS = 20_000L
    const val TILT_MS = 20_000L
    const val STILL_MS = 25_000L
    /** From the end of the turn. A slow person needs 110 s for a lap; the scan machine waits 150 s (WAIT.analyse). */
    const val ALL_MS = 130_000L
    private const val SLOW_MS = 3_000L
    private const val RATE_MS = 500L
    private const val SETTLE_MS = 500L
    private const val NONE = -1.0
  }
}

/**
 * How smoothly the window was drawn while they turned, for the log: the only proof on a phone that the lap has it for itself. Android measures each
 * frame from when it was due until the graphics chip was done with it.
 */
internal class ScreenFrames(private val window: Window) : Window.OnFrameMetricsAvailableListener {
  private val main = Handler(Looper.getMainLooper())
  private val from = SystemClock.elapsedRealtime()
  private var all = 0 // these: guarded by this
  private var late = 0
  private var lateFirst = 0
  private var worst = 0L

  /** [on]: any thread with a looper. */
  fun begin(on: Handler) { main.post { runCatching { window.addOnFrameMetricsAvailableListener(this, on) } } }
  fun end() { main.post { runCatching { window.removeOnFrameMetricsAvailableListener(this) } } }

  override fun onFrameMetricsAvailable(w: Window, m: FrameMetrics, dropped: Int) {
    val ms = m.getMetric(FrameMetrics.TOTAL_DURATION) / 1_000_000
    synchronized(this) {
      all++
      worst = max(worst, ms)
      if (ms <= LATE_MS) return
      late++
      if (SystemClock.elapsedRealtime() - from < FIRST_MS) lateFirst++
    }
  }

  /** JSON. */
  @Synchronized fun told() = "{\"frames\":$all,\"late\":$late,\"lateFirst\":$lateFirst,\"worstMs\":$worst}"

  private companion object {
    /** The camera gives a frame every 33 ms: from here on one of them wasn't shown in its turn. */
    const val LATE_MS = 33L
    /** The part of the lap in which it stuttered on 30 December. */
    const val FIRST_MS = 10_000L
  }
}

/**
 * The floor lap (docs/ROOMVIEW.md 5.11): after the turn one more, with the phone tilted down. [RoomFloor] makes the real floor of the
 * room from it (5.12); with "Save scans on this phone" it is also kept. It is never used to look for lenses.
 *
 * Nothing else is made meanwhile: the distances and the picture begin when it is over ([await]). GlintCamera has the camera and decides when that
 * is (endFloor); this class picks the frames and writes them. Camera thread: everything public except [await], [modelBegins] and [running]. Frames
 * are looked at on an own thread of low priority, [EVERY_MS] apart at the least.
 */
internal class FloorLap(
  context: Context,
  val number: Int,
  /** The folder of the sweep, held (RoomRecorder.hold). Null = "Save scans on this phone" is off: nothing is kept. */
  private val dir: File?,
  /** Where the turn began (RoomProcessor.startBearing): the floor hangs on the same 0. */
  private val start: Double,
  private val epoch: Int,
  private val focalPx: Double,
  private val sensorOrientation: Int,
  /** The lens of the turn; null = this phone doesn't say. */
  private val lens: String?,
  private val freeBytes: () -> Pair<Boolean, Long>,
  private val window: () -> Window?,
  private val tell: (Map<String, Any?>) -> Unit,
) {
  private class Shot(val exposureNs: Long, val iso: Int, val skewNs: Long, val lens: String?)
  private class Frame(val ts: Long, val nv21: ByteArray, val w: Int, val h: Int)
  /** The best frame of the part they point at now: it is written when a better part of the circle begins. */
  private class Held(val part: Int, val frame: Frame, val about: JSONObject)

  private val app = context.applicationContext
  private val power = app.getSystemService(Context.POWER_SERVICE) as PowerManager
  private val born = SystemClock.elapsedRealtime()
  private val track = FloorTrack(born)
  private val over = AtomicBoolean(false)
  private val latch = CountDownLatch(1)
  private val exec = Executors.newSingleThreadExecutor { r ->
    Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
      r.run()
    }, "glint-floor")
  }

  // ---- camera thread only
  private val shots = LinkedHashMap<Long, Shot>()
  private var waiting: Frame? = null
  private var waitingSince = 0L
  private var lookedAt = 0L
  private var checkedAt = 0L
  @Volatile private var screen: ScreenFrames? = null
  /** When it was over. 0 = it isn't. */
  @Volatile private var endedAt = 0L

  // ---- set on one thread, read on another
  private val spare = ConcurrentLinkedQueue<ByteArray>()
  @Volatile private var noMemory = false
  /** The sensor was asked for, so it has to be given back. */
  private var sensing = false
  @Volatile private var hottest = 0
  private var heatBefore = 0
  private var freeBefore = 0L

  // ---- the lap's own thread only
  private var held: Held? = null
  private val views = arrayOfNulls<JSONObject>(FloorTrack.PARTS)
  /**
   * What the join on the phone gets ([whole]): the pictures, and what [views] says, also of those that are not written. As they came from the
   * camera, about 1.8 MB each, so that it sees what "Build again" reads from the disk; as JPEG only when the app's memory is short ([packed]).
   */
  private val pictures = arrayOfNulls<ByteArray>(FloorTrack.PARTS)
  private val packed = BooleanArray(FloorTrack.PARTS)
  private val shown = arrayOfNulls<JSONObject>(FloorTrack.PARTS)
  @Volatile private var ready: FloorViews? = null
  private val frames = JSONArray()
  private val refused = HashMap<String, Int>()
  private val speeds = ArrayList<Double>()
  private val downs = ArrayList<Double>()
  private var lost = 0
  private var written = 0L
  private var said: Map<String, Any?>? = null
  private var saidAt = 0L

  /** Is somebody still at it? The result waits for that. Any thread. */
  val running get() = latch.count > 0
  /** JS has said that it begins. */
  val begun get() = track.running

  private fun heat() = DeviceState.thermal(power).also { hottest = max(hottest, it) }

  /** The camera runs for the lap now. The sensor stays on for it, whatever the turn does with its own. */
  fun open() {
    OrientationHub.acquire(app)
    sensing = true
    heatBefore = heat()
    freeBefore = freeBytes().second
    Log.i(TAG, "open {\"lap\":$number,\"heat\":$heatBefore,\"freeMb\":${freeBefore / MB},\"lens\":\"$lens\",\"kept\":${dir != null}}")
  }

  /** The finds have gone to JS, and with them the question. */
  fun offer() {
    track.offer(SystemClock.elapsedRealtime())
    Log.i(TAG, "offered {\"lap\":$number,\"ms\":${SystemClock.elapsedRealtime() - born}}")
  }

  fun begin(nv21Bytes: Int) {
    if (!track.begin(SystemClock.elapsedRealtime())) return
    try {
      repeat(BUFFERS) { spare.add(ByteArray(nv21Bytes)) }
    } catch (e: OutOfMemoryError) {
      noMemory = true
    }
    screen = runCatching { window()?.let { w -> ScreenFrames(w).also { it.begin(Handler(Looper.myLooper()!!)) } } }.getOrNull()
    Log.i(TAG, "start {\"lap\":$number,\"answerMs\":${track.answerMs}}")
  }

  /** Why it is over, or null. Asked every [TICK_MS]. */
  fun due(): String? {
    val now = SystemClock.elapsedRealtime()
    if (noMemory) return "memory"
    if (now - checkedAt >= CHECK_MS) {
      checkedAt = now
      if (heat() >= TOO_HOT) return "heat"
      if (freeBytes().first) return "memory"
    }
    return track.due(now)
  }

  /** A frame of the camera. Most are left alone. It is only read. */
  fun frame(img: Image) {
    val now = SystemClock.elapsedRealtime()
    if (over.get() || !track.running || now - lookedAt < EVERY_MS) return
    waiting?.let {
      if (now - waitingSince < PAIR_MS) return // its capture result is still to come
      spare.add(it.nv21)
      waiting = null
    }
    val to = spare.poll() ?: return // the lap's thread is behind
    lookedAt = now
    YuvUtil.toNv21(img, to)
    waiting = Frame(img.timestamp, to, img.width, img.height)
    waitingSince = now
    pair()
  }

  /** What the camera did for a frame, from the lap's own requests. */
  fun result(r: TotalCaptureResult) {
    val ts = r.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
    shots[ts] = Shot(
      r.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L, r.get(CaptureResult.SENSOR_SENSITIVITY) ?: 0,
      r.get(CaptureResult.SENSOR_ROLLING_SHUTTER_SKEW) ?: 0L, r.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID),
    )
    while (shots.size > 16) shots.remove(shots.keys.first())
    pair()
  }

  private fun pair() {
    val f = waiting ?: return
    val s = shots.remove(f.ts) ?: return
    waiting = null
    runCatching { exec.execute { look(f, s) } }
  }

  // ---------------------------------------------------------------- the lap's own thread

  /** The sensor's newest reading can be a little older than the frame: it waits for the next one, and never takes the newest instead. */
  private fun matrixAt(t: Long, waitMs: Long): FloatArray? {
    val until = SystemClock.elapsedRealtime() + waitMs
    while (true) {
      OrientationHub.matrixAt(t)?.let { return it }
      if (over.get() || SystemClock.elapsedRealtime() >= until) return null
      Thread.sleep(10)
    }
  }

  private fun look(f: Frame, s: Shot) {
    var keep = false
    try {
      if (over.get()) return
      val mid = f.ts + (s.exposureNs + s.skewNs) / 2
      val after = matrixAt(mid + AROUND_NS, 120)
      val m = OrientationHub.matrixAt(mid)
      val before = OrientationHub.matrixAt(mid - AROUND_NS)
      val luma = YuvUtil.centralMean(f.nv21, f.w, f.h)
      val sharp = YuvUtil.sharpness(f.nv21, f.w, f.h).toDouble()
      val speed = when {
        before != null && after != null -> angle(before, after) / (2 * AROUND_NS / 1e9)
        m != null && before != null -> angle(before, m) / (AROUND_NS / 1e9)
        else -> 0.0
      }
      val about = JSONObject().put("ts", f.ts).put("exposureNs", s.exposureNs).put("skewNs", s.skewNs).put("iso", s.iso)
        .put("sharpness", sharp).put("speed", speed).put("matrix", RoomRecorder.matrix(m))
      val note = JSONObject(about.toString()).put("luma", luma.toDouble())
      frames.put(note)
      if (m == null) {
        refuse(note, "pose")
        return
      }
      val (bearing, elevation) = OrientationTracker.forward(m)
      val degrees = Math.toDegrees(speed)
      val had = track.filled
      val l = track.look(
        SystemClock.elapsedRealtime(), OrientationTracker.angleDiff(bearing, start), -elevation, Math.toDegrees(atan(f.h / 2 / focalPx)), degrees, sharp,
        lens == null || s.lens == null || s.lens == lens,
      )
      speeds.add(degrees)
      downs.add(-elevation)
      note.put("tilt", elevation).put("part", l.part)
      if (l.why != null) refuse(note, l.why) else {
        note.put("taken", true).put("why", JSONObject.NULL)
        val h = held
        if (h != null && h.part != l.part) store(h) else h?.let { spare.add(it.frame.nv21) }
        held = Held(l.part, f, about.put("part", l.part).put("before", RoomRecorder.matrix(before)).put("after", RoomRecorder.matrix(after)))
        keep = true
        if (track.filled > had) Log.i(TAG, "part {\"lap\":$number,\"part\":${l.part},\"filled\":${track.filled},\"ms\":${ms()},\"off\":${r1(l.off)},\"down\":${r1(-elevation)},\"speed\":${r1(degrees)},\"sharp\":${r1(sharp)}}")
      }
      news()
    } catch (e: OutOfMemoryError) {
      noMemory = true
    } catch (e: Exception) {
      lost++
      Log.w(TAG, "frame lost: ${e.javaClass.simpleName}")
    } finally {
      if (!keep) spare.add(f.nv21)
    }
  }

  private fun refuse(note: JSONObject, why: String) {
    note.put("taken", false).put("why", why)
    refused[why] = (refused[why] ?: 0) + 1
  }

  /** To JS when something changed, and once a second, so that a hint can be said again. */
  private fun news() {
    val n = track.news()
    val now = SystemClock.elapsedRealtime()
    if (n == said && now - saidAt < CHECK_MS) return
    said = n
    saidAt = now
    synchronized(over) { if (!over.get()) tell(mapOf("floorLap" to n)) }
  }

  /** The chosen frame of a part, upright, as the views of the sweep are. A better one that comes later takes its place. */
  private fun store(h: Held) {
    held = null
    val f = h.frame
    try {
      val (up, w, hi) = YuvUtil.rotateNv21(f.nv21, f.w, f.h, sensorOrientation)
      pictures[h.part] = null // the one before it
      packed[h.part] = !roomy()
      pictures[h.part] = if (packed[h.part]) YuvUtil.jpeg(up, w, hi, 95) else up
      shown[h.part] = h.about.put("w", w).put("h", hi)
      if (dir != null) {
        if (dir.usableSpace < NEEDS_BYTES) throw java.io.IOException("no space")
        FileOutputStream(File(dir, "f${h.part}.nv21")).use { it.write(up, 0, w * hi * 3 / 2) }
        written += w * hi * 3 / 2
        views[h.part] = h.about
      }
    } catch (e: Exception) { // no space, for example: the lap itself goes on
      lost++
      Log.w(TAG, "part ${h.part} not kept: ${e.javaClass.simpleName}")
    } finally {
      spare.add(f.nv21)
    }
  }

  // ---------------------------------------------------------------- the end

  /**
   * Camera thread, when the camera is back at the preview. Tells JS, lets the result go, and leaves the writing to the lap's thread.
   * A second call does nothing.
   */
  fun end(why: String) {
    synchronized(over) {
      if (!over.compareAndSet(false, true)) return
      tell(mapOf("floorLap" to mapOf("step" to "end", "end" to why, "bins" to track.news()["bins"])))
    }
    val ms = ms()
    endedAt = SystemClock.elapsedRealtime()
    latch.countDown()
    screen?.end()
    waiting = null
    shots.clear()
    exec.execute { close(why, ms) }
    exec.shutdown()
    if (sensing) OrientationHub.release()
    sensing = false
  }

  /** From the end of the lap until now. -1 = it isn't over. */
  private fun sinceEnd() = endedAt.let { if (it == 0L) -1L else SystemClock.elapsedRealtime() - it }

  /** For the log, right after the depth model was started, or not, because of [why]. */
  fun modelBegins(why: String?) {
    Log.i(TAG, "model {\"lap\":$number,\"afterMs\":${sinceEnd()},\"why\":${why?.let { "\"$it\"" }},\"screen\":${screen?.told()}}")
  }

  /**
   * What is made of the turn waits here, on its own thread, until the lap is over, and at the very end the result once more: "afterMs" is then what the
   * person waited after the lap. Never for ever: a camera thread that hangs can't hold it.
   */
  fun await() {
    val left = born + FloorTrack.ALL_MS + SPARE_MS - SystemClock.elapsedRealtime()
    val from = SystemClock.elapsedRealtime()
    val ok = runCatching { latch.await(max(0L, left), TimeUnit.MILLISECONDS) }.getOrDefault(false)
    Log.i(TAG, "result {\"lap\":$number,\"waitedMs\":${SystemClock.elapsedRealtime() - from},\"over\":$ok,\"afterMs\":${sinceEnd()}}")
  }

  /** The pictures for the join ([RoomFloor]), once, when the lap's thread is done. Null = the lap is not whole. Waits: never on the camera thread. */
  fun whole(): FloorViews? {
    exec.awaitTermination(WRITE_MS, TimeUnit.MILLISECONDS)
    return ready.also { ready = null }
  }

  /** Every part that was chosen is also written. */
  private fun allKept() = track.complete && views.count { it != null } == track.filled

  private fun close(why: String, ms: Long) {
    val heatAfter = heat()
    val freeAfter = freeBytes().second
    val heldBytes: Int
    try {
      held?.let { store(it) }
    } catch (e: OutOfMemoryError) {
      lost++
    }
    heldBytes = pictures.sumOf { it?.size ?: 0 }
    if (track.complete) ready = try {
      val all = pictures.copyOf()
      val small = packed.copyOf()
      FloorViews.of(shown.filterNotNull(), start, focalPx, sensorOrientation) {
        val part = it.getInt("part")
        if (small[part]) FloorViews.jpeg(all[part]!!) else FloorViews.nv21(all[part]!!, it.getInt("w"), it.getInt("h"))
      }
    } catch (e: Exception) {
      Log.w(TAG, "no pictures for the join: ${e.message}")
      null
    }
    pictures.fill(null)
    spare.clear()
    try {
      if (dir != null && track.running) {
        val o = JSONObject()
          .put("version", 1).put("id", dir.name).put("device", android.os.Build.MODEL).put("end", why).put("complete", allKept())
          .put("startBearing", start).put("epoch", epoch).put("realtime", true).put("focalPx", focalPx)
          .put("sensorOrientation", sensorOrientation).put("lens", lens ?: JSONObject.NULL).put("parts", FloorTrack.PARTS)
          .put("turnedDeg", track.turned).put("ms", ms).put("answerMs", track.answerMs).put("tiltMs", track.tiltMs).put("lost", lost)
          .put("heat", JSONObject().put("before", heatBefore).put("after", heatAfter).put("most", hottest))
          .put("freeMb", JSONObject().put("before", freeBefore / MB).put("after", freeAfter / MB))
          .put("views", JSONArray(views.filterNotNull())).put("frames", frames)
        val text = o.toString().toByteArray()
        // Under another name first: a floor.json that is there is whole
        val part = File(dir, "floor.part")
        part.writeBytes(text)
        if (!part.renameTo(File(dir, "floor.json"))) throw java.io.IOException("not renamed")
        written += text.size
      }
    } catch (e: Throwable) { // no space, or no memory for the text: there is no floor.json then
      Log.w(TAG, "no floor.json: ${e.javaClass.simpleName}")
      lost++
    } finally {
      dir?.let { RoomRecorder.release(it.name) }
    }
    Log.i(TAG, "end {\"lap\":$number,\"why\":\"$why\",\"complete\":${track.complete},\"parts\":${track.filled},\"turned\":${r1(track.turned)},\"ms\":$ms," +
      "\"tiltMs\":${track.tiltMs},\"frames\":${frames.length()},\"refused\":${JSONObject(refused as Map<*, *>)}}")
    Log.i(TAG, "sums {\"lap\":$number,\"speed\":${middle(speeds)},\"down\":${middle(downs)},\"heatBefore\":$heatBefore,\"heatAfter\":$heatAfter," +
      "\"heatMost\":$hottest,\"freeMbBefore\":${freeBefore / MB},\"freeMbAfter\":${freeAfter / MB},\"bytes\":$written,\"heldBytes\":$heldBytes,\"packed\":${packed.count { it }}," +
      "\"views\":${views.count { it != null }},\"lost\":$lost}")
  }

  private fun ms() = SystemClock.elapsedRealtime() - born

  companion object {
    const val TAG = "GlintFloor"
    const val TICK_MS = 250L
    /** PowerManager.THERMAL_STATUS_*: offered up to severe, over at critical, like the turn itself and [DepthModel]. A turn alone brings an A52s to severe. */
    const val OFFER_HEAT = PowerManager.THERMAL_STATUS_SEVERE
    const val TOO_HOT = PowerManager.THERMAL_STATUS_CRITICAL
    /** Of the turn's 36 parts: with fewer there is no whole turn to hang a floor on. */
    const val WHOLE_BINS = 33
    /** At most 8 looks a second. */
    private const val EVERY_MS = 125L
    private const val PAIR_MS = 300L
    private const val CHECK_MS = 1_000L
    private const val SPARE_MS = 5_000L
    private const val WRITE_MS = 20_000L
    private const val AROUND_NS = 50_000_000L
    /** One that is held, one being looked at, one that waits for its result. */
    private const val BUFFERS = 3
    private const val NEEDS_BYTES = 100_000_000L
    private const val MB = 1_000_000L

    /** Java memory that has to stay free for the room picture, which is made right after. */
    private const val HEAP_LEFT = 96_000_000L
    private fun roomy() = Runtime.getRuntime().let { it.maxMemory() - (it.totalMemory() - it.freeMemory()) } > HEAP_LEFT

    /** Radians between two orientations. */
    private fun angle(a: FloatArray, b: FloatArray): Double {
      var t = 0.0
      for (i in 0 until 9) t += a[i].toDouble() * b[i]
      return acos(((t - 1) / 2).coerceIn(-1.0, 1.0))
    }

    private fun r1(x: Double) = if (x.isFinite()) Math.round(x * 10) / 10.0 else -1.0

    /** [least, median, most], for the log */
    private fun middle(x: List<Double>): String = x.sorted().let { if (it.isEmpty()) "[]" else "[${r1(it.first())},${r1(it[it.size / 2])},${r1(it.last())}]" }
  }
}
