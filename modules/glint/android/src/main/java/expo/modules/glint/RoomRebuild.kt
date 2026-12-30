package expo.modules.glint

import android.content.Context
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.imgcodecs.Imgcodecs
import java.io.File
import java.util.concurrent.ConcurrentHashMap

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

  /** One is being made: nothing else that is big should begin ([RoomFloor], [RoomLater]). */
  @Volatile var atWork = false
    private set

  /** One at a time: on 30 December two ran side by side, took twice as long, and the second found the depth model taken. The same goes for a room that is made after a scan. */
  fun run(ctx: Context, id: String, o: Options): String {
    synchronized(this) {
      if (atWork) error("Another sweep is being built")
      if (RoomFloor.atWork || RoomLater.atWork || GlintCamera.finishing) error("A room is still being made")
      atWork = true
    }
    return try { build(ctx, id, o) } finally { atWork = false }
  }

  private fun build(ctx: Context, id: String, o: Options): String {
    require(id in list(ctx)) { "No such sweep" }
    val dir = File(root(ctx), id)
    val meta = JSONObject(File(dir, "meta.json").readText())
    val focal = meta.getDouble("focalPx")
    val pano = RoomPano(false)
    val lapped = File(dir, "floor.json").exists()
    pano.keepLevel = lapped && RoomFloor.sphere(ctx)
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
        p?.id?.let { made.add(it) }
        out.put("pictureId", p?.id ?: JSONObject.NULL).put("sharp", p?.sharp == true)
        lap("store")
      }
      band?.source?.takeIf { lapped }?.let { s ->
        val twin by lazy { RoomFloor.twin(ctx, s, RoomFiles.ids(ctx).filter { it !in made }) }
        val at = marks.mapNotNull { m -> pano.place(m)?.let { SphereMark(m.id, it[0], it[1], m.sights) } }
        // in the order of a scan (RoomFloor.work): from inside, from above, and only without the latter the floor for the old shape
        val above = sphere(ctx, dir, meta, s, pano.level, at, out.opt("pictureId") as? String, if (o.debug) files else null, out, ::lap) { twin }
        if (!above) {
          out.put("floor", floor(ctx, dir, meta, s, out.opt("pictureId") as? String, if (o.debug) files else null) { twin })
          lap("floor")
        }
      }
      if (o.debug) File(files, "rebuild.json").writeText(out.put("ms", ms).toString())
      return out.put("ms", ms).toString()
    } finally {
      pano.cancel()
      pic?.cancel() // one that is stored stays
    }
  }

  /**
   * The lap of this sweep joined to the room that was just made ([id]: where that is stored), and to the room of the app from the same turn, if
   * that is clear. What it finds, for the screen; a floor that must not be shown is only written to [files]. Never stops the rebuild.
   */
  private fun floor(ctx: Context, dir: File, meta: JSONObject, s: PanoSource, id: String?, files: File?, twin: () -> String?): JSONObject {
    if (!RoomFloor.on(ctx)) return JSONObject().put("why", "off")
    return try {
      if (s.depth == null) return JSONObject().put("why", "depth")
      val views = FloorViews.kept(dir, meta)
      val stop = { if (GlintCamera.inUse != null) error("camera") } // a new scan needs the phone
      val first = RoomFloor.join(views, s, check = stop)
      files?.let { RoomFloor.write(it, first) }
      val out = RoomFloor.about(first).put("views", views.told.size)
      if (first.ground != null && id != null) out.put("stored", RoomFiles.addFloor(ctx, id, first.ground) { true })
      try { // what goes wrong here is not the fault of the first one, which is stored
        val own = twin() ?: return out.put("room", "none")
        val there = RoomFiles.stored(ctx, own).pano ?: return out.put("room", "none")
        files?.let { write(File(it, "room").apply { mkdirs() }, there) } // its picture is not quite the one that was just made: to look into on the laptop
        out.put("roomBand", JSONObject().put("top", there.topDeg.toDouble()).put("height", there.heightDeg.toDouble())
          .put("floor", there.depth?.floor?.toDouble() ?: JSONObject.NULL).put("ceil", there.depth?.ceil?.toDouble() ?: JSONObject.NULL))
        val again = RoomFloor.join(views, there, check = stop)
        val done = again.ground != null && RoomFiles.addFloor(ctx, own, again.ground) { true }
        if (done) RoomFloor.tell(own, RoomFloor.READY)
        out.put("room", if (done) "stored" else again.out.why ?: "failed").put("roomSigns", RoomFloor.numbers(again.out.signs))
      } catch (e: Throwable) { // incl. OutOfMemoryError
        Log.w(FloorLap.TAG, "no floor for the room of the app: ${e.message?.take(60) ?: e.javaClass.simpleName}")
        out.put("room", "failed").put("roomError", e.message?.take(60) ?: e.javaClass.simpleName)
      }
    } catch (e: Throwable) { // incl. OutOfMemoryError
      Log.w(FloorLap.TAG, "rebuild without floor: ${e.message?.take(60) ?: e.javaClass.simpleName}")
      JSONObject().put("why", "failed").put("error", e.message?.take(60) ?: e.javaClass.simpleName)
    }
  }

  /**
   * The inside view ([SphereRun]) and the room from above made of it ([SpaceRun]), once: for the room of the app from the same turn, if that is clear, else for the one
   * that was just made ([id]). Writes inner_0..7.jpg, disc_0..3.jpg, space.bin, solved.bin and sphere.json to [files], and "sphere" and "space" to [out].
   * True = there is a room from above. Never stops the rebuild.
   */
  private fun sphere(
    ctx: Context, dir: File, meta: JSONObject, s: PanoSource, level: RoomPano.Level?, marks: List<SphereMark>, id: String?, files: File?, out: JSONObject, lap: (String) -> Unit,
    twin: () -> String?,
  ): Boolean {
    if (!RoomFloor.sphere(ctx)) { out.put("sphere", JSONObject().put("why", "off")); return false }
    var step = "sphere"
    return try {
      if (level == null) { out.put(step, JSONObject().put("why", "level")); return false }
      val photos = FloorViews.kept(dir, meta)
      val own = runCatching { twin() }.getOrNull()
      val there = own?.let { runCatching { RoomFiles.stored(ctx, it).pano }.getOrNull() }
      val to = if (there != null) own else id
      val room = if (there != null) "app" else if (id != null) "new" else "none"
      val check = {
        if (GlintCamera.inUse != null) error("camera") // a new scan needs the phone
        if (RoomFloor.short(ctx)) error("memory")
      }
      val views = RoomFloor.views(photos, level, there ?: s, marks)
      val made = RoomFloor.disc(ctx, to, views, THREADS, files, { true }, check)
      if (made.stored && to != null) RoomFloor.tell(to, RoomFloor.READY, if (made.alone == null) RoomFloor.READY else RoomFloor.FAILED)
      out.put(step, made.about.put("room", room))
      lap(step)
      step = "space"
      val above = RoomFloor.space(ctx, to.takeIf { made.stored }, made, SphereRun.photos(views.views), there ?: s, THREADS, files, { true }, check)
      if (above.stored && to != null) RoomFloor.tell(to, RoomFloor.READY, RoomFloor.READY)
      out.put(step, above.about.put("room", room))
      lap(step)
      above.why == null && (above.stored || to == null)
    } catch (e: Throwable) { // incl. OutOfMemoryError
      Log.w(FloorLap.TAG, "rebuild without $step: ${e.message?.take(60) ?: e.javaClass.simpleName}")
      out.put(step, JSONObject().put("why", "failed").put("error", e.message?.take(120) ?: e.javaClass.simpleName))
      lap(step)
      false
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

  /** Pictures made here: no room has them. */
  private val made = ConcurrentHashMap.newKeySet<String>()
  private const val BAND_MS = 60_000L
  /** For the disc, as after a scan on a phone that is not hot. */
  private const val THREADS = 3
}
