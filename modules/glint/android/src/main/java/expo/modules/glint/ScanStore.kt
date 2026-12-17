package expo.modules.glint

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** One captured viewpoint: the best torch-on and torch-off frame taken from the same pose. */
class ViewPair(
  val index: Int,
  val width: Int,          // upright (portrait) size
  val height: Int,
  val lit: ByteArray,      // NV21, upright
  val unlit: ByteArray,    // NV21, upright
  val meta: JSONObject,
  val lit2: ByteArray? = null, // second torch-on frame (luma meaningful), upright; null on old scans
)

class Scan(
  val id: String,
  val startedAt: Long,
  val views: MutableList<ViewPair> = mutableListOf(),
  val info: JSONObject = JSONObject(),
)

/** Scans live in RAM only. Export to disk is an explicit debug/evidence action. */
object ScanStore {
  private const val MAX_SCANS = 2
  private val scans = ConcurrentHashMap<String, Scan>()

  /** Keeps at most MAX_SCANS scans (each view is ~3.7 MB of frames); oldest are evicted. */
  @Synchronized
  fun put(scan: Scan) {
    scans[scan.id] = scan
    while (scans.size > MAX_SCANS) {
      val oldest = scans.values.minByOrNull { it.startedAt } ?: break
      scans.remove(oldest.id)
    }
  }
  fun get(id: String): Scan? = scans[id]
  fun drop(id: String) { scans.remove(id) }
  fun dropAll() = scans.clear()

  /** Dev/parity: loads an exported scan folder (luma only; chroma set neutral) back into RAM. */
  fun load(dir: File): Scan {
    val meta = JSONObject(File(dir, "meta.json").readText())
    val w = meta.getInt("width"); val h = meta.getInt("height")
    val scan = Scan(meta.optString("id", dir.name), meta.optLong("startedAt", System.currentTimeMillis()))
    val views = meta.getJSONArray("views")
    for (i in 0 until views.length()) {
      val k = views.getJSONObject(i).getInt("index")
      fun nv(name: String): ByteArray {
        val y = File(dir, name).readBytes()
        val out = ByteArray(w * h * 3 / 2) { 128.toByte() }
        System.arraycopy(y, 0, out, 0, minOf(y.size, w * h))
        return out
      }
      val lit2 = if (File(dir, "v${k}_lit2.y").exists()) nv("v${k}_lit2.y") else null
      scan.views.add(ViewPair(k, w, h, nv("v${k}_lit.y"), nv("v${k}_unlit.y"), views.getJSONObject(i), lit2))
    }
    put(scan)
    return scan
  }

  /** Writes v<k>_{lit,unlit}.y (raw luma), .jpg and meta.json under files/scans/<id>/. */
  fun export(context: Context, scan: Scan): File {
    val root = File(context.getExternalFilesDir(null), "scans/${scan.id}")
    root.mkdirs()
    val views = JSONArray()
    var w = 0
    var h = 0
    for (v in scan.views) {
      w = v.width; h = v.height
      File(root, "v${v.index}_lit.y").writeBytes(v.lit.copyOfRange(0, w * h))
      v.lit2?.let { File(root, "v${v.index}_lit2.y").writeBytes(it.copyOfRange(0, w * h)) }
      File(root, "v${v.index}_unlit.y").writeBytes(v.unlit.copyOfRange(0, w * h))
      File(root, "v${v.index}_lit.jpg").writeBytes(YuvUtil.jpeg(v.lit, w, h))
      File(root, "v${v.index}_unlit.jpg").writeBytes(YuvUtil.jpeg(v.unlit, w, h))
      views.put(JSONObject(v.meta.toString()).put("index", v.index))
    }
    val meta = JSONObject(scan.info.toString())
      .put("id", scan.id)
      .put("startedAt", scan.startedAt)
      .put("width", w)
      .put("height", h)
      .put("views", views)
    File(root, "meta.json").writeText(meta.toString(2))
    return root
  }
}
