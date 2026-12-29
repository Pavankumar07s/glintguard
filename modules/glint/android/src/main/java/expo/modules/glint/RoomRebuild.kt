package expo.modules.glint

import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.imgcodecs.Imgcodecs
import java.io.File

/**
 * Dev: the room picture, its distances and the layout made again from the raw views of a sweep ([RoomRecorder]), as after a scan.
 * This is how they are tuned on a real phone without turning in the room each time. Slow: never on the main thread.
 */
internal object RoomRebuild {
  class Options(
    val depth: Boolean, val store: Boolean, val debug: Boolean, val ignoreHeat: Boolean, val limitMs: Long, val views: Int, val cpu: Boolean,
    val fp32: Boolean, val eye: Double,
  )

  private fun root(ctx: Context) = File(ctx.getExternalFilesDir(null), "roomraw")

  /** Complete sweeps, the newest first. */
  fun list(ctx: Context): List<String> =
    (root(ctx).listFiles() ?: emptyArray()).filter { File(it, "meta.json").exists() }.map { it.name }.sortedDescending()

  fun run(ctx: Context, id: String, o: Options): String {
    require(id in list(ctx)) { "No such sweep" }
    val dir = File(root(ctx), id)
    val meta = JSONObject(File(dir, "meta.json").readText())
    val focal = meta.getDouble("focalPx")
    val pano = RoomPano(false)
    val pic = if (o.store) RoomPicture(focal) else null
    val out = JSONObject().put("id", id)
    val ms = JSONObject()
    var clock = SystemClock.elapsedRealtime()
    fun lap(name: String) {
      val now = SystemClock.elapsedRealtime()
      ms.put(name, now - clock)
      clock = now
    }
    try {
      pano.eye = o.eye
      val files = File(dir, "out")
      if (o.debug) {
        files.listFiles()?.forEach { it.delete() } // only what belongs to this run
        files.mkdirs()
        pano.debug = files
      }
      val views = meta.getJSONArray("views")
      for (k in 0 until views.length()) {
        val v = views.getJSONObject(k)
        // the pose at the middle of the exposure where it is known, else the one the detector used
        val matrix = (v.optJSONArray("matrix") ?: v.optJSONArray("late"))?.let { a -> FloatArray(9) { a.getDouble(it).toFloat() } } ?: continue
        if (v.isNull("startBearing")) continue
        val start = v.getDouble("startBearing")
        val w = v.getInt("w")
        val h = v.getInt("h")
        val nv21 = File(dir, "v${v.getInt("k")}.nv21").readBytes()
        if (nv21.size < w * h * 3 / 2) continue
        val lit = v.getJSONObject("about").getJSONObject("lit")
        while (pano.waiting > 0 || (pic?.waiting ?: 0) > 0) Thread.sleep(5) // nothing may be left out here
        pic?.offer(nv21, w, h, matrix, start)
        pano.offer(RoomPano.Shot(
          v.getInt("k"), nv21, w, h, focal, null, meta.optLong("exposureNs"), lit.optDouble("gyroSpeed", 0.0), lit.optDouble("sharpness", 0.0), matrix,
        ), start)
      }
      while (pano.waiting > 0 || (pic?.waiting ?: 0) > 0) Thread.sleep(5)
      lap("views")

      val whyNot = if (!o.depth) "off" else DepthModel.whyNot(ctx, o.ignoreHeat)
      if (whyNot == null) pano.startDepth(DepthModel.Job(ctx, DepthModel.Options(o.ignoreHeat, o.limitMs, o.views, o.cpu, o.fp32)))
      out.put("depth", whyNot ?: "used")
      var layout: Map<String, Any?>? = null
      var planMs = -1L
      val from = SystemClock.elapsedRealtime()
      val found = meta.optJSONObject("result")?.optJSONObject("room")?.optJSONArray("spots") ?: JSONArray()
      val marks = (0 until found.length()).mapNotNull { k ->
        val f = found.getJSONObject(k)
        val sights = f.optJSONArray("sights")?.let { a -> List(a.length()) { i -> a.getJSONArray(i).let { s -> List(s.length()) { s.get(it) } } } }
        RoomRecorder.mark(mapOf("id" to f.opt("id"), "view" to f.opt("view"), "px" to f.opt("px"), "py" to f.opt("py"), "sights" to sights))
      }
      pano.marks = marks
      val band = pano.finish({ BAND_MS }, {}, { layout = it; planMs = SystemClock.elapsedRealtime() - from })
      lap("band")
      out.put("depthWhy", whyNot ?: pano.depthWhy ?: JSONObject.NULL)
      out.put("planMs", planMs) // what a person would wait for, from the end of the turn
      out.put("layout", RoomRecorder.plain(layout))
      if (band == null) out.put("error", "no band; the reason is in the log under GlintPano") else {
        val s = band.source
        out.put("band", band.log)
        s.depth?.let { d -> out.put("size", JSONObject().put("floor", d.floor.toDouble()).put("ceil", d.ceil?.toDouble() ?: JSONObject.NULL).put("by", d.by)) }
        val spots = JSONArray()
        for (mark in marks) {
          val at = pano.place(mark)
          val metres = if (at == null) null else s.depth?.metres(at[0], at[1], s.topDeg.toDouble(), s.heightDeg.toDouble())
          spots.put(JSONObject().put("id", mark.id).put("rel", at?.get(0) ?: JSONObject.NULL).put("elevation", at?.get(1) ?: JSONObject.NULL)
            .put("metres", metres ?: JSONObject.NULL))
        }
        out.put("spots", spots)
        if (o.debug) write(files, s)
        lap("files")
      }
      if (pic != null) {
        val p = pic.finish(ctx, band, SystemClock.elapsedRealtime() + BAND_MS) {}
        out.put("pictureId", p?.id ?: JSONObject.NULL).put("sharp", p?.sharp == true)
        lap("store")
      }
      if (o.debug) File(files, "rebuild.json").writeText(out.put("ms", ms).toString())
      return out.put("ms", ms).toString()
    } finally {
      pano.cancel()
      pic?.cancel() // one that is stored stays
    }
  }

  /** The band whole (band.jpg, 2048 wide) and in its tiles, and the distances as a 16 bit PNG in millimetres. */
  private fun write(to: File, s: PanoSource) {
    File(to, "band.jpg").writeBytes(s.preview)
    s.tiles.forEachIndexed { k, t -> File(to, "band_$k.jpg").writeBytes(t) }
    val d = s.depth ?: return
    val m = Mat(d.h, d.w, CvType.CV_16UC1)
    try {
      m.put(0, 0, d.mm)
      Imgcodecs.imwrite(File(to, "distance_mm.png").path, m)
    } finally {
      m.release()
    }
  }

  private const val BAND_MS = 60_000L
}
