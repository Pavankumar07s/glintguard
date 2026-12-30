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

    /** As they were kept until the inside view is made ([LapKeep]). */
    fun kept(k: LapPhotos): FloorViews =
      FloorViews(k.w, k.h, k.lap.map { it.part }, k.lap.map { it.told }, DoubleArray(k.lap.size) { k.lap[it].spin }, k.focal) { jpeg(k.lap[it].jpeg) }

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
 * Makes the real pictures of a room that had a floor lap (docs/ROOMVIEW.md, 5.12 to 5.15). The photos of the lap wait until the room is stored and has its
 * distances and nobody uses a camera. Then, slowly and with low priority, one after the other:
 * 1. "disc": [SphereRun] makes the pictures for the look from inside out of these photos and those of the turn ([RoomSphere]). They are stored and shown at once,
 *    also in the old shape of the view from above.
 * 2. "space": [SpaceRun] makes the room from above out of those very pictures ([SpaceRoom3]). Whatever becomes of it, 1 is there.
 * 3. "floor": only when 1 could not be done, [FloorPano] joins the lap to a floor for the old shape, if the check finds nothing wrong with it.
 *
 * The photos are also written to the disk at once ([LapKeep]) and stay there until 2 is over. So a new sweep, a closed app or a phone that is switched off only puts it
 * off: [wake] goes on with the rooms that still wait, the newest first. One room at a time, on one thread. What was finished of 1 when it was stopped is not made twice
 * as long as the app runs ([Begun]).
 *
 * JS hears what becomes of a room through [listener] (event onRoomShape), [news] and [pending]; a room that is open lays it out itself ([watchers]).
 */
internal object RoomFloor {
  private const val TAG = FloorLap.TAG
  private const val LOOK_MS = 500L
  /** So long nobody has to need the phone. Short: a room that was just scanned is looked at now, and a stop costs only time. */
  private const val CALM_MS = 2_000L
  /** The same for a room that was scanned earlier: the app starts first, and what follows a sweep comes first ([AFTER_SWEEP_MS] after the last camera). */
  private const val CALM_LATER_MS = 6_000L
  private const val AFTER_SWEEP_MS = 30_000L
  /** So long it waits for distances that come later ([RoomLater]): without them the picture of the turn isn't made again. But a phone too hot for them can be cool enough for this. */
  private const val DISTANCES_MS = 5 * 60_000L
  /** So long the photos stay in memory; after that they are read from the disk. */
  private const val KEEP_MS = 20 * 60_000L
  /** So long the finished steps of a room that was stopped are kept, 40 MB at most for all of them ([SphereRest.MOST]). Sooner they go when the phone gets short of memory. */
  private const val BEGUN_MS = 10 * 60_000L
  private const val BEGUN_LOOK_MS = 2_000L
  /** Out of sight for so long, nothing waits any more: [wake] begins again. */
  private const val LEFT_MS = 10_000L
  private const val TRIES = 3
  /** Of the [LapKeep.TRIES] of a kept room, so many at most one after the other: the last one is for another time. */
  private const val AT_ONCE = 2
  /** Out of sight, too hot, or the AI answers: so long it waits where it is. After that it lets go of its memory and begins again later. */
  private const val PAUSE_MS = 2 * 60_000L
  /** The same while the inside view or the room from above is made: that holds far more, and Android ends big apps that nobody sees. */
  private const val DISC_PAUSE_MS = 12_000L
  /** So much of Java's own memory stays free for the app itself: running out would end it, not only this work. */
  private const val HEAP_LEFT = 32_000_000L
  /** Free memory it wants before it begins, beyond the mark at which Android calls it short ([check] stops there, and that costs a try). A first guess: not measured on a phone. */
  private const val NEEDS_BYTES = 500_000_000L
  /** The same for the inside view. On the A52s the app grew by 500 to 700 MB (30 December). */
  private const val DISC_NEEDS_BYTES = 700_000_000L
  /** The same for the room from above. Measured there: 210 to 430 MB. */
  private const val SPACE_NEEDS_BYTES = 500_000_000L
  /** Low, but not among what Android gives hardly any time at all (from 10 on): somebody waits for it a little. */
  private const val PRIORITY = Process.THREAD_PRIORITY_BACKGROUND + Process.THREAD_PRIORITY_MORE_FAVORABLE
  private const val THREADS = 2
  private const val QUALITY = 88
  /** Of the photos of a lap on the disk ([LapKeep]), as those of the turn. */
  private const val KEEP_QUALITY = 95
  /** Most of the disc's work is one photo at a time. */
  private const val DISC_THREADS = 3
  /** The second one only when a room gets too big for its entry with the first. */
  private val DISC_QUALITY = intArrayOf(90, 80)

  /** What becomes of the floor of a room, for JS (FloorNews in Glint.types.ts). */
  private const val COMING = "coming"
  const val READY = "ready"
  /** The check has found something wrong with it. */
  private const val UNFIT = "unfit"
  const val FAILED = "failed"

  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null
  /** Rooms that are on the screen: each is told the id of a picture that has its floor now. Any thread. */
  val watchers = CopyOnWriteArraySet<(String) -> Unit>()

  /** The switch "Floor lap" (room.floor), Settings, Developer. Only "on" switches it on; else floors that are stored are not shown either. */
  fun on(ctx: Context) = ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.floor", null) == "on"

  /** The switch for the look from inside as photos (room.sphere). Only "off" switches it off; discs that are stored are not shown then either. */
  fun sphere(ctx: Context) = ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.sphere", null) != "off"

  /** [lap]: null = it was scanned earlier, and what it is made of is on the disk ([LapKeep]). */
  private class Held(val ctx: Context, val id: String, val level: RoomPano.Level?, val marks: List<SphereMark>, /** of the disc, so far */ var tries: Int, val lap: (() -> FloorViews?)?) {
    val born = SystemClock.elapsedRealtime()
    /** Nothing is made of it now. [deleted]: the room itself has gone. */
    @Volatile var gone = false
    @Volatile var deleted = false
    @Volatile var over = false
    /** Its photos are being written to the disk; they are there, and wait until its disc is made. */
    @Volatile var keeping = false
    @Volatile var kept = lap == null
    /** Something of the lap is in the room already, whatever becomes of the rest. [inside]: also in the look from inside. */
    @Volatile var stored = false
    @Volatile var inside = false
    @Volatile var unfit = false
    /** The lap was a whole one: only then JS hears of it. */
    @Volatile var whole = false
    var told: String? = null // guarded by RoomFloor
    private var counted = false

    /** Counts the try that begins, and takes it back when it ends through no fault of the room. False = it could not be written down. From any thread. */
    fun count(on: Boolean): Boolean = synchronized(this) {
      if (counted == on) return true
      counted = on
      tries += if (on) 1 else -1
      !kept || LapKeep.count(ctx, id, if (on) 1 else -1, level?.arm)
    }
    /** It has ended, and stays counted. */
    fun counted() = synchronized(this) { counted = false }
  }

  /**
   * What is finished of a room, so that a stop costs only the step it was in. Only in memory, never on the disk: these are photos of the room. A new sweep may come
   * between, and its room is made first, so there can be more than one. It goes when the room is made or deleted, after [BEGUN_MS], and when memory is short.
   */
  private class Begun(val id: String) {
    val steps = SphereRest()
    /** the inside view is stored, and this is what the room from above is made of. [steps] are gone then */
    @Volatile var made: Disc? = null
    /** since when nobody works on it; 0 = somebody does */
    @Volatile var since = 0L
    val bytes: Long get() = steps.bytes + (made?.sphere?.let { s -> s.tiles.sumOf { it.size.toLong() } + (s.low?.tiles?.sumOf { it.size.toLong() } ?: 0L) } ?: 0L)
  }

  private class News(val id: String, val floor: String, val inside: String)

  // all guarded by this
  /** What is wanted: it is being made, or comes next. */
  private var held: Held? = null
  /** What the thread is at, also when it is no longer wanted. */
  private var now: Held? = null
  private var worker: Thread? = null
  private var woken = false
  /** Kept rooms that did not work out: not again before [wake]. */
  private val tired = HashSet<String>()
  private var said: News? = null
  /** the one that was worked on last comes last */
  private val begun = ArrayList<Begun>()

  /** When the last sweep began. */
  @Volatile private var swept = -AFTER_SWEEP_MS
  @Volatile private var waiting: List<String> = emptyList()
  /** A room is being made this very moment: nothing else that is big should begin. */
  @Volatile var atWork = false
    private set

  /** The last room with a whole lap and what becomes of its floor, as long as the app runs. */
  val news: Map<String, String>? get() = synchronized(this) { said }?.let { mapOf("id" to it.id, "state" to it.floor, "inside" to it.inside) }

  /**
   * How much of the inside view of the room in [news] is made, 0 to 1: the finished steps, by the time they usually take. Null = it has not begun, or is over. Cheap.
   */
  val share: Double? get() = synchronized(this) { begun.firstOrNull { it.id == said?.id && it.made == null && said?.inside == COMING }?.steps?.far?.takeIf { it > 0 } }

  /** The rooms whose photos are kept and still wait to be put into the look from inside. Cheap. */
  val pending: List<String> get() = waiting

  /**
   * [lap] is asked on a thread of its own and may wait. It gives the pictures once; null = no whole lap. [level]: the photos of the turn, null =
   * there will be no disc. [marks]: the finds on the room's picture.
   */
  fun hold(ctx: Context, id: String, level: RoomPano.Level?, marks: List<SphereMark>, lap: () -> FloorViews?) {
    drop()
    val app = ctx.applicationContext
    val h = Held(app, id, level, marks, 0, lap)
    h.keeping = level != null && on(app) && sphere(app)
    synchronized(this) {
      held?.gone = true // the thread may have taken a kept room since the line above: that one can wait
      held = h
      tired.remove(id)
      start(app)
    }
  }

  /** The app has started or come to the front: on with the rooms that still wait. Any thread, returns at once. */
  fun wake(ctx: Context) = synchronized(this) {
    tired.clear()
    woken = true
    start(ctx.applicationContext)
  }

  private fun start(ctx: Context) { // guarded by this
    if (worker == null) worker = Thread({ all(ctx) }, "glint-ground").apply { start() }
  }

  /** The thread: one room after the other, until none is left or nobody looks. */
  private fun all(ctx: Context) {
    Process.setThreadPriority(PRIORITY)
    while (true) {
      val h = next(ctx)
      if (h != null && run(h)) continue
      synchronized(this) { if (held == null && !woken) { worker = null; return } }
    }
  }

  private fun next(ctx: Context): Held? {
    synchronized(this) { woken = false; held?.let { now = it; return it } }
    Thread.sleep(LOOK_MS) // the app may just be starting, and the vault has one thread for all
    val there = runCatching { LapKeep.list(ctx) }.onFailure { Log.w(TAG, "kept rooms: ${it.javaClass.simpleName}") }.getOrDefault(emptyList()) // also when it is switched off: old photos have to go
    val left = if (!on(ctx) || !sphere(ctx)) emptyList() else there
    synchronized(this) {
      waiting = left.filter { !it.shown }.map { it.id }
      held?.let { now = it; return it }
      val e = left.firstOrNull { it.id !in tired } ?: return null
      return Held(ctx, e.id, null, emptyList(), e.tries, null).also {
        if (e.shown) { it.stored = true; it.inside = true; it.told = "$READY $READY false" } // the look from inside is there: only the room from above is still to come
        held = it
        now = it
      }
    }
  }

  /** False = nobody looks at the app any more. */
  private fun run(h: Held): Boolean {
    tell(h)
    val here = try {
      work(h)
    } catch (e: Throwable) { // incl. OutOfMemoryError: the room stays as it is
      Log.w(TAG, "no floor: ${e.message?.take(60) ?: e.javaClass.simpleName}")
      synchronized(this) { tired.add(h.id) }
      true
    }
    h.keeping = false
    h.over = true
    synchronized(this) {
      if (held === h) held = null
      now = null
    }
    tell(h)
    return here
  }

  /** The phone is needed for something else, a new sweep. What is on the disk is made later; of the rest JS is told that nothing more comes. */
  fun drop() {
    swept = SystemClock.elapsedRealtime()
    val h = synchronized(this) { held?.also { it.gone = true; held = null } } ?: return
    if (h.told != null) tell(h)
  }

  /** The picture has been deleted (null = perhaps all of them): nobody has to be told. What is on the disk goes with it ([Vault.delete], [Vault.wipe]). */
  fun forget(id: String?) = synchronized(this) {
    for (h in listOfNotNull(held, now)) if (id == null || h.id == id) {
      h.deleted = true
      h.gone = true
      if (held === h) held = null
    }
    if (id == null || said?.id == id) said = null
    begun.filter { id == null || it.id == id }.forEach { letGo(it) }
    waiting = if (id == null) emptyList() else waiting - id
  }

  /** What is finished of this room, or nothing yet. Work on it begins. */
  private fun begin(id: String): Begun = synchronized(this) {
    val b = begun.firstOrNull { it.id == id } ?: Begun(id)
    begun.remove(b)
    begun.add(b)
    b.since = 0
    b
  }

  private fun letGo(b: Begun): Unit = synchronized(this) {
    b.steps.close()
    b.made = null
    begun.remove(b)
  }

  /** Memory is short. */
  private fun letGo() = synchronized(this) { begun.toList().forEach { letGo(it) } }

  /** Nobody works on it for now. Somebody has to look after it, also when the thread of the rooms has ended. */
  private fun rest(ctx: Context, b: Begun) {
    val from = SystemClock.elapsedRealtime()
    synchronized(this) {
      if (b !in begun) return
      b.since = from
      while (begun.size > 1 && begun.sumOf { it.bytes } > SphereRest.MOST) letGo(begun[0])
    }
    Thread({
      while (synchronized(this) { b in begun && b.since == from }) {
        Thread.sleep(BEGUN_LOOK_MS)
        synchronized(this) { if (b.since == from && (SystemClock.elapsedRealtime() - from > BEGUN_MS || short(ctx))) letGo(b) }
      }
    }, "glint-begun").apply { isDaemon = true; start() }
  }

  /** Stopped from outside: worth another try. [counts]: one of its tries. */
  private class Stopped(val counts: Boolean = true) : Exception("stopped")

  /** Writes the photos of a room that was just scanned to the disk: it needs them only until the disc is made, but that may be another day. */
  private fun keep(h: Held, lap: FloorViews, level: RoomPano.Level) {
    val shots = lap.parts.indices.map { k ->
      val rgb = lap.view(k)
      try {
        Imgproc.cvtColor(rgb, rgb, Imgproc.COLOR_RGB2BGR)
        LapShot(lap.parts[k], lap.told[k], lap.spin[k], encoded(".jpg", rgb, KEEP_QUALITY))
      } finally {
        rgb.release()
      }
    }
    if (LapKeep.put(h.ctx, h.id, LapPhotos(lap.w, lap.h, lap.focal, shots, level.sides, level.arm, h.marks)) { !h.deleted }) synchronized(this) {
      h.kept = true
      if (!h.deleted) waiting = listOf(h.id) + (waiting - h.id)
    }
  }

  /** The disc is made, or never will be. */
  private fun unkeep(h: Held) {
    if (!h.kept) return
    h.kept = false
    synchronized(this) {
      waiting = waiting - h.id
      tired.add(h.id) // if they can't be deleted just now, it must not begin again and again
    }
    LapKeep.remove(h.ctx, h.id)
  }

  /** False = nobody looks at the app any more. */
  private fun work(h: Held): Boolean {
    var level = h.level
    var marks = h.marks
    var lap: FloorViews? = null
    var came = 0L
    if (h.lap != null) {
      if (!OpenCVLoader.initLocal()) error("no OpenCV")
      lap = h.lap.invoke() ?: return true.also { Log.i(TAG, "no floor: the lap is not whole") }
      h.whole = true
      came = SystemClock.elapsedRealtime()
      tell(h)
      if (h.keeping && level != null) runCatching { keep(h, lap, level) }.onFailure { Log.w(TAG, "not kept: ${it.javaClass.simpleName}") }
      h.keeping = false
    }
    val power = h.ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
    val cameras = h.ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    val busy = ConcurrentHashMap.newKeySet<String>()
    val watch = object : CameraManager.AvailabilityCallback() { // says how things are when it is registered, then every change
      override fun onCameraAvailable(cameraId: String) { busy.remove(cameraId) }
      override fun onCameraUnavailable(cameraId: String) { busy.add(cameraId) }
    }
    fun calm() = inFront() && DeviceState.thermal(power) < FloorLap.TOO_HOT && LlmEngine.state !in AI_AT_WORK
    var looked = 0L // guarded by h
    val big = AtomicBoolean(false) // the inside view or the room from above is being made; asked from every thread
    val counting = AtomicBoolean(false) // the inside view: only its tries are written down
    /** From every thread of the join. A camera or short memory stops it; for the rest it waits a while right here. */
    fun check() {
      if (h.gone) throw Stopped(counts = false)
      val from = SystemClock.elapsedRealtime()
      if (!synchronized(h) { (from - looked > 250).also { if (it) looked = from } }) return
      var waits = false
      while (true) {
        if (h.gone || busy.isNotEmpty()) throw Stopped(counts = false)
        if (memory(h.ctx).lowMemory || heapLeft() < HEAP_LEFT) { letGo(); throw Stopped() }
        if (calm()) {
          if (waits && counting.get()) h.count(true)
          return
        }
        if (!waits && counting.get()) h.count(false) // if Android ends the app while nobody sees it, it wasn't this room's fault
        waits = true
        if (SystemClock.elapsedRealtime() - from > (if (big.get()) DISC_PAUSE_MS else PAUSE_MS)) throw Stopped(counts = false)
        Thread.sleep(250)
      }
    }
    cameras.registerAvailabilityCallback(watch, Handler(Looper.getMainLooper()))
    try {
      // how each of the three ended; null = still to do
      var disc: String? = if (h.lap == null || level != null && sphere(h.ctx)) null else FAILED
      var space: String? = if (disc == null) null else FAILED
      var floor: String? = null
      var from: Disc? = null // what the room from above is made of
      var tries = 0 // of the floor
      var stops = 0 // of the disc, then of the room from above
      var since = came // when it became quiet; 0 = it is not
      var used = 0L // when a camera was last seen in use
      var left = 0L // since when the app is out of sight; 0 = it is not
      while (!h.gone && (disc == null || space == null || floor == null)) {
        if (space != null && tries >= TRIES) { // it was stopped too often
          floor = FAILED
          continue
        }
        Thread.sleep(LOOK_MS)
        val now = SystemClock.elapsedRealtime()
        if (h.lap != null && now - h.born > KEEP_MS) break
        if (busy.isNotEmpty()) used = now
        if (h.lap == null) {
          if (!on(h.ctx) || !sphere(h.ctx)) return true // switched off just now
          if (inFront()) left = 0 else if (left == 0L) left = now else if (now - left > LEFT_MS) return false
        }
        val m = memory(h.ctx)
        val needs = m.threshold + if (disc == null) DISC_NEEDS_BYTES else if (space == null) SPACE_NEEDS_BYTES else NEEDS_BYTES
        val free = busy.isEmpty() && !m.lowMemory && m.availMem >= needs && calm()
        val others = others() || RoomLater.pictureId != null && now - h.born < DISTANCES_MS || h.lap == null && now - max(used, swept) < AFTER_SWEEP_MS
        if (!free || others) { since = 0; continue } // distances first
        if (since == 0L) since = now
        if (now - since < (if (h.lap != null) CALM_MS else CALM_LATER_MS)) continue
        atWork = true // from here on, for reading the photos takes seconds; then once more: one of the others may have begun in this very moment, and they look here too
        if (others()) { atWork = false; since = 0; continue }
        val hot = DeviceState.thermal(power) >= PowerManager.THERMAL_STATUS_SEVERE
        val name = if (disc == null) "disc" else if (space == null) "space" else "floor"
        val room = RoomFiles.stored(h.ctx, h.id).pano ?: run {
          unkeep(h) // nothing to put it into
          error("the room has no sharp picture")
        }
        if (h.lap == null && disc == null) {
          if (room.sphere?.low != null && room.sphere.space != null) { // made in the meantime ("Build again"), or the app ended before it was said
            h.stored = true
            h.inside = true
            unkeep(h)
            return true
          }
          if (room.floor != null) floor = READY
          val old = synchronized(this) { begun.firstOrNull { it.id == h.id } }
          val made = old?.made
          if (made != null && room.sphere != null && same(made.sphere, room.sphere)) { // a new sweep came between the two: only the room from above is still to do
            from = made
            disc = READY
            floor = READY
            h.stored = true
            h.inside = true
            tell(h)
            atWork = false
            continue
          }
          if (made != null) letGo(old) // it takes nothing in any more, and would never fit
        }
        if (lap == null) {
          val k = try {
            LapKeep.open(h.ctx, h.id)
          } catch (e: IllegalStateException) {
            unkeep(h) // damaged: it never will be better
            throw e
          } ?: error("the kept photos can't be read now")
          lap = FloorViews.kept(k)
          level = RoomPano.Level(k.sides).also { it.sized(DepthMath.Size(k.arm, null, "floor")) } // the arm as it was known then
          marks = k.marks
        }
        // Not written down: with the photos in memory it goes on, but a kept one that crashes could begin again for ever
        if (disc == null && !h.count(true) && h.lap == null) error("the try can't be counted")
        big.set(name != "floor")
        counting.set(disc == null)
        Log.i(TAG, "$name begins, ${if (h.lap == null) "kept, " else ""}try ${if (disc == null) h.tries else if (space == null) stops + 1 else tries + 1}, ${m.availMem / 1_000_000} MB free, ${heapLeft() / 1_000_000} of Java's")
        val b = begin(h.id)
        try {
          when (name) {
            "disc" -> {
              disc = part("disc") { below(h, lap!!, level!!, marks, room, b.steps, if (hot) 2 else DISC_THREADS, ::check) { from = it } }
              if (disc == READY) floor = READY // the old shape shows the same photos
              if (disc != READY || from?.solved == null) space = FAILED // without the lap there is nothing to make it of
              h.counted()
              stops = 0
              b.steps.close()
              b.made = from
            }
            "space" -> {
              space = part("space") { above(h, lap!!, level!!, marks, room, from!!, if (hot) 2 else DISC_THREADS, ::check) }
            }
            else -> {
              tries++
              floor = part("floor") { ground(h, lap!!, room, if (hot) 1 else THREADS, ::check) }
              if (floor == UNFIT) h.unfit = true
            }
          }
        } catch (e: Stopped) {
          Log.i(TAG, "$name stopped${if (e.counts) "" else ", not counted"}, kept ${b.steps.last}, ${b.steps.bytes / 1000} kB")
          since = 0
          if (disc == null) {
            if (e.counts) h.counted() else h.count(false)
            if (e.counts && ++stops >= (if (h.kept) AT_ONCE else TRIES)) { disc = FAILED; space = FAILED } // that often one after the other: for now
            if (h.lap == null) { lap = null; level = null } // read again when it is wanted again
          } else if (space == null) {
            if (e.counts && ++stops >= TRIES) space = FAILED // the old shape stays, with the real floor
          } else if (!e.counts) tries--
        } finally {
          atWork = false
          if (space == null && !h.deleted) rest(h.ctx, b) else letGo(b)
        }
        if (space != null) from = null
        if (h.tries >= LapKeep.TRIES && disc != null && disc != READY) unkeep(h)
        if (h.inside && space != null) unkeep(h) // nothing is made of them any more
      }
      Log.i(TAG, "lap over {\"disc\":\"$disc\",\"space\":\"$space\",\"floor\":\"$floor\",\"s\":${(SystemClock.elapsedRealtime() - h.born) / 1000},\"wanted\":${!h.gone},\"kept\":${h.kept}}")
      if (disc != null && h.kept && !h.gone) synchronized(this) { tired.add(h.id) } // stopped by a new sweep, it goes on after that
      return true
    } finally {
      atWork = false
      cameras.unregisterAvailabilityCallback(watch)
    }
  }

  /** Something else that is big is at work: a sweep whose picture is still joined, distances that come later, "Build again". */
  private fun others() = GlintCamera.finishing || RoomLater.atWork || RoomRebuild.atWork

  /** None of the three must cost the room another. */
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
    h.stored = true
    tell(h, true)
    return READY
  }

  /** The pictures for the look from inside. READY = with the photos of the floor. [made]: hears what was stored. */
  private fun below(
    h: Held, lap: FloorViews, level: RoomPano.Level, marks: List<SphereMark>, room: PanoSource, rest: SphereRest, threads: Int, check: () -> Unit, made: (Disc) -> Unit,
  ): String {
    val d = disc(h.ctx, h.id, views(lap, level, room, marks, rest), threads, null, { !h.deleted }, check) // once it is made it is stored, also when a new sweep begins
    if (!d.stored) return FAILED
    made(d)
    h.stored = true
    h.inside = d.alone == null
    // The turn alone is stored and shown too. The floor may still come, but not from photos that don't say where they belong
    if (d.alone in ALONE_FOR_GOOD) unkeep(h)
    // The photos stay for the room from above, but nobody has to be told that they wait
    if (h.inside && h.kept) {
      synchronized(this) { waiting = waiting - h.id }
      LapKeep.shown(h.ctx, h.id)
    }
    Log.i(TAG, "disc stored after ${(SystemClock.elapsedRealtime() - h.born) / 1000} s")
    tell(h, true)
    return if (h.inside) READY else FAILED
  }

  /** The room from above, out of what [from] stored. */
  private fun above(
    h: Held, lap: FloorViews, level: RoomPano.Level, marks: List<SphereMark>, room: PanoSource, from: Disc, threads: Int, check: () -> Unit,
  ): String {
    val d = space(h.ctx, h.id, from, SphereRun.photos(views(lap, level, room, marks).views), room, threads, null, { !h.deleted }, check)
    if (!d.stored) return FAILED
    Log.i(TAG, "space stored after ${(SystemClock.elapsedRealtime() - h.born) / 1000} s")
    tell(h, true)
    return READY
  }

  /** The same pictures? Else somebody made them again in the meantime. */
  private fun same(a: RoomSphere?, b: RoomSphere): Boolean =
    a != null && a.tiles.size == b.tiles.size && a.tiles.indices.all { a.tiles[it].contentEquals(b.tiles[it]) } && a.low != null && b.low != null &&
      a.low.tiles.size == b.low.tiles.size && a.low.tiles.indices.all { a.low.tiles[it].contentEquals(b.low.tiles[it]) }

  /** [SphereRun.Made.alone], when another try would end the same way. */
  private val ALONE_FOR_GOOD = setOf("no lap", "trust")

  /** Says what becomes of [h], if that is new or there is something new to see ([again]). What waits on the disk is still coming. */
  private fun tell(h: Held, again: Boolean = false) {
    val (floor, inside) = synchronized(this) {
      if (h.deleted || h.lap != null && !h.whole) return
      val ends = h.gone || h.over
      val more = !h.inside && (h.kept || h.keeping || !ends)
      // a room from before: nobody asks for its floor from above any more, and it may have one
      val floor = if (h.stored) READY else if (h.lap == null) null else if (more) COMING else if (h.unfit) UNFIT else FAILED
      val inside = if (h.inside) READY else if (more) COMING else FAILED
      val new = "$floor $inside ${ends && more}"
      if (!again && h.told == new) return
      h.told = new
      // Put off: from now on only [pending] speaks of it
      if (ends && more) { if (said?.id == h.id) said = null } else if (h.lap != null) said = News(h.id, floor!!, inside)
      floor to inside
    }
    tell(h.id, floor, inside)
  }

  /**
   * What becomes of the floor of this room: [floor] as FloorState, [inside] as FloorInside in Glint.types.ts, null = nothing to say about it. The finds keep their
   * places in the old band; the screen moves them with [RoomSphere.moved].
   */
  fun tell(id: String, floor: String?, inside: String? = null) {
    if (floor == READY) for (w in watchers) runCatching { w(id) }
    runCatching {
      listener?.invoke(mapOf("pictureId" to id, "layout" to null, "depthWhy" to null, "spots" to emptyList<Any>(),
        "coverage" to emptyList<Any>(), "startBearing" to 0.0, "epoch" to 0, "views" to 0) + (floor?.let { mapOf("floor" to it) } ?: emptyMap()) + (inside?.let { mapOf("inside" to it) } ?: emptyMap()))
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

  /** Everything the builder gets, from a scan as from a kept sweep. [rest]: see [SphereRoom.rest]. */
  fun views(lap: FloorViews, level: RoomPano.Level, s: PanoSource, marks: List<SphereMark>, rest: SphereRest? = null): SphereRoom {
    val order = lap.parts.indices.sortedBy { lap.parts[it] } // the lap may have gone to the left
    val views = SphereViews(
      lap.w, lap.h, lap.focal, order.map { SphereShot(lap.parts[it], lap.told[it], null, lap.spin[it]) }, { lap.view(order[it]) },
      level.sides.map { v -> SphereShot(v.view, v.rows, DoubleArray(3) { v.at[it] * level.arm }, 0.0) }, { SphereViews.read(level.sides[it].jpeg, Imgcodecs.IMREAD_REDUCED_GRAYSCALE_2) },
      StoredBand(s.width, s.height, s.topDeg.toDouble(), s.heightDeg.toDouble(), s.tiles, s.seen), marks,
    )
    return SphereRoom(views, { SphereViews.rgb(level.sides[it].jpeg) }, s.depth?.mm, s.depth?.w ?: 0, s.depth?.h ?: 0, rest)
  }

  /** [alone]: as [SphereRun.Made.alone]. [about]: numbers only. [sphere]: the last that was packed, stored or not, and [solved], what it was painted with: see [space]. */
  class Disc(val alone: String?, val stored: Boolean, val about: JSONObject, val sphere: RoomSphere?, val solved: SphereSolved?)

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
        about.put("after", r.rest?.after ?: JSONObject.NULL).put("alone", made.alone ?: JSONObject.NULL).put("again", made.again).put("steps", JSONObject(made.ms as Map<*, *>))
          .put("stepMb", JSONObject(made.steps.associate { it.name to it.most })).put("signs", numbers(made.signs))
          .put("marks", JSONArray().also { a -> made.painted.marks.forEach { m -> a.put(JSONArray(listOf(m.id, m.rel, m.elevation, m.sure))) } })
        var stored = false
        var last: RoomSphere? = null
        for (quality in DISC_QUALITY) {
          if (stored || !keep()) break
          val parts = SphereParts.of(made.painted, v.band, quality, check)
          about.put("kB", parts.bytes / 1000).put("quality", quality).put("look", about(parts.look))
          if (quality == DISC_QUALITY[0]) files?.let { write(it, parts) }
          val sphere = sphere(parts, v.marks)
          last = sphere
          if (id == null) break
          stored = RoomFiles.addSphere(ctx, id, sphere, keep)
        }
        about.put("stored", stored)
        return Disc(made.alone, stored, about, last, made.solved)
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

  /** [why]: null = it was made. Else as [SpaceRun.Made.why]: this room can't be shown so, and the view from above stays as it was. */
  class Space(val why: String?, val stored: Boolean, val about: JSONObject)

  /**
   * Builds the room from above out of the inside view [from] and stores it with the room [id] (null = nowhere), which must have that very view. [photo]: [SphereRun.photos]
   * of what [from] was made of; [frame]: the room, for the size of its band. [files]: dev, a folder for space.bin, solved.bin and what there is to say about it, in the
   * sphere.json that is there. Slow; throws what [check] throws.
   */
  fun space(ctx: Context, id: String?, from: Disc, photo: (Int) -> Mat, frame: PanoSource, threads: Int, files: File?, keep: () -> Boolean, check: () -> Unit): Space {
    if (!OpenCVLoader.initLocal()) error("no OpenCV")
    val since = SystemClock.elapsedRealtime()
    val log = Collections.synchronizedList(ArrayList<String>())
    val about = JSONObject().put("threads", threads)
    val most = Most()
    try {
      val s = from.sphere
      val low = s?.low
      val solved = from.solved
      if (s == null || low == null || solved == null) {
        about.put("why", "no lap").put("stored", false)
        return Space("no lap", false, about)
      }
      files?.let { f -> runCatching { SpaceRun.write(File(f, "solved.bin"), solved) } }
      val photos = SpacePhotos(StoredBand(frame.width, frame.height, s.topDeg.toDouble(), frame.heightDeg.toDouble(), s.tiles, s.seen), low.px, low.tiles, low.on)
      val made = most.use { crewed(threads) { crew -> SpaceRun.run(photos, solved, photo, crew, { log.add(it) }, check) } }
      about.put("why", made.why ?: JSONObject.NULL).put("steps", JSONObject(made.steps.associate { it.name to it.ms }))
        .put("stepMb", JSONObject(made.steps.associate { it.name to it.most })).put("signs", numbers(made.signs))
      var stored = false
      made.room?.let { room ->
        val packed = room.pack()
        about.put("kB", packed.size / 1000)
        files?.let { File(it, "space.bin").writeBytes(packed) }
        if (id != null && keep()) stored = RoomFiles.addSpace(ctx, id, packed, s, keep)
      }
      about.put("stored", stored)
      return Space(made.why, stored, about)
    } catch (e: Throwable) {
      about.put("why", "failed").put("error", e.message?.take(120) ?: e.javaClass.simpleName)
      throw e
    } finally {
      about.put("ms", SystemClock.elapsedRealtime() - since).put("memory", most.told())
      Log.i(TAG, "space $about")
      files?.let { f -> runCatching {
        val all = File(f, "sphere.json")
        val said = runCatching { JSONObject(all.readText()) }.getOrDefault(JSONObject())
        all.writeText(said.put("space", JSONObject(about.toString()).put("log", JSONArray(synchronized(log) { log.toList() }))).toString())
      } }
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
