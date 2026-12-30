package expo.modules.glint

import android.app.ActivityManager
import android.content.Context
import android.hardware.camera2.CameraManager
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.android.OpenCVLoader
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfInt
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import java.io.File
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.max
import kotlin.math.sqrt

/** The floor of a room from above, as it is kept with it (docs/ROOMVIEW.md, 5.12). [side]: metres of the square; [ground]: z of the floor from the eye. */
class RoomGround(
  val side: Double, val ground: Double, val px: Int,
  /** mm: how far two halves of the measurements lie apart */
  val apart: Double,
  /** JPEG, [px] wide: x to the right of the turn's start from left to right, y ahead from top to bottom */
  val picture: ByteArray,
  /** PNG, 8 bit: how much of it to show */
  val on: ByteArray,
)

/** The pictures of a floor lap, in the order in which they lie round the circle, and what the sensor said for each. */
internal class FloorViews private constructor(
  val w: Int, val h: Int, /** which part of the circle each of them is */ val parts: List<Int>, val told: List<DoubleArray>, val spin: DoubleArray, val focal: Double,
  /** RGB, upright */
  val view: (Int) -> Mat,
) {
  companion object {
    /**
     * [views]: as [FloorLap] describes them. [start]: the bearing where the turn began. Throws IllegalStateException when no floor can be made of them.
     * [read]: the picture of one of them.
     */
    fun of(views: List<JSONObject>, start: Double, focal: Double, sensorOrientation: Int, read: (JSONObject) -> Mat): FloorViews {
      val n = FloorTrack.PARTS
      val good = views.filter { !it.isNull("matrix") }
      val have = good.map { it.getInt("part") }.toSet()
      if (have.size != good.size || good.size < FloorTrack.LEAST_PARTS || (0 until n).any { it !in have && (it + 1) % n !in have }) error("parts")
      val w = good[0].getInt("w")
      val h = good[0].getInt("h")
      if (good.any { it.getInt("w") != w || it.getInt("h") != h }) error("sizes")
      // which way round: from the order in which the parts were taken
      val time = good.sortedBy { it.getLong("ts") }.map { it.getInt("part") }
      val steps = time.zipWithNext { a, b -> Math.floorMod(b - a + n / 2, n) - n / 2 }.sorted()
      val right = (steps[(steps.size - 1) / 2] + steps[steps.size / 2]) / 2.0 >= 0
      val round = good.sortedBy { if (right) it.getInt("part") else -it.getInt("part") }
      val from = round.indices.minBy { round[it].getLong("ts") }
      val order = List(round.size) { round[(from + it) % round.size] }
      // the edge that was read first: with 90 degrees the right one
      val edge = when (sensorOrientation) { 90 -> -1; 270 -> 1; else -> 0 }
      val spin = DoubleArray(order.size) { k ->
        val v = order[k]
        val a = matrix(v, "before")
        val b = matrix(v, "after")
        val rate = if (a != null && b != null) {
          Math.toRadians(OrientationTracker.angleDiff(yaw(b, start), yaw(a, start))) / AROUND_S
        } else v.optDouble("speed", 0.0) * if (right) 1 else -1
        rate * v.optLong("skewNs") / 1e9 * edge
      }
      return FloorViews(w, h, order.map { it.getInt("part") }, order.map { PanoMath.rows(matrix(it, "matrix")!!, start) }, spin, focal) { read(order[it]) }
    }

    /** From the folder of a kept sweep. Its turn and its lap have to hang on the same sensor. */
    fun kept(dir: File, meta: JSONObject): FloorViews {
      val said = JSONObject(File(dir, "floor.json").readText())
      if (said.optInt("version") != 1) error("version")
      if (said.optInt("epoch", -1) != meta.optInt("epoch", -2)) error("epoch")
      val start = said.getDouble("startBearing")
      val views = meta.getJSONArray("views")
      val first = (0 until views.length()).map { views.getJSONObject(it) }.firstOrNull { !it.isNull("startBearing") }?.getDouble("startBearing")
      if (first != null && abs(OrientationTracker.angleDiff(first, start)) > 0.01) error("start")
      val all = said.getJSONArray("views")
      val there = (0 until all.length()).map { all.getJSONObject(it) }.filter { file(dir, it).length() >= it.getInt("w") * it.getInt("h") * 3L / 2 }
      return of(there, start, said.getDouble("focalPx"), said.getInt("sensorOrientation")) { nv21(file(dir, it).readBytes(), it.getInt("w"), it.getInt("h")) }
    }

    private fun file(dir: File, v: JSONObject) = File(dir, "f${v.getInt("part")}.nv21")
    private fun matrix(v: JSONObject, name: String): FloatArray? = v.optJSONArray(name)?.let { a -> FloatArray(9) { a.getDouble(it).toFloat() } }
    private fun yaw(m: FloatArray, start: Double) = PanoMath.rows(m, start).let { Math.toDegrees(atan2(it[6], it[7])) }

    /** All 256 steps, as the camera means them and a JPEG of it says. */
    fun nv21(b: ByteArray, w: Int, h: Int): Mat {
      val y = Mat(h, w, CvType.CV_8UC1)
      val few = Mat(h / 2, w / 2, CvType.CV_8UC2)
      val vu = Mat()
      val all = Mat()
      try {
        y.put(0, 0, b, 0, w * h)
        few.put(0, 0, b, w * h, w * h / 2)
        Imgproc.resize(few, vu, Size(w.toDouble(), h.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR)
        Core.merge(listOf(y, vu), all)
        return Mat().also { Imgproc.cvtColor(all, it, Imgproc.COLOR_YCrCb2RGB) }
      } finally {
        y.release(); few.release(); vu.release(); all.release()
      }
    }

    fun jpeg(b: ByteArray): Mat {
      val from = MatOfByte(*b)
      val bgr = try { Imgcodecs.imdecode(from, Imgcodecs.IMREAD_COLOR) } finally { from.release() }
      try {
        if (bgr.empty()) error("damaged")
        return Mat().also { Imgproc.cvtColor(bgr, it, Imgproc.COLOR_BGR2RGB) }
      } finally {
        bgr.release()
      }
    }

    /** Between "before" and "after" (FloorLap.AROUND_NS to each side). */
    private const val AROUND_S = 0.1
  }
}

/**
 * Puts the real floor into a room that had a floor lap (docs/ROOMVIEW.md, 5.12). The pictures of the lap wait in memory until the room is
 * stored and has its distances and nobody uses a camera; then [FloorPano] joins them, slowly and with low priority, and the stored
 * picture gets its floor if the check finds nothing wrong with it. Any failure = the floor stays as it always was.
 *
 * After that, and whatever came of it, [SphereRun] makes the pictures for the look from inside out of the same photos and those of the turn
 * ([RoomSphere]). It needs neither the floor from above nor distances. Any failure = one sees the band alone.
 *
 * One room at a time. It is dropped when the next sweep starts, when the picture is deleted, and with the app. JS hears that it is being
 * made and how it ended through [listener] (event onRoomShape, "floor") and [news]; a room that is open lays it out itself ([watchers]).
 */
internal object RoomFloor {
  private const val TAG = FloorLap.TAG
  private const val LOOK_MS = 1_000L
  private const val CALM_MS = 4_000L
  private const val KEEP_MS = 20 * 60_000L
  private const val TRIES = 3
  /** Out of sight, too hot, or the AI answers: so long it waits where it is. After that it lets go of its memory and begins again later. */
  private const val PAUSE_MS = 2 * 60_000L
  /** The same while the inside view is made: that holds far more, and Android ends big apps that nobody sees. */
  private const val DISC_PAUSE_MS = 12_000L
  /** So much of Java's own memory stays free for the app itself: running out would end it, not only this work. */
  private const val HEAP_LEFT = 32_000_000L
  /** Free memory it wants before it begins. A first guess: not measured on a phone. */
  private const val NEEDS_BYTES = 500_000_000L
  /** The same for the inside view: on the laptop it holds about 600 MB beyond the photos at most, Java's part (200) counted. Not measured on a phone. */
  private const val DISC_NEEDS_BYTES = 700_000_000L
  /** Low, but not among what Android gives hardly any time at all (from 10 on): somebody waits for it a little. */
  private const val PRIORITY = Process.THREAD_PRIORITY_BACKGROUND + Process.THREAD_PRIORITY_MORE_FAVORABLE
  private const val THREADS = 2
  private const val QUALITY = 88
  /** Most of the disc's work is one photo at a time. */
  private const val DISC_THREADS = 3
  /** The second one only when a room gets too big for its entry with the first. */
  private val DISC_QUALITY = intArrayOf(90, 80)

  /** What becomes of the floor of a room, for JS (FloorNews in Glint.types.ts). */
  private const val COMING = "coming"
  const val READY = "ready"
  /** The check has found something wrong with it. */
  private const val UNFIT = "unfit"
  private const val FAILED = "failed"

  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null
  /** Rooms that are on the screen: each is told the id of a picture that has its floor now. Any thread. */
  val watchers = CopyOnWriteArraySet<(String) -> Unit>()

  /** The switch "Floor lap" (room.floor), Settings, Developer. Only "on" switches it on; else floors that are stored are not shown either. */
  fun on(ctx: Context) = ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.floor", null) == "on"

  /** The switch for the look from inside as photos (room.sphere). Only "off" switches it off; discs that are stored are not shown then either. */
  fun sphere(ctx: Context) = ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.sphere", null) != "off"

  private class Held(val ctx: Context, val id: String, val level: RoomPano.Level?, val marks: List<SphereMark>, val lap: () -> FloorViews?) {
    val born = SystemClock.elapsedRealtime()
    @Volatile var gone = false
    /** Something of the lap is in the room already, whatever becomes of the rest. */
    @Volatile var stored = false
  }

  private var held: Held? = null // guarded by this
  private var said: Pair<String, String>? = null // guarded by this

  /** The last room with a whole lap and what becomes of its floor, as long as the app runs. */
  val news: Map<String, String>? get() = synchronized(this) { said }?.let { mapOf("id" to it.first, "state" to it.second) }

  /**
   * [lap] is asked on a thread of its own and may wait. It gives the pictures once; null = no whole lap. [level]: the photos of the turn, null =
   * there will be no disc. [marks]: the finds on the room's picture.
   */
  fun hold(ctx: Context, id: String, level: RoomPano.Level?, marks: List<SphereMark>, lap: () -> FloorViews?) {
    drop()
    val h = Held(ctx.applicationContext, id, level, marks, lap)
    synchronized(this) { held = h }
    Thread({
      Process.setThreadPriority(PRIORITY)
      val end = try {
        work(h)
      } catch (e: Throwable) { // incl. OutOfMemoryError: the room stays as it is
        Log.w(TAG, "no floor: ${e.message?.take(60) ?: e.javaClass.simpleName}")
        if (h.stored) READY else FAILED
      }
      if (end != null) say(h, end) else synchronized(this) { if (held === h) held = null }
    }, "glint-ground").start()
  }

  /** Nothing is said any more of one that was dropped or forgotten. */
  private fun say(h: Held, state: String) {
    synchronized(this) {
      if (held !== h) return
      said = h.id to state
      if (state != COMING) held = null
    }
    tell(h.id, state)
  }

  /** The phone is needed for something else. JS is told that nothing more comes, if it was told that a floor is coming. */
  fun drop() {
    val (h, end) = synchronized(this) {
      val h = held ?: return
      h.gone = true
      held = null
      if (said?.first != h.id) return
      val end = if (h.stored) READY else FAILED
      said = h.id to end
      h to end
    }
    tell(h.id, end)
  }

  /** The picture has been deleted (null = perhaps all of them): nobody has to be told. */
  fun forget(id: String?) = synchronized(this) {
    held?.takeIf { id == null || it.id == id }?.let { it.gone = true; held = null }
    if (id == null || said?.first == id) said = null
  }

  /** Stopped from outside: worth another try. [counts]: one of [TRIES]. */
  private class Stopped(val counts: Boolean = true) : Exception("stopped")

  /** How it ended; null = there was nothing to make a floor of. */
  private fun work(h: Held): String? {
    val lap = h.lap() ?: return null.also { Log.i(TAG, "no floor: the lap is not whole") }
    say(h, COMING)
    val power = h.ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
    val cameras = h.ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    val busy = ConcurrentHashMap.newKeySet<String>()
    val watch = object : CameraManager.AvailabilityCallback() { // says how things are when it is registered, then every change
      override fun onCameraAvailable(cameraId: String) { busy.remove(cameraId) }
      override fun onCameraUnavailable(cameraId: String) { busy.add(cameraId) }
    }
    fun calm() = inFront() && DeviceState.thermal(power) < FloorLap.TOO_HOT && LlmEngine.state !in AI_AT_WORK
    var looked = 0L // guarded by h
    val big = AtomicBoolean(false) // the inside view is being made; asked from every thread
    /** From every thread of the join. A camera or short memory stops it; for the rest it waits a while right here. */
    fun check() {
      if (h.gone) throw Stopped()
      val from = SystemClock.elapsedRealtime()
      if (!synchronized(h) { (from - looked > 250).also { if (it) looked = from } }) return
      while (true) {
        if (h.gone || busy.isNotEmpty() || memory(h.ctx).lowMemory || heapLeft() < HEAP_LEFT) throw Stopped()
        if (calm()) return
        if (SystemClock.elapsedRealtime() - from > (if (big.get()) DISC_PAUSE_MS else PAUSE_MS)) throw Stopped(counts = false)
        Thread.sleep(250)
      }
    }
    cameras.registerAvailabilityCallback(watch, Handler(Looper.getMainLooper()))
    try {
      // how each of the two ended; null = still to do
      var floor: String? = null
      var disc: String? = if (h.level != null && sphere(h.ctx)) null else FAILED
      var tries = 0
      var since = 0L // when it became quiet; 0 = it is not
      while (!h.gone && (floor == null || disc == null)) {
        if (tries >= TRIES) { // it was stopped too often: the disc gets its own tries
          if (floor == null) floor = FAILED else disc = FAILED
          tries = 0
          continue
        }
        Thread.sleep(LOOK_MS)
        val now = SystemClock.elapsedRealtime()
        if (now - h.born > KEEP_MS) break
        val m = memory(h.ctx)
        val free = busy.isEmpty() && !m.lowMemory && m.availMem >= (if (floor == null) NEEDS_BYTES else DISC_NEEDS_BYTES) && calm()
        if (!free || RoomLater.pictureId == h.id) { since = 0; continue } // its distances first
        if (since == 0L) since = now
        if (now - since < CALM_MS) continue
        since = 0
        tries++
        val hot = DeviceState.thermal(power) >= PowerManager.THERMAL_STATUS_SEVERE
        big.set(floor != null)
        Log.i(TAG, "${if (big.get()) "disc" else "floor"} begins, ${m.availMem / 1_000_000} MB free, ${heapLeft() / 1_000_000} of Java's")
        val room = RoomFiles.stored(h.ctx, h.id).pano ?: return if (h.stored) READY else FAILED
        try {
          if (floor == null) {
            floor = part("floor") { ground(h, lap, room, if (hot) 1 else THREADS, ::check) }
            if (floor == READY) {
              h.stored = true
              if (disc == null) for (w in watchers) runCatching { w(h.id) } // the disc takes minutes more
            }
          } else {
            disc = part("disc") { below(h, lap, room, if (hot) 2 else DISC_THREADS, ::check) }
          }
          tries = 0
        } catch (e: Stopped) {
          Log.i(TAG, "${if (floor == null) "floor" else "disc"} stopped, try $tries")
          if (!e.counts) tries--
        }
      }
      Log.i(TAG, "lap over {\"floor\":\"$floor\",\"disc\":\"$disc\",\"s\":${(SystemClock.elapsedRealtime() - h.born) / 1000},\"wanted\":${!h.gone}}")
      return if (h.stored) READY else if (floor == UNFIT) UNFIT else FAILED
    } finally {
      cameras.unregisterAvailabilityCallback(watch)
    }
  }

  /** One of the two must not cost the room the other. */
  private fun part(name: String, run: () -> String): String = try {
    run()
  } catch (e: Stopped) {
    throw e
  } catch (e: Throwable) { // incl. OutOfMemoryError: the room stays as it is
    Log.w(TAG, "no $name: ${e.message?.take(60) ?: e.javaClass.simpleName}")
    FAILED
  }

  /** The floor from above. */
  private fun ground(h: Held, lap: FloorViews, room: PanoSource, threads: Int, check: () -> Unit): String {
    if (room.depth == null) return FAILED.also { Log.i(TAG, "no floor: the room has no distances") }
    val made = join(lap, room, threads, check)
    val ground = made.ground ?: return UNFIT
    if (!RoomFiles.addFloor(h.ctx, h.id, ground) { !h.gone }) return FAILED.also { Log.i(TAG, "no floor: not stored") }
    Log.i(TAG, "floor stored after ${(SystemClock.elapsedRealtime() - h.born) / 1000} s")
    return READY
  }

  /** The pictures for the look from inside. */
  private fun below(h: Held, lap: FloorViews, room: PanoSource, threads: Int, check: () -> Unit): String {
    val made = disc(h.ctx, h.id, views(lap, h.level!!, room, h.marks), threads, null, { !h.gone }, check)
    if (!made.stored) return FAILED
    h.stored = true
    // Dropped in the very moment it was stored, by a new sweep: nobody else says it any more
    if (h.gone) {
      synchronized(this) { if (said?.first == h.id) said = h.id to READY }
      tell(h.id, READY)
    }
    return READY
  }

  /** What becomes of the floor of this room. The finds keep their places in the old band; the screen moves them with [RoomSphere.moved]. */
  fun tell(id: String, state: String) {
    if (state == READY) for (w in watchers) runCatching { w(id) }
    runCatching {
      listener?.invoke(mapOf("pictureId" to id, "floor" to state, "layout" to null, "depthWhy" to null, "spots" to emptyList<Any>(),
        "coverage" to emptyList<Any>(), "startBearing" to 0.0, "epoch" to 0, "views" to 0))
    }
  }

  /** [ground]: null = it must not be shown, [out] says why. [log]: numbers only. */
  class Made(val ground: RoomGround?, val out: FloorOut, val z: Double, val ms: Long, val log: List<String>)

  /** Joins a lap to the room [s]. Slow, on the calling thread and [threads] more; throws what [check] throws, or IllegalStateException. */
  fun join(lap: FloorViews, s: PanoSource, threads: Int = THREADS, check: () -> Unit): Made {
    if (!OpenCVLoader.initLocal()) error("no OpenCV")
    val since = SystemClock.elapsedRealtime()
    return join(lap, s, PanoBox.plain(s), threads, since, check)
  }

  /** [room]: what [s] holds, unpacked. */
  fun join(lap: FloorViews, s: PanoSource, room: PanoBox.Plain, threads: Int, since: Long, check: () -> Unit): Made {
    val from = input(lap, s, room)
    val log = ArrayList<String>()
    val out = crewed(threads) { FloorPano(from, it, { log.add(it) }, check).run() }
    val ms = SystemClock.elapsedRealtime() - since
    Log.i(TAG, "floor {\"why\":${out.why?.let { "\"$it\"" }},\"ms\":$ms,\"signs\":${numbers(out.signs)}}")
    return Made(if (out.why == null) pack(out, from.ground) else null, out, from.ground, ms, log)
  }

  private fun <T> crewed(threads: Int, run: (Crew) -> T): T {
    val pool = Executors.newFixedThreadPool(threads) { r ->
      Thread({
        Process.setThreadPriority(PRIORITY)
        r.run()
      }, "glint-ground-n")
    }
    try {
      return run(Crew(pool))
    } finally {
      pool.shutdownNow()
    }
  }

  // ---------------------------------------------------------------- the inside view: the turn's picture made again, and what lies below it

  /** Everything the builder gets, from a scan as from a kept sweep. */
  fun views(lap: FloorViews, level: RoomPano.Level, s: PanoSource, marks: List<SphereMark>): SphereRoom {
    val order = lap.parts.indices.sortedBy { lap.parts[it] } // the lap may have gone to the left
    val views = SphereViews(
      lap.w, lap.h, lap.focal, order.map { SphereShot(lap.parts[it], lap.told[it], null, lap.spin[it]) }, { lap.view(order[it]) },
      level.sides.map { v -> SphereShot(v.view, v.rows, DoubleArray(3) { v.at[it] * level.arm }, 0.0) }, { SphereViews.read(level.sides[it].jpeg, Imgcodecs.IMREAD_REDUCED_GRAYSCALE_2) },
      StoredBand(s.width, s.height, s.topDeg.toDouble(), s.heightDeg.toDouble(), s.tiles, s.seen), marks,
    )
    return SphereRoom(views, { SphereViews.rgb(level.sides[it].jpeg) }, s.depth?.mm, s.depth?.w ?: 0, s.depth?.h ?: 0)
  }

  /** [alone]: as [SphereRun.Made.alone]. [about]: numbers only. */
  class Disc(val alone: String?, val stored: Boolean, val about: JSONObject)

  /**
   * Builds the inside view and stores it with the room [id] (null = nowhere). [files]: dev, a folder for the picture and what there is to say about
   * it. Slow; throws what [check] throws, or whatever goes wrong in between.
   */
  fun disc(ctx: Context, id: String?, r: SphereRoom, threads: Int, files: File?, keep: () -> Boolean, check: () -> Unit): Disc {
    if (!OpenCVLoader.initLocal()) error("no OpenCV")
    val since = SystemClock.elapsedRealtime()
    val log = Collections.synchronizedList(ArrayList<String>())
    val v = r.views
    val about = JSONObject().put("floor", v.floor.size).put("level", v.level.size).put("threads", threads)
    val most = Most()
    try {
      val made = most.use { crewed(threads) { crew -> SphereRun.run(r, crew, { log.add(it) }, check) } }
      try {
        about.put("alone", made.alone ?: JSONObject.NULL).put("again", made.again).put("steps", JSONObject(made.ms as Map<*, *>))
          .put("stepMb", JSONObject(made.steps.associate { it.name to it.most })).put("signs", numbers(made.signs))
          .put("marks", JSONArray().also { a -> made.painted.marks.forEach { m -> a.put(JSONArray(listOf(m.id, m.rel, m.elevation, m.sure))) } })
        var stored = false
        for (quality in DISC_QUALITY) {
          if (stored || !keep()) break
          val parts = SphereParts.of(made.painted, v.band, quality, check)
          about.put("kB", parts.bytes / 1000).put("quality", quality).put("look", about(parts.look))
          if (quality == DISC_QUALITY[0]) files?.let { write(it, parts) }
          if (id == null) break
          stored = RoomFiles.addSphere(ctx, id, sphere(parts, v.marks), keep)
        }
        about.put("stored", stored)
        return Disc(made.alone, stored, about)
      } finally {
        made.close()
      }
    } catch (e: Throwable) {
      about.put("why", "failed").put("error", e.message?.take(120) ?: e.javaClass.simpleName)
      throw e
    } finally {
      about.put("ms", SystemClock.elapsedRealtime() - since).put("memory", most.told())
      Log.i(TAG, "disc $about")
      files?.let { f -> runCatching { File(f, "sphere.json").writeText(JSONObject(about.toString()).put("log", JSONArray(synchronized(log) { log.toList() })).toString()) } }
    }
  }

  /** As it is stored. A find has its own entry among the moves, first: it was looked for at its very place. */
  private fun sphere(p: SphereParts, finds: List<SphereMark>): RoomSphere {
    val own = p.marks.mapNotNull { m ->
      val from = finds.firstOrNull { it.id == m.id } ?: return@mapNotNull null
      floatArrayOf(from.rel.toFloat(), from.elevation.toFloat(), OrientationTracker.angleDiff(m.rel, from.rel).toFloat(), (m.elevation - from.elevation).toFloat(), if (m.sure) 1f else 0f)
    }
    val moves = (own + p.table).flatMap { it.asList() }.toFloatArray()
    val l = p.look
    val low = p.low?.let { RoomLow(it.edge.toFloat(), it.px, it.small, it.on, it.tiles, l.edgeUp.toFloat(), l.plainBelowFeet.toFloat()) }
    return RoomSphere(p.top.toFloat(), p.preview, p.seen, p.tiles, low, l.edgeUp.toFloat(), l.edgeDown.toFloat(), l.mostHigh.toFloat(), l.startMiddle.toFloat(), l.startHigh.toFloat(), moves)
  }

  private fun about(l: SphereLook): JSONObject = JSONObject().put("edgeUp", l.edgeUp).put("edgeDown", l.edgeDown).put("mostHigh", l.mostHigh).put("startMiddle", l.startMiddle)
    .put("startHigh", l.startHigh).put("plainBelowFeet", l.plainBelowFeet).put("askAgain", JSONArray(l.askAgain.toList()))

  /** Dev: the pictures as the app keeps them. */
  private fun write(to: File, p: SphereParts) {
    p.tiles.forEachIndexed { k, b -> File(to, "inner_$k.jpg").writeBytes(b) }
    File(to, "inner_seen.png").writeBytes(p.seen)
    p.low?.let { l ->
      l.tiles.forEachIndexed { k, b -> File(to, "disc_$k.jpg").writeBytes(b) }
      File(to, "disc_on.png").writeBytes(l.on)
    }
  }

  private fun encoded(kind: String, m: Mat, quality: Int? = null): ByteArray {
    val b = MatOfByte()
    val how = if (quality == null) MatOfInt() else MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, quality)
    try {
      if (!Imgcodecs.imencode(kind, m, b, how)) error("not packed")
      return b.toArray()
    } finally {
      b.release(); how.release()
    }
  }

  /** The most memory the app held while something ran, looked at ten times a second: OpenCV's pictures are in the native part. */
  private class Most : Closeable {
    private fun native() = Debug.getNativeHeapAllocatedSize()
    private fun java() = Runtime.getRuntime().let { it.totalMemory() - it.freeMemory() }
    private val before = native() + java()
    @Volatile private var native = 0L
    @Volatile private var java = 0L
    @Volatile private var both = before
    @Volatile private var over = false
    private val look = Thread({
      while (!over) {
        val n = native()
        val j = java()
        native = max(native, n)
        java = max(java, j)
        both = max(both, n + j)
        runCatching { Thread.sleep(100) }
      }
    }, "glint-ground-mem").apply { isDaemon = true; start() }

    override fun close() { over = true; look.interrupt() }
    fun told(): JSONObject = JSONObject().put("beforeMb", before / MB).put("mostMb", both / MB).put("nativeMb", native / MB).put("javaMb", java / MB)
  }
  private const val MB = 1_000_000L

  /** JSON knows no NaN and would throw: a sign that could not be worked out must not cost the room what was made. */
  fun numbers(signs: Map<String, Double>) = JSONObject().also { o -> signs.forEach { (k, v) -> o.put(k, if (v.isFinite()) Math.rint(v * 1000) / 1000 else JSONObject.NULL) } }

  private fun input(lap: FloorViews, s: PanoSource, room: PanoBox.Plain): FloorIn {
    val shape = room.shape ?: error("the room has no shape")
    val n = room.w * room.h
    val rgb = ByteArray(n * 3)
    val row = ByteArray(room.w * 4)
    val px = room.pixels.duplicate()
    for (y in 0 until room.h) {
      px.position(y * row.size)
      px.get(row)
      for (x in 0 until room.w) for (c in 0..2) rgb[(y * room.w + x) * 3 + c] = row[x * 4 + c]
    }
    // the nearest place of the mask, as OpenCV does it
    val seen = BooleanArray(n) { room.seen[it / room.w * room.seenH / room.h * room.seenW + it % room.w * room.seenW / room.w] }
    return FloorIn(
      lap.w, lap.h, lap.view, lap.told, lap.spin, lap.focal, rgb, room.w, room.h, seen, Pic(shape.truthW, shape.truthH, 1, shape.seenAt()),
      s.topDeg.toDouble(), s.heightDeg.toDouble(), shape.ground, shape.walls(),
    )
  }

  private fun pack(o: FloorOut, ground: Double): RoomGround {
    fun packed(m: Mat, kind: String, quality: Int?): ByteArray = try { encoded(kind, m, quality) } finally { m.release() }
    val rgb = Mat(FloorPano.PX, FloorPano.PX, CvType.CV_8UC3)
    rgb.put(0, 0, o.rgb)
    Imgproc.cvtColor(rgb, rgb, Imgproc.COLOR_RGB2BGR)
    val on = Mat(FloorPano.ON, FloorPano.ON, CvType.CV_8UC1)
    on.put(0, 0, o.on)
    return RoomGround(
      FloorPano.SIDE, ground, FloorPano.PX, o.signs["apart"] ?: 0.0,
      packed(rgb, ".jpg", QUALITY), packed(on, ".png", null),
    )
  }

  /** Dev: what was made, also when it must not be shown, next to the other files of a rebuild. */
  fun write(to: File, m: Made) {
    if (m.out.rgb.isNotEmpty()) pack(m.out, m.z).let {
      File(to, "floor.jpg").writeBytes(it.picture)
      File(to, "floor_on.png").writeBytes(it.on)
    }
    File(to, "floor.json").writeText(about(m).put("side", FloorPano.SIDE).put("ground", m.z).put("log", JSONArray(m.log))
      .put("poses", JSONArray(m.out.poses.map { p -> JSONArray(p.map { Math.rint(it * 1e5) / 1e5 }) })).toString())
  }

  fun about(m: Made): JSONObject = JSONObject().put("why", m.out.why ?: JSONObject.NULL).put("ms", m.ms)
    .put("signs", numbers(m.out.signs)).put("steps", JSONObject(m.out.ms as Map<*, *>)).put("kB", m.ground?.let { (it.picture.size + it.on.size) / 1000 } ?: 0)

  /**
   * The stored room that was made from the same turn as [s]: its picture lies on this one, detail on detail. A lap may be joined to such a
   * room, for it hangs on the same directions; and it is joined to that room's own picture and distances and has to pass the check there.
   * Null = none, or it isn't clear.
   */
  fun twin(ctx: Context, s: PanoSource, ids: List<String>): String? {
    val mine = detail(s)
    val all = ids.mapNotNull { id ->
      val o = runCatching { RoomFiles.stored(ctx, id).pano }.getOrNull() ?: return@mapNotNull null
      if (o.depth == null || abs(o.topDeg - s.topDeg) > SAME_DEG || abs(o.heightDeg - s.heightDeg) > SAME_DEG) return@mapNotNull null
      id to runCatching { alike(mine, detail(o)) }.getOrDefault(0.0)
    }.sortedByDescending { it.second }
    Log.i(TAG, "twin ${all.take(3).map { Math.rint(it.second * 1000) / 1000 }} of ${ids.size}")
    return all.firstOrNull()?.takeIf { it.second >= SAME && (all.getOrNull(1)?.second ?: 0.0) < it.second - SAME_CLEAR }?.first
  }

  /** The detail of the picture without its light, a pixel every 0.35 degrees all round and from [DETAIL_TOP] down; 0 = nobody looked there. */
  private fun detail(s: PanoSource): FloatArray = PanoBox.plain(s, false).let { p -> detail(p, s.topDeg.toDouble(), s.heightDeg.toDouble()) }

  fun detail(p: PanoBox.Plain, top: Double, high: Double): FloatArray {
    val rgba = Mat(p.h, p.w, CvType.CV_8UC4, p.pixels)
    val grey = Mat()
    val g = Mat()
    try {
      Imgproc.cvtColor(rgba, grey, Imgproc.COLOR_RGBA2GRAY)
      grey.convertTo(g, CvType.CV_32F)
      val x = FloatArray(DETAIL_W * DETAIL_H) { (it % DETAIL_W + 0.5f) * p.w / DETAIL_W - 0.5f }
      val y = FloatArray(DETAIL_W * DETAIL_H) { ((top - DETAIL_TOP + (it / DETAIL_W + 0.5) * 360 / DETAIL_W) / high * p.h - 0.5).toFloat() }
      val seen = BooleanArray(x.size) { k ->
        val r = (y[k] + 0.5f) / p.h
        r in 0f..0.999f && p.seen[(r * p.seenH).toInt() * p.seenW + (k % DETAIL_W) * p.seenW / DETAIL_W]
      }
      return FloorPano.calm(FloorCv.read(g, x, y, DETAIL_W, DETAIL_H), seen, 6.0, 1.5).a
    } finally {
      rgba.release(); grey.release(); g.release()
    }
  }

  fun alike(a: FloatArray, b: FloatArray): Double {
    var ab = 0.0
    var aa = 0.0
    var bb = 0.0
    var n = 0
    for (i in a.indices) if (a[i] != 0f && b[i] != 0f) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; n++ }
    return if (n < a.size / 5) 0.0 else ab / sqrt(max(aa * bb, 1e-9))
  }

  private const val DETAIL_W = 1024
  private const val DETAIL_H = 256
  private const val DETAIL_TOP = 40.0
  private const val SAME_DEG = 3f
  /** Two pictures made of the same views: 0.83 and more; of other sweeps 0.11 at most; the same one turned by 0.7 degrees 0.66. */
  private const val SAME = 0.75
  private const val SAME_CLEAR = 0.2

  /** The phone is about to stop other apps for want of memory. Cheap: Android keeps the number. */
  fun short(ctx: Context) = memory(ctx).lowMemory
  private fun memory(ctx: Context) = ActivityManager.MemoryInfo().also { (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it) }
  private fun heapLeft() = Runtime.getRuntime().let { it.maxMemory() - it.totalMemory() + it.freeMemory() }
  /** LlmEngine.state while somebody waits for an answer */
  private val AI_AT_WORK = setOf("loading", "busy")

  /** The app is the one on the screen. */
  private fun inFront(): Boolean {
    val me = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(me)
    return me.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}
