package expo.modules.glint

import android.app.ActivityManager
import android.content.Context
import android.hardware.camera2.CameraManager
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.ConcurrentHashMap

/**
 * Distances for a room whose sweep left the phone too hot to measure it (docs/ROOM3D.md). The room is stored without them; here what
 * the depth model needs waits in memory until the phone has cooled, and then the stored picture gets its map, once, while the app is
 * open and no camera runs. JS hears of it either way through [listener] (event onRoomShape).
 *
 * One room at a time. It is dropped when the next sweep starts, when the picture is deleted, and with the app. Never on the disk.
 */
internal object RoomLater {
  private const val TAG = "GlintDepth"
  private const val LOOK_MS = 2_000L
  /** The phone has to be cool and left alone for so long: people go from one screen to the next, and then the camera opens again. */
  private const val CALM_MS = 4_000L
  /** A phone that has not cooled by then won't, and these few MB are wanted elsewhere. */
  private const val KEEP_MS = 20 * 60_000L
  /** It is stopped when a camera opens or the app is left, and begins again. So often at most. */
  private const val TRIES = 3

  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null

  /** [about]: what the event says besides (the fields of RoomPlan). [spots]: of the result, as they came from the detector. */
  private class Held(
    val ctx: Context, val later: RoomPano.Later, val id: String, val about: Map<String, Any?>, val spots: List<Map<*, *>>,
  ) {
    val born = SystemClock.elapsedRealtime()
    @Volatile var gone = false
    @Volatile var job: DepthModel.Job? = null
  }

  private var held: Held? = null // guarded by this

  /** The room picture that still gets its distances. Null = none. */
  val pictureId: String? get() = synchronized(this) { held?.id }
  /** It is being measured this very moment. */
  val atWork: Boolean get() = synchronized(this) { held?.job != null }

  fun hold(ctx: Context, later: RoomPano.Later, id: String, about: Map<String, Any?>, spots: List<Map<*, *>>) {
    drop()
    val h = Held(ctx.applicationContext, later, id, about, spots)
    synchronized(this) { held = h }
    Thread({
      Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
      try {
        work(h)
      } catch (e: Throwable) { // incl. OutOfMemoryError: the room stays as it is
        Log.w(TAG, "later: ${e.javaClass.simpleName}")
        end(h, "failed")
      }
    }, "glint-later").start()
  }

  /** The phone is needed for something else. JS is told that this room stays without distances. */
  fun drop() { synchronized(this) { held }?.let { end(it, "hot") } }

  /** The picture has been deleted (null = perhaps all of them): nobody has to be told. */
  fun forget(id: String?) {
    synchronized(this) { held?.takeIf { id == null || it.id == id }?.also { held = null } }?.let { it.gone = true; it.job?.cancel() }
  }

  /** Only one of those who end it does so. */
  private fun take(h: Held): Boolean = synchronized(this) { (held === h).also { if (it) held = null } }

  private fun end(h: Held, why: String) {
    if (!take(h)) return
    h.gone = true
    h.job?.cancel()
    tell(h, mapOf("layout" to null, "depthWhy" to why, "spots" to emptyList<Any>()))
  }

  private fun tell(h: Held, what: Map<String, Any?>) {
    runCatching { listener?.invoke(h.about + mapOf("pictureId" to h.id) + what) }
  }

  private fun others() = RoomFloor.atWork || RoomRebuild.atWork

  private fun work(h: Held) {
    val cameras = h.ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    val busy = ConcurrentHashMap.newKeySet<String>()
    val watch = object : CameraManager.AvailabilityCallback() { // says how things are when it is registered, then every change
      override fun onCameraAvailable(cameraId: String) { busy.remove(cameraId) }
      override fun onCameraUnavailable(cameraId: String) { busy.add(cameraId) }
    }
    fun alone() = busy.isEmpty() && inFront()
    cameras.registerAvailabilityCallback(watch, Handler(Looper.getMainLooper()))
    try {
      var tries = 0
      var calm = 0L // since when; 0 = it is not
      while (!h.gone) {
        Thread.sleep(LOOK_MS)
        val now = SystemClock.elapsedRealtime()
        if (now - h.born > KEEP_MS) return end(h, "hot")
        val why = if (alone()) DepthModel.whyNot(h.ctx, cool = true) else "hot"
        if (why == "hot" || why == "memory" || others()) { calm = 0; continue } // not two big things at once
        if (why != null) return end(h, why)
        if (calm == 0L) calm = now
        if (now - calm < CALM_MS) continue
        calm = 0

        val job = DepthModel.Job(h.ctx)
        h.job = job
        if (h.gone) return
        if (others()) { h.job = null; continue } // it began in this very moment, and looks here too
        tries++
        val shape = h.later.measure(job) { if (!alone()) job.cancel() }
        h.job = null
        if (h.gone) return
        if (shape == null) {
          val failed = h.later.why
          if (failed in AGAIN && tries < TRIES) continue
          return end(h, if (failed in AGAIN) "hot" else if (failed == "slow") "slow" else "failed")
        }
        if (!RoomFiles.addDepth(h.ctx, h.id, shape.depth) { !h.gone }) return end(h, "failed")
        if (!take(h)) return // deleted, or the next sweep has begun: the picture has its map all the same
        Log.i(TAG, "later: done after ${(SystemClock.elapsedRealtime() - h.born) / 1000} s")
        tell(h, mapOf("layout" to shape.layout, "depthWhy" to null, "spots" to places(h, shape.depth)))
        return
      }
    } finally {
      cameras.unregisterAvailabilityCallback(watch)
    }
  }

  /** Not the room's fault and not the model's: worth another try. */
  private val AGAIN = setOf("cancelled", "hot", "memory", "time")

  /** Each spot that has a place on the picture, with how far away that is. Metres only when the size of the room is known. */
  private fun places(h: Held, d: RoomDepth): List<Map<String, Any?>> = h.spots.mapNotNull { m ->
    val rel = (m["picRel"] as? Number)?.toDouble() ?: return@mapNotNull null
    val up = (m["picElevation"] as? Number)?.toDouble() ?: return@mapNotNull null
    val metres = if (d.by == "floor") h.later.metres(d, rel, up) else null
    mapOf("id" to m["id"], "picRel" to rel, "picElevation" to up, "metres" to metres?.let { Math.round(it * 10) / 10.0 })
  }

  /** The app is the one on the screen. */
  private fun inFront(): Boolean {
    val me = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(me)
    return me.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}
