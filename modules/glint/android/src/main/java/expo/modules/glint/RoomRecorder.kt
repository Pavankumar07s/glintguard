package expo.modules.glint

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.max

/**
 * Dev: keeps the raw views of a room sweep, so that the room picture and the detector can be worked on with a real room.
 * Only with "Save scans on this phone" on. The files stay in the app's own folder on this phone; nothing is sent anywhere.
 *
 * roomraw/<id>/v<k>.nv21 = torch on, upright, with colour; v<k>_off.y = torch off, luma only; meta.json is written last, so a
 * folder without it is not complete. No encoding here: that would warm the phone and change what is being measured.
 */
internal class RoomRecorder private constructor(private val dir: File, private val head: JSONObject) {
  private val exec = Executors.newSingleThreadExecutor()
  private val views = JSONArray() // exec thread only
  private var lost = 0 // exec thread only

  /** Camera thread; returns at once. The frames are only read. */
  fun add(k: Int, w: Int, h: Int, lit: ByteArray, unlit: ByteArray, about: JSONObject) {
    runCatching {
      exec.execute {
        try {
          FileOutputStream(File(dir, "v$k.nv21")).use { it.write(lit, 0, w * h * 3 / 2) }
          FileOutputStream(File(dir, "v${k}_off.y")).use { it.write(unlit, 0, w * h) }
          views.put(about.put("k", k).put("w", w).put("h", h))
        } catch (e: Throwable) { // no space, for example: the scan itself goes on
          lost++
          Log.w(TAG, "view $k not kept: ${e.javaClass.simpleName}")
        }
      }
    }
  }

  /** Writes meta.json. [result] = what the scan found, without its photos. */
  fun finish(result: JSONObject) {
    runCatching {
      exec.execute {
        runCatching {
          File(dir, "meta.json").writeText(head.put("views", views).put("lost", lost).put("result", result).toString())
          Log.i(TAG, "kept ${dir.name} views=${views.length()} lost=$lost")
        }.onFailure { Log.w(TAG, "no meta: ${it.javaClass.simpleName}") }
        busy.remove(dir.name)
      }
    }
    exec.shutdown()
  }

  /** The folder of this sweep, for the floor lap: nobody deletes it before [release], also when meta.json is written. */
  fun hold(): File = dir.also { held.add(it.name) }

  fun cancel() {
    exec.shutdownNow()
    Thread({ // the camera thread must not wait for the disk
      runCatching { exec.awaitTermination(2, TimeUnit.SECONDS) }
      dir.deleteRecursively()
      busy.remove(dir.name)
    }, "glint-recorder-off").start()
  }

  companion object {
    private const val TAG = "GlintRecorder"
    private const val DIR = "roomraw"
    /** A sweep is about 220 MB. One scan can have a full turn and three more places. */
    private const val KEEP = 5
    /** A floor lap can't be made again, so this many whole ones stay besides (docs/ROOMVIEW.md 5.11). */
    private const val KEEP_LAPS = 5
    private const val NEEDS_BYTES = 900_000_000L

    /** Null when there is not enough space. */
    fun open(ctx: Context, id: String, head: JSONObject): RoomRecorder? = runCatching {
      val root = File(ctx.getExternalFilesDir(null) ?: return null, DIR)
      root.mkdirs()
      makeRoom(root)
      if (root.usableSpace < NEEDS_BYTES) {
        Log.w(TAG, "not enough space: ${root.usableSpace}")
        return null
      }
      val dir = File(root, id)
      dir.mkdirs()
      busy.add(id)
      RoomRecorder(dir, head)
    }.getOrNull()

    /** The sweeps being written now: never deleted from outside. */
    private val busy: MutableSet<String> = ConcurrentHashMap.newKeySet()
    /** The same, for a floor lap that still writes into one ([hold]). */
    private val held: MutableSet<String> = ConcurrentHashMap.newKeySet()

    fun release(name: String) { held.remove(name) }

    private fun kept(root: File) = (root.listFiles() ?: emptyArray()).filter { it.isDirectory && it.name !in busy && it.name !in held }

    /**
     * The oldest go first, but the newest full turn stays: only from that one can the room be made again. So do the newest turns
     * with a whole floor lap: the later places of a scan must not push them out before somebody has fetched them.
     */
    private fun makeRoom(root: File) {
      val all = kept(root).sortedBy { it.lastModified() }
      val stay = (all.filter(::wholeLap).takeLast(KEEP_LAPS) + listOfNotNull(all.lastOrNull(::fullTurn))).toSet()
      all.filter { it !in stay }.dropLast(max(0, KEEP - 1 - stay.size)).forEach { it.deleteRecursively() }
    }

    private fun wholeLap(dir: File): Boolean =
      File(dir, "floor.json").exists() && (0 until FloorTrack.PARTS).count { File(dir, "f$it.nv21").exists() } >= FloorTrack.LEAST_PARTS

    private fun fullTurn(dir: File): Boolean = runCatching {
      val c = JSONObject(File(dir, "meta.json").readText()).getJSONObject("result").getJSONObject("room").getJSONArray("coverage")
      c.length() > 0 && (0 until c.length()).count { c.optBoolean(it) } >= c.length() * 0.9
    }.getOrDefault(false)

    /** Deletes every kept sweep, except one that is being written now. How many went. */
    fun deleteAll(ctx: Context): Int {
      val root = File(ctx.getExternalFilesDir(null) ?: return 0, DIR)
      return kept(root).count { it.deleteRecursively() }
    }

    fun matrix(m: FloatArray?): Any = if (m == null) JSONObject.NULL else JSONArray().also { a -> m.forEach { a.put(it.toDouble()) } }

    /** A spot of the result as what [RoomPano.place] wants. Recordings from before 29 December have no "sights". */
    fun mark(m: Map<*, *>?): RoomPano.Mark? {
      fun number(k: String) = (m?.get(k) as? Number)?.toDouble()
      return RoomPano.Mark(
        number("id")?.toInt() ?: return null, number("view")?.toInt() ?: return null, number("px") ?: return null, number("py") ?: return null,
        (m?.get("sights") as? List<*>).orEmpty().mapNotNull { s ->
          val a = (s as? List<*>)?.map { (it as? Number)?.toDouble() }
          if (a == null || a.size != 3 || null in a) null else a[0]!!.toInt() to doubleArrayOf(a[1]!!, a[2]!!)
        }.toMap(),
      )
    }

    /** Everything the sweep says, without the photos. */
    fun plain(v: Any?): Any = when (v) {
      null -> JSONObject.NULL
      is Map<*, *> -> JSONObject().also { o ->
        v.forEach { (k, x) -> if (k != "cropLit" && k != "cropUnlit" && k != "thumb") o.put(k.toString(), plain(x)) }
      }
      is List<*> -> JSONArray().also { a -> v.forEach { a.put(plain(it)) } }
      is Double -> if (v.isNaN() || v.isInfinite()) JSONObject.NULL else v
      is Float -> if (v.isNaN() || v.isInfinite()) JSONObject.NULL else v.toDouble()
      is Number, is Boolean, is String -> v
      else -> v.toString()
    }
  }
}
