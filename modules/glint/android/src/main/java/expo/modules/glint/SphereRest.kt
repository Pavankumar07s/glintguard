package expo.modules.glint

import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfInt
import org.opencv.imgcodecs.Imgcodecs
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32
import java.util.zip.Deflater
import java.util.zip.Inflater
import kotlin.math.min

/**
 * What [SphereRun] has finished of one room, for the case that it is stopped (a camera, a new sweep, heat, out of sight): the next run goes on after the last finished
 * step, and the result is the same, bit for bit. Only in memory. Nothing in here is a Mat; the large pictures are packed without loss, the first ones only when a run
 * is stopped ([level]). Never more than [MOST] bytes: what would be too much is not kept, and is made again.
 *
 * [begin] looks whether it belongs to the same photos and distances. If not, all of it goes. No Android in here.
 */
internal class SphereRest(/** false = nobody will go on with it: nothing is packed */ val wanted: Boolean = true) {
  /** How much is done, 0 to 1: the finished steps by the time they take on the A52s. After a stop it goes on from where it was. Any thread. */
  @Volatile var far = 0.0
    private set

  /** The step after which this run went on, for the log. Null = it began from nothing. */
  @Volatile var after: String? = null
    private set

  private var of: Long? = null // guarded by this, as all below
  private var over = false
  private var level: Triple<SpherePacked, SpherePacked, Double>? = null
  private var again = false
  private var finds: Map<Int, DoubleArray> = emptyMap()
  /** which picture of the turn all below was made on: true = the new one, false = the phone's own. Null = none yet */
  private var base: Boolean? = null
  private var cuts: Cuts? = null

  /** Whoever writes one of these goes through [put]: after [close] nothing is taken any more. */
  @Volatile var spots: SphereSpots? = null
    private set
  @Volatile var solved: SphereSolved? = null
    private set
  /** one mesh for each photo of the lap, null = not yet */
  @Volatile var depth: Array<FloatArray?>? = null
    private set
  /** some rounds of the alignment; [fit]: all of it */
  @Volatile var turns: SphereAlign.Turns? = null
    private set
  @Volatile var fit: SphereAligned? = null
    private set
  @Volatile var tone: SphereTone? = null
    private set

  /** [SphereCuts] and the maps that belong to it. */
  private class Cuts(val c: SphereCuts, val low: List<SpherePacked>, val at: List<SpherePacked>, val on: List<SpherePacked>) {
    val bytes get() = c.who.size + c.under.size + 4L * (c.rim.size + c.soft.size) + (low + at + on).sumOf { it.bytes }
  }

  /** The last finished step, for the log. Null = nothing is there. */
  val last: String? get() = synchronized(this) {
    if (cuts != null) "compose" else if (tone != null) "light" else if (fit != null) "align" else if (turns != null) "align ${turns!!.done}" else if (depth != null) "depth ${depth!!.count { it != null }}"
    else if (solved != null) "solve" else if (spots != null) "match" else if (level != null) "level" else null
  }

  val bytes: Long get() = synchronized(this) {
    (level?.let { it.first.bytes + it.second.bytes } ?: 0L) + (cuts?.bytes ?: 0L) +
      (spots?.let { s -> s.spots.sumOf { 8L * it.size } + s.same.sumOf { 8L * it.a.size } } ?: 0L) +
      (solved?.let { 8L * (it.points.size + it.place.size + it.miss.size + it.apart.size) + 4L * (it.point.size + it.cam.size) } ?: 0L) +
      (depth?.sumOf { 4L * (it?.size ?: 0) } ?: 0L) + (turns?.warp?.sumOf { 4L * it.size } ?: 0L) + (fit?.warp?.sumOf { 4L * it.size } ?: 0L)
  }

  /** A run for [room] begins. */
  fun begin(room: SphereRoom) {
    val now = mark(room)
    synchronized(this) {
      if (of != now) clear()
      of = now
      after = last
    }
  }

  /** Everything goes, and a run begins from nothing. */
  fun clear() = synchronized(this) {
    level = null; again = false; base = null; cuts = null; spots = null; solved = null; depth = null; turns = null; fit = null; tone = null; far = 0.0
  }

  /** The room is made, has gone, or the memory is needed. A run that is still at work goes on without this. */
  fun close() = synchronized(this) { over = true; clear() }

  private inline fun put(job: () -> Unit) = synchronized(this) { if (!over) job() }

  /** The run has its picture of the turn. It may have been made once more (a stop while the result was packed), and with less memory it can be the other one: then the rest does not fit it. */
  fun on(new: Boolean) = synchronized(this) {
    if (base != null && base != new) clear()
    base = new
  }

  /** So much is done now. */
  fun far(x: Double) = put { if (x > far) far = x }

  fun match(s: SphereSpots) = put { spots = SphereSpots(s.spots, s.same) } // without its threads: they end with the run
  fun solve(s: SphereSolved) = put { solved = s; spots = null }
  /** What [SphereDepth.run] fills, one photo after the other. */
  fun depths(all: Array<FloatArray?>) = put { depth = all }
  fun aligned(t: SphereAlign.Turns) = put { turns = t }
  fun aligned(o: SphereAligned) = put { fit = o; turns = null }
  fun light(t: SphereTone) = put { tone = t }

  /** The picture of the level turn as it was, and whether it is a new one. Belongs to who asked. Null = not there. */
  fun level(crew: Crew): Pair<SphereBand, Boolean>? {
    val (rgb, seen, top) = synchronized(this) { level } ?: return null
    return Bag().use { b ->
      val a = b.add(rgb.open(crew))
      val c = b.add(seen.open(crew))
      SphereBand(b.keep(a), b.keep(c), top).also { it.finds = finds } to again
    }
  }

  /** The run was stopped: [b] is packed and goes. About a second on a phone. */
  fun level(b: SphereBand, new: Boolean, crew: Crew) {
    if (synchronized(this) { over || level != null }) return
    val rgb = SpherePacked.picture(b.rgb, crew)
    val seen = SpherePacked.picture(b.seen, crew)
    if (rgb.bytes + seen.bytes + bytes <= MOST) put { level = Triple(rgb, seen, b.top); again = new; finds = b.finds }
  }

  /** The cuts and the maps as [SphereCompose] left them. They belong to who asked. Null = not there. */
  fun cuts(crew: Crew): Pair<SphereCuts, List<SphereMap>>? {
    val k = synchronized(this) { cuts } ?: return null
    val all = k.low + k.at + k.on
    val out = arrayOfNulls<Mat>(all.size)
    try {
      crew.each(all.size) { out[it] = all[it].open() }
    } catch (e: Throwable) {
      for (m in out) m?.release()
      throw e
    }
    val n = k.low.size
    val c = k.c
    return SphereCuts(c.who, c.under, c.rim, c.soft, c.used, List(n) { out[it]!! }, c.signs) to List(k.at.size) { SphereMap(out[n + it]!!, out[n + k.at.size + it]!!) }
  }

  /** Before the painter uses them up. */
  fun cuts(c: SphereCuts, maps: List<SphereMap>, crew: Crew) {
    if (synchronized(this) { over || cuts != null }) return
    val mats = c.low + maps.map { it.at } + maps.map { it.on }
    val out = arrayOfNulls<SpherePacked>(mats.size)
    crew.each(mats.size) { out[it] = SpherePacked.sparse(mats[it]) }
    val all = out.map { it!! }
    val n = c.low.size
    val k = Cuts(SphereCuts(c.who, c.under, c.rim, c.soft, c.used, emptyList(), c.signs), all.subList(0, n), all.subList(n, n + maps.size), all.subList(n + maps.size, all.size))
    if (k.bytes + bytes <= MOST) put { cuts = k }
  }

  companion object {
    /** Beside a camera that needs its memory too. */
    const val MOST = 40_000_000L

    /** Two rooms, or one that got its distances since, are not alike. */
    fun mark(r: SphereRoom): Long {
      val c = CRC32()
      val d = CRC32() // two of them, the second over the first's steps: 64 bits
      fun add(b: ByteArray) {
        c.update(b)
        d.update(ByteBuffer.allocate(12).putInt(b.size).putLong(c.value).array())
      }
      fun add(vararg v: Double) = add(ByteBuffer.allocate(8 * v.size).also { b -> v.forEach { b.putDouble(it + 0.0) } }.array())
      val v = r.views
      add(v.w.toDouble(), v.h.toDouble(), v.focal, v.floor.size.toDouble(), v.level.size.toDouble(), if (r.whole == null) 0.0 else 1.0)
      for (s in v.floor + v.level) { add(s.id.toDouble(), s.spin); add(*s.rows); s.at?.let { add(*it) } }
      for (m in v.marks) { add(m.id.toDouble(), m.rel, m.elevation); for ((view, at) in m.sights.toSortedMap()) { add(view.toDouble()); add(*at) } } // they decide which photos are shown
      add(v.band.w.toDouble(), v.band.h.toDouble(), v.band.top, v.band.high)
      for (t in v.band.tiles) add(t)
      r.mm?.let { mm -> add(r.mmW.toDouble(), r.mmH.toDouble()); add(ByteBuffer.allocate(2 * mm.size).also { it.asShortBuffer().put(mm) }.array()) }
      return (c.value shl 32) xor d.value
    }
  }
}

/** A Mat packed without loss. [parts]: some rows each, from top to bottom. */
internal class SpherePacked private constructor(private val rows: Int, private val cols: Int, private val type: Int, private val png: Boolean, private val parts: List<ByteArray>) {
  val bytes = parts.sumOf { it.size.toLong() }

  /** Belongs to who asked. */
  fun open(crew: Crew = Crew(null)): Mat = Bag().use { b ->
    val out = b.add(Mat(rows, cols, type))
    if (!png) inflate(out) else crew.each(parts.size) { k ->
      Bag().use { g ->
        val from = g.add(MatOfByte(*parts[k]))
        val part = g.add(Imgcodecs.imdecode(from, Imgcodecs.IMREAD_UNCHANGED))
        val to = g.add(out.rowRange(k * STRIP, min(rows, (k + 1) * STRIP)))
        if (part.type() != type || part.rows() != to.rows() || part.cols() != cols) error("damaged")
        part.copyTo(to)
      }
    }
    b.keep(out)
  }

  private fun inflate(out: Mat) {
    val z = Inflater()
    try {
      z.setInput(parts[0])
      val row = ByteArray((cols * out.elemSize()).toInt())
      val v = FloatArray(row.size / 4)
      for (y in 0 until rows) {
        var n = 0
        while (n < row.size) {
          val k = z.inflate(row, n, row.size - n)
          if (k == 0) error("damaged")
          n += k
        }
        if (CvType.depth(type) == CvType.CV_32F) {
          ByteBuffer.wrap(row).order(ByteOrder.nativeOrder()).asFloatBuffer().get(v)
          out.put(y, 0, v)
        } else out.put(y, 0, row)
      }
    } finally {
      z.end()
    }
  }

  companion object {
    private const val STRIP = 128

    /** 8 bit, 1 or 3 channels. */
    fun picture(m: Mat, crew: Crew): SpherePacked {
      val out = arrayOfNulls<ByteArray>((m.rows() + STRIP - 1) / STRIP)
      crew.each(out.size) { k ->
        Bag().use { b ->
          val to = b.add(MatOfByte())
          val quick = b.add(MatOfInt(Imgcodecs.IMWRITE_PNG_COMPRESSION, 1))
          if (!Imgcodecs.imencode(".png", b.add(m.rowRange(k * STRIP, min(m.rows(), (k + 1) * STRIP))), to, quick)) error("not packed")
          out[k] = to.toArray()
        }
      }
      return SpherePacked(m.rows(), m.cols(), m.type(), true, out.map { it!! })
    }

    /** Floats or 8 bit, mostly nothing. */
    fun sparse(m: Mat): SpherePacked {
      val z = Deflater(Deflater.BEST_SPEED)
      try {
        val row = ByteArray((m.cols() * m.elemSize()).toInt())
        val v = FloatArray(row.size / 4)
        val to = java.io.ByteArrayOutputStream(1 shl 16)
        val some = ByteArray(1 shl 14)
        fun drain() { while (true) { val n = z.deflate(some); if (n == 0) break; to.write(some, 0, n) } }
        for (y in 0 until m.rows()) {
          if (m.depth() == CvType.CV_32F) {
            m.get(y, 0, v)
            ByteBuffer.wrap(row).order(ByteOrder.nativeOrder()).asFloatBuffer().put(v)
          } else m.get(y, 0, row)
          z.setInput(row)
          drain()
        }
        z.finish()
        drain()
        return SpherePacked(m.rows(), m.cols(), m.type(), false, listOf(to.toByteArray()))
      } finally {
        z.end()
      }
    }
  }
}
