package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfInt
import org.opencv.core.Point
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import java.io.File
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** [views], and what the level turn is made again from. */
internal class SphereRoom(
  val views: SphereViews,
  /** the photos of [SphereViews.level], RGB, 8 bit, WHOLE size: as [SphereViews.floorView]. Null = only the small grey ones are left: the phone's own picture stays */
  val whole: ((Int) -> Mat)?,
  /** how far things are, as RoomDepth has it: millimetres in the frame of [SphereViews.band], 0 = not measured. Null = the phone has none */
  val mm: ShortArray?, val mmW: Int, val mmH: Int,
  /** what an earlier run has finished, and where this one leaves it when it is stopped. Null = nobody goes on with it */
  val rest: SphereRest? = null,
)

/**
 * The whole way of the view from inside (work/sphere/port/py2/ALGORITHM.md): level turn again, same spots, cameras, distances, alignment, light, cuts, painting.
 * No Android in here: a laptop can run it.
 *
 * What goes wrong with the floor lap costs only the floor lap: then it is the level turn alone, in the same colours. What goes wrong with the level turn costs only
 * its new picture: then the phone's own is painted. Only what [run]'s check throws goes through.
 */
internal object SphereRun {
  /** One step: how long it took, and MB: held by the whole program before it, at most during it (first at [at] ms), and after it. The most that Java held in [java]. */
  class Step(val name: String, val ms: Long, val before: Int, val most: Int, val after: Int, val java: Int, val at: Long)

  /** [close] lets go of the pictures. */
  class Made(
    val painted: SpherePainted,
    /** the level turn was made again; else the phone's own picture was painted */
    val again: Boolean,
    /** null = with the floor lap. Else why it is the level turn alone: "no lap", "trust" (too few photos whose place is sure), or what went wrong, and in which step */
    val alone: String?,
    val steps: List<Step>,
    /** numbers that say how well it went, for the log */
    val signs: Map<String, Double>,
    /** the cameras and points this was painted with, for the room from above ([SpaceRun]); null = without the floor lap. Small, and stays after [close] */
    val solved: SphereSolved?,
  ) : Closeable {
    val ms: Map<String, Long> get() = steps.associate { it.name to it.ms }
    override fun close() = painted.close()
  }

  /**
   * Slow, on the calling thread and those of [crew]. [log]: numbers only, from any thread. [check] is asked often, from any thread: what it throws goes through, with
   * every Mat let go. Throws too when not even the level turn can be painted: then the room stays as it is. After a stop the same [SphereRoom.rest] goes on after the last
   * finished step.
   */
  fun run(room: SphereRoom, crew: Crew, log: (String) -> Unit, check: () -> Unit): Made {
    val ask = Ask(check)
    val signs = LinkedHashMap<String, Double>()
    val rest = room.rest ?: SphereRest(false)
    rest.begin(room)
    rest.after?.let { log("goes on after $it, ${rest.bytes / 1000} kB kept") }
    Watch(log).use { w ->
      ask()
      val v = room.views
      val was = try { rest.level(crew) } catch (e: Throwable) { ask.passes(e); rest.clear(); null }
      val (level, again) = was ?: w.step("level") { level(room, crew, log, ask) }
      try {
        rest.on(again)
        rest.far(share("level"))
        signs["again"] = if (again) 1.0 else 0.0
        var alone: String? = null
        var painted: SpherePainted? = null
        var solved: SphereSolved? = null
        if (v.floor.isEmpty() || v.level.isEmpty()) alone = "no lap" else for (from in listOf(rest.last, null)) try {
          alone = null
          val floor = floor(v, level, crew, log, ask, w, signs, rest) { solved = it }
          if (floor == null) alone = "trust" else floor.use { painted = paint(v, level, again, it, crew, log, ask, w) }
          break
        } catch (e: Throwable) { // incl. OutOfMemoryError: the level turn alone needs far less
          ask.passes(e)
          alone = "${w.last}: ${e.message?.take(120) ?: e.javaClass.simpleName}"
          rest.clear()
          if (from == null || from == "level") break
          log("once more without what was kept, $alone") // it must not be the kept results that cost the room its floor
        }
        alone?.let { log("level turn alone, $it") }
        val all = painted ?: paint(v, level, again, null, crew, log, ask, w)
        signs.putAll(all.signs)
        rest.far(share("paint"))
        return Made(all, again, alone, w.steps.toList(), signs, solved.takeIf { alone == null })
      } catch (e: Throwable) {
        if (ask.stopped && rest.wanted) try {
          w.step("keep level") { rest.level(level, again, crew) }
        } catch (_: Throwable) { // incl. OutOfMemoryError: then it is made again
          rest.clear()
        }
        throw e
      } finally {
        level.close()
      }
    }
  }

  /** What each step takes on the A52s, ms (30 December, warm, three threads). Then the pictures are packed and stored. */
  private val TAKES = listOf("level" to 8900, "match" to 6800, "solve" to 800, "depth" to 17000, "align" to 12700, "light" to 600, "compose" to 8000, "shelf" to 1000, "paint" to 5900, "store" to 1200)

  /** How much of the work is done when this step is over, 0 to 1. */
  fun share(step: String): Double {
    val n = TAKES.indexOfFirst { it.first == step }
    return TAKES.take(n + 1).sumOf { it.second } / TAKES.sumOf { it.second }.toDouble()
  }

  /** The picture all else is built on, and whether it is a new one. */
  private fun level(room: SphereRoom, crew: Crew, log: (String) -> Unit, ask: Ask): Pair<SphereBand, Boolean> {
    val v = room.views
    val whole = room.whole ?: return SphereLevel.phone(v.band) to false
    val one = SphereLevel(SphereTurn(lens(v), turn(v), whole, v.band, room.mm, room.mmW, room.mmH, v.level.map { it.id }, v.marks), crew, log, ask)
    return try {
      one.run() to one.made
    } catch (e: Throwable) { // incl. OutOfMemoryError
      ask.passes(e)
      log("level: the phone's own picture stays, ${e.message?.take(120) ?: e.javaClass.simpleName}")
      SphereLevel.phone(v.band) to false
    }
  }

  private fun lens(v: SphereViews) = SphereLens(v.w, v.h, v.focal)
  private fun turn(v: SphereViews) = v.level.map { SphereCam("v${it.id}", it.rows, it.at ?: error("a photo of the turn without a place")) }

  /** As [SphereIn.view]: the level turn's photos, then those of the floor lap. */
  fun photos(v: SphereViews): (Int) -> Mat = { k -> if (k < v.level.size) v.levelView(k) else v.floorView(k - v.level.size) }

  /** Everything between the level turn's picture and the painter. Null = not enough photos whose place is sure. Each step's results go as soon as nobody needs them. */
  private fun floor(
    v: SphereViews, level: SphereBand, crew: Crew, log: (String) -> Unit, ask: Ask, w: Watch, signs: MutableMap<String, Double>, rest: SphereRest,
    keep: (SphereSolved) -> Unit,
  ): SpherePaint.Floor? {
    val nl = v.level.size
    val all = SphereIn(lens(v), turn(v) + v.floor.map { SphereCam.floor("f${it.id}", it.rows, it.spin) }, nl, photos(v))
    val solved = rest.solved ?: run {
      val spots = rest.spots?.let { SphereSpots(it.spots, it.same, crew) } ?: w.step("match") { SphereMatch(all, crew, log, ask).run() }.also { rest.match(it) }
      rest.far(share("match"))
      ask()
      w.step("solve") { SphereSolve(all, log, ask).run(spots) }.also { rest.solve(it) }
    }
    rest.far(share("solve"))
    keep(solved)
    signs["points"] = solved.points.size / 3.0
    signs["ground"] = solved.ground
    ask()
    val maps = ArrayList<SphereMap>()
    val shelf = SphereShelf(solved.floor)
    val light = SphereLight(solved, all.view, crew, ask)
    var tone: SphereTone? = null
    var cuts: SphereCuts? = null
    var done = false
    try {
      val lit = rest.tone
      val was = if (lit == null) null else rest.cuts(crew)
      if (was != null) {
        cuts = was.first
        maps.addAll(was.second)
        tone = lit
        for ((name, x) in lit!!.signs) signs["light.$name"] = x
      } else Bag().use { b ->
        val (band, seen) = SphereChart.band(level, SphereChart.N / 2).also { b.add(it.first); b.add(it.second) }
        val near = SphereDepth(solved, all.view, crew, ask)
        val fits: Array<SphereFit>
        try {
          val meshes = rest.depth ?: arrayOfNulls<FloatArray>(solved.floor).also { rest.depths(it) }
          val q = w.step("depth") { near.run(meshes) { rest.far(share("solve") + (share("depth") - share("solve")) * it / solved.floor) } }
          ask()
          fits = w.step("align") {
            val o = rest.fit ?: SphereAlign(solved, q, near::small, crew, log, ask).run(band, seen, rest.turns) {
              rest.aligned(it)
              rest.far(share("depth") + (share("align") - share("depth")) * it.done / SphereAlign.TURNS)
            }.also { rest.aligned(it) }
            near.close()
            val laid = arrayOfNulls<SphereMap>(solved.floor)
            try {
              crew.each(solved.floor) { k -> ask(); laid[k] = SphereAlign.coords(solved, k, q[k], o.warp[k]) }
            } finally {
              laid.forEach { m -> m?.let { maps.add(it) } }
            }
            o.fits
          }
        } finally {
          near.close()
        }
        rest.far(share("align"))
        ask()
        val even = rest.tone ?: w.step("light") { light.solve(maps, band, seen) }.also { rest.light(it) }
        tone = even
        rest.far(share("light"))
        for ((name, x) in even.signs) signs["light.$name"] = x
        ask()
        cuts = w.step("compose") {
          SphereCompose(solved, all.cams.subList(nl, all.cams.size), { k -> light.correct(k, even) }, crew, log, ask)
            .run(maps, fits, band, seen)
        }
      }
      val c = cuts ?: return null
      for ((name, x) in c.signs) signs["cuts.$name"] = x
      rest.far(share("compose"))
      if (was == null && rest.wanted) w.step("keep") { // the painter uses them up
        try {
          rest.cuts(c, maps, crew)
        } catch (e: Throwable) { // incl. OutOfMemoryError: it must not cost the room its floor
          ask.passes(e)
          rest.clear()
        }
      }
      ask()
      // Made a second time (a second of work) and not kept from the first: 7.7 MB each, just when the cuts need the most memory
      w.step("shelf") { crew.each(solved.floor) { k -> if (c.used[k]) { ask(); light.correct(k, tone!!).use { shelf.keep(k, it) } } } }
      rest.far(share("shelf"))
      done = true
      return SpherePaint.Floor(c, maps, shelf, DoubleArray(solved.floor) { solved.cams[nl + it].bear() })
    } finally {
      if (!done) {
        cuts?.close()
        for (m in maps) m.close()
        shelf.close()
      }
    }
  }

  private fun paint(
    v: SphereViews, level: SphereBand, again: Boolean, floor: SpherePaint.Floor?, crew: Crew, log: (String) -> Unit, ask: Ask, w: Watch,
  ): SpherePainted = w.step(if (floor == null) "paint alone" else "paint") {
    ask()
    // the finds are looked up in the picture they were found on
    val phone = if (again) SphereLevel.phone(v.band) else level
    try {
      SpherePaint(crew, log, ask).run(level, phone, floor, v.marks)
    } finally {
      if (again) phone.close()
    }
  }

  /** The caller's check, which remembers what it threw: that must not be taken for a step that went wrong. */
  class Ask(private val check: () -> Unit) : () -> Unit {
    @Volatile private var stop: Throwable? = null
    val stopped get() = stop != null
    override fun invoke() = try { check() } catch (e: Throwable) { stop = stop ?: e; throw e }
    /** Throws [e], or what the check threw, if it is not for us to go on. */
    fun passes(e: Throwable) {
      stop?.let { throw it }
      if (e is InterruptedException) throw e
    }
  }

  /** Time and memory of each step. The memory is that of the whole program as the system counts it, looked at ten times a second: OpenCV's pictures are not in Java's part. */
  class Watch(private val log: (String) -> Unit) : Closeable {
    val steps = ArrayList<Step>()
    /** the step that began last */
    @Volatile var last = "start"
    private val status = File("/proc/self/status")
    @Volatile private var most = 0
    @Volatile private var java = 0
    @Volatile private var peak = 0L
    @Volatile private var over = false
    private val look = Thread({
      while (!over) {
        now()
        try { Thread.sleep(100) } catch (_: InterruptedException) { }
      }
    }, "glint-sphere-mem").apply { isDaemon = true; start() }

    private fun now(): Int {
      val all = runCatching { status.useLines { l -> l.first { it.startsWith("VmRSS") }.filter { it.isDigit() }.toInt() / 1024 } }.getOrDefault(0)
      val own = Runtime.getRuntime().let { ((it.totalMemory() - it.freeMemory()) shr 20).toInt() }
      if (all > most) { most = all; peak = System.nanoTime() }
      if (own > java) java = own
      return all
    }

    fun <T> step(name: String, job: () -> T): T {
      last = name
      val from = System.nanoTime()
      val before = now()
      most = before
      peak = from
      java = 0
      var ok = false
      try {
        return job().also { ok = true }
      } finally {
        val after = now()
        val s = Step(name, (System.nanoTime() - from) / 1_000_000, before, most, after, java, (peak - from) / 1_000_000)
        steps.add(s)
        log("step $name${if (ok) "" else " stopped"}: ${s.ms} ms, MB before $before most ${s.most} at ${s.at} ms after $after, Java ${s.java}")
      }
    }

    override fun close() { over = true; look.interrupt() }
  }
}

/**
 * What [SphereRun] made, packed as the app keeps it: the level turn's new picture in the frame of the phone's own ([StoredBand]: as wide, as high, and [top] within half a
 * row of its top, so the map of distances and the shape made of it fit both), and the round picture of what lies below. All in the final colours: no lift on top.
 */
internal class SphereParts private constructor(
  val w: Int, val h: Int, val top: Double, val high: Double,
  /** JPEG, 2048 wide; PNG, 8 bit grey, 512 x 96, 0 = no photo there; JPEG, from left to right, each 1024 wide */
  val preview: ByteArray, val seen: ByteArray, val tiles: List<ByteArray>,
  /** null = no floor lap: the level turn alone */
  val low: Low?,
  val look: SphereLook, val marks: List<SphereMoved>, val table: List<FloatArray>,
) {
  /** As [RoomLow]: JPEG 512 wide; PNG 256 wide, how much of it covers the band; JPEG, 1024 wide each, by rows. [px], [edge]: of all of it, px and degrees. */
  class Low(val px: Int, val edge: Double, val small: ByteArray, val on: ByteArray, val tiles: List<ByteArray>)

  val bytes get() = preview.size + seen.size + tiles.sumOf { it.size } + (low?.let { l -> l.small.size + l.on.size + l.tiles.sumOf { it.size } } ?: 0)

  companion object {
    const val TILE = 1024
    private const val PREVIEW_W = 2048
    private const val PREVIEW_QUALITY = 80
    private const val SEEN_W = 512
    private const val SEEN_H = 96
    private const val SMALL = 512
    /** Degrees above the lower end of the band's frame: the round picture covers everything up to here, and nothing for its own sake from there on. Both show the same. */
    private const val ENDS = 1.0
    private const val ENDS_SOFT = 1.5

    /** [quality]: of the large JPEGs. The Mats of [p] stay as they are. */
    fun of(p: SpherePainted, band: StoredBand, quality: Int, check: () -> Unit): SphereParts = Bag().use { b ->
      if (p.band.cols() != band.w || band.w % TILE != 0) error("sizes")
      // whole rows only: moving it by a part of one would make it softer
      val from = ((p.top - band.top) * band.w / 360).roundToInt()
      val top = p.top - from * 360.0 / band.w
      val rgb = b.add(rows(p.band, from, band.h))
      val bgr = b.mat()
      val tiles = List(band.w / TILE) { k ->
        check()
        val t = rgb.colRange(k * TILE, (k + 1) * TILE)
        try { Imgproc.cvtColor(t, bgr, Imgproc.COLOR_RGB2BGR) } finally { t.release() }
        packed(".jpg", bgr, quality)
      }
      val small = b.mat()
      Imgproc.resize(rgb, small, Size(PREVIEW_W.toDouble(), max(1, (band.h.toDouble() * PREVIEW_W / band.w).roundToInt()).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
      Imgproc.cvtColor(small, small, Imgproc.COLOR_RGB2BGR)
      val preview = packed(".jpg", small, PREVIEW_QUALITY)
      b.drop(rgb)
      check()
      SphereParts(band.w, band.h, top, band.h * 360.0 / band.w, preview, packed(".png", b.add(seen(p, top, band.h * 360.0 / band.w))), tiles, low(p, top - band.h * 360.0 / band.w, quality, check), p.look, p.marks, p.table)
    }

    /** [many] rows from [from] on; where there are none, the nearest goes on. */
    private fun rows(m: Mat, from: Int, many: Int): Mat {
      val a = from.coerceIn(0, m.rows() - 1)
      val e = (from + many).coerceIn(a + 1, m.rows())
      val some = m.rowRange(a, e)
      try {
        val up = min(max(0, a - from), many - (e - a))
        return Mat().also { Core.copyMakeBorder(some, it, up, many - (e - a) - up, 0, 0, Core.BORDER_REPLICATE) }
      } finally {
        some.release()
      }
    }

    /** 255 where most of a cell is a real photo, else 0. */
    private fun seen(p: SpherePainted, top: Double, high: Double): Mat = Bag().use { b ->
      val real = p.real
      // the cells' middles, and what lies round them: made as wide as a cell first
      val cell = b.mat()
      val s = real.cols() / 360.0
      val wide = 360.0 / SEEN_W * s
      val tall = high / SEEN_H * s
      Imgproc.blur(real, cell, Size(max(1, wide.roundToInt()).toDouble(), max(1, tall.roundToInt()).toDouble()), Point(-1.0, -1.0), Core.BORDER_REPLICATE)
      val row = ByteArray(real.cols())
      val out = ByteArray(SEEN_W * SEEN_H)
      for (y in 0 until SEEN_H) {
        val at = ((p.top - (top - (y + 0.5) * high / SEEN_H)) * s).toInt()
        if (at !in 0 until real.rows()) continue
        cell.get(at, 0, row)
        for (x in 0 until SEEN_W) if (row[((x + 0.5) * wide).toInt().coerceAtMost(row.size - 1)].toInt() and 255 >= 128) out[y * SEEN_W + x] = -1
      }
      Mat(SEEN_H, SEEN_W, CvType.CV_8UC1).also { it.put(0, 0, out) }
    }

    /** [bottom]: elevation where the band's frame ends. */
    private fun low(p: SpherePainted, bottom: Double, quality: Int, check: () -> Unit): Low? = Bag().use { b ->
      val disc = p.disc ?: return null
      val on = p.discOn ?: return null
      val px = disc.cols()
      if (disc.rows() != px || px % TILE != 0 || on.rows() != on.cols()) error("sizes")
      val bgr = b.mat()
      Imgproc.cvtColor(disc, bgr, Imgproc.COLOR_RGB2BGR)
      val tiles = List((px / TILE) * (px / TILE)) { k ->
        check()
        val y = k / (px / TILE) * TILE
        val x = k % (px / TILE) * TILE
        val t = bgr.submat(y, y + TILE, x, x + TILE)
        try { packed(".jpg", t, quality) } finally { t.release() }
      }
      val small = b.mat()
      Imgproc.resize(bgr, small, Size(SMALL.toDouble(), SMALL.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
      // the level turn may be shown further down than the band's frame reaches: there the round picture shows it
      val n = on.cols()
      val a = ByteArray(n * n).also { on.get(0, 0, it) }
      for (y in 0 until n) for (x in 0 until n) {
        val out = hypot(x + 0.5 - n / 2.0, y + 0.5 - n / 2.0) * 2 * SpherePaint.EDGE / n
        val t = ((bottom + ENDS + ENDS_SOFT - (out - 90)) / ENDS_SOFT).coerceIn(0.0, 1.0)
        if (out <= SpherePaint.EDGE) a[y * n + x] = max(a[y * n + x].toInt() and 255, (t * t * (3 - 2 * t) * 255).roundToInt()).toByte()
      }
      val whole = b.add(Mat(n, n, CvType.CV_8UC1))
      whole.put(0, 0, a)
      Low(px, SpherePaint.EDGE, packed(".jpg", small, quality), packed(".png", whole), tiles)
    }

    private fun packed(kind: String, m: Mat, quality: Int? = null): ByteArray = Bag().use { b ->
      val out = b.add(MatOfByte())
      val how = b.add(if (quality == null) MatOfInt() else MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, quality))
      if (!Imgcodecs.imencode(kind, m, out, how)) error("not packed")
      out.toArray()
    }
  }
}
