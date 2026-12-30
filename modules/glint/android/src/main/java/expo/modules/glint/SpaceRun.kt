package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.io.DataOutputStream
import java.io.File
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/** The finished sphere as it is stored with the room: exactly what the view from above will show. */
internal class SpacePhotos(
  val band: StoredBand,
  /** the round picture of what lies below: px of a side, JPEG tiles of 1024 by rows, PNG of how much of it covers the band. As [SphereParts.Low] */
  val px: Int, val tiles: List<ByteArray>, val on: ByteArray,
) {
  /** RGB, 8 bit, all of it. Belongs to who asked. */
  fun disc(): Mat = Bag().use { b ->
    val each = SphereParts.TILE
    val n = px / each
    if (px % each != 0 || tiles.size != n * n) error("sizes")
    val out = b.add(Mat(px, px, CvType.CV_8UC3))
    for (k in tiles.indices) {
      val t = b.add(SphereViews.rgb(tiles[k]))
      t.copyTo(b.add(out.submat(k / n * each, (k / n + 1) * each, k % n * each, (k % n + 1) * each)))
      b.drop(t)
    }
    b.keep(out)
  }
}

/**
 * The room from above, made of the finished sphere (work/sphere/model/ALGORITHM.md): four walls and the floor, what of them is bare, how far everything is, what stands there,
 * and its surface. It runs after [SphereRun], when that one's working data is gone and its pictures are stored. No Android in here: a laptop can run it.
 *
 * It says no rather than guess: then the view from above stays as it was. The four walls come first, for they need seconds, and most rooms that don't fit fail there.
 */
internal object SpaceRun {
  /** [room] null = [why] says what it stumbled over: the first word is that of [SpaceNo], or the step in which something went wrong. */
  class Made(val room: SpaceRoom3?, val why: String?, val steps: List<SphereRun.Step>, /** for the log */ val signs: Map<String, Double>)

  /** How large the photos say the room is against the four walls that were found: about 1, else the two don't belong together. A first guess: only one real room so far, .97 there. */
  private val SIZE = 0.75..1.35
  /**
   * So many degrees, in the middle, the picture that the photos make at their distances may lie beside the sphere. A first guess too: 2.1 in the one real room; with its
   * photos taken for others 9.7 and 11.2, with the cameras 15 cm wrong 4.5. (5 cm wrong gives 2.7: that is not seen here.) [SIZE] alone noticed none of these.
   */
  private const val MOVED = 4.0
  /** [blank]: less grain than this, steps of light, has no photo; and so many degrees round straight down it is looked for */
  private const val GRAIN = 0.45
  private const val BELOW = 40.0
  /** [blank]: from where this part of the way round has no grain, it has to end within so many degrees: the patch is round (2 seen, 11 and more with blurred photos) */
  private const val ROUND = 0.9
  private const val RIM = 4.0

  /**
   * Slow, on the calling thread and those of [crew]. [photo]: as [SphereIn.view], for the cameras of [solved]. [log]: numbers only, from any thread. [check] is asked often,
   * from any thread: what it throws goes through, with every Mat let go. Nothing else is thrown.
   */
  fun run(sphere: SpacePhotos, solved: SphereSolved, photo: (Int) -> Mat, crew: Crew, log: (String) -> Unit, check: () -> Unit): Made {
    val ask = SphereRun.Ask(check)
    val signs = LinkedHashMap<String, Double>()
    SphereRun.Watch(log).use { w ->
      var why: String? = null
      val room = try {
        ask()
        make(sphere, solved, photo, crew, log, ask, w, signs)
      } catch (e: Throwable) { // incl. OutOfMemoryError: the view from above stays as it was
        ask.passes(e)
        why = if (e is SpaceNo) e.message else "${w.last}: ${e.message?.take(120) ?: e.javaClass.simpleName}"
        log("no room from above, $why")
        null
      }
      return Made(room, why, w.steps.toList(), signs)
    }
  }

  private fun make(
    sphere: SpacePhotos, solved: SphereSolved, photo: (Int) -> Mat, crew: Crew, log: (String) -> Unit, ask: SphereRun.Ask, w: SphereRun.Watch, signs: MutableMap<String, Double>,
  ): SpaceRoom3 = Bag().use { b ->
    var none: BooleanArray? = null
    val look = w.step("open") {
      val disc = b.add(sphere.disc())
      none = blank(disc)
      SpaceLook(b.add(sphere.band.picture()), sphere.band.top, disc, b.add(SphereViews.read(sphere.on, Imgcodecs.IMREAD_GRAYSCALE)))
    }
    signs["blank"] = none?.let { a -> a.count { it } / a.size.toDouble() } ?: 0.0
    val box = w.step("box") { SpaceRoom.box(look, solved, crew, ask) }
    signs["ground"] = box.ground
    for (k in 0..3) signs["away$k"] = box.away[k]
    signs["skirt"] = box.skirt
    for ((name, x) in box.signs) signs["box.$name"] = x
    ask()
    val calm = w.step("calm") { SpaceRoom.calm(look, box, crew, ask) }
    ask()
    val pic = b.add(look.sheet(SpaceRoom.K, SpaceRoom.H, SpaceRoom.TOP, crew))
    val things = things(look, box, calm, pic, solved, photo, crew, log, ask, w, signs)
    signs["things"] = things.count.toDouble()
    // nor is there a thing where no photo looked
    none?.let { a -> for (i in a.indices) if (a[i]) things.id[i] = 0 }
    ask()
    w.step("mesh") {
      val fine = b.add(look.sheet(2 * SpaceRoom.K, 2 * SpaceRoom.H, SpaceRoom.TOP, crew))
      SpaceMesh.build(
        SpaceMesh.In(box.ground, box.skirt, box.out, box.away, box.ends, ByteArray(things.id.size) { things.id[it].toByte() }, things.near, calm.diff, things.keep, pic, fine, none), crew, ask,
      ).also { r ->
        signs["corners"] = r.corners.size / 3.0
        r.turn.let { signs["from"] = it.from.toDouble(); signs["start"] = it.start.toDouble(); signs["to"] = it.to.toDouble(); signs["share"] = it.share.toDouble() }
      }
    }
  }

  /**
   * The floor that no photo looked at, SHEET: what the sphere has there, straight below the feet, is only the colour of what lies round it. A photo has grain, even of a plain floor
   * and also where the phone smoothed it (1 and more, seen five times); a colour that goes on has none (.3 at most). A blurred photo has none either, and things stand in it:
   * so only a round patch counts, that is how the sphere fills it. null = photos everywhere, or not known.
   */
  private fun blank(disc: Mat): BooleanArray? = Bag().use { b ->
    val round = disc.cols() / (2 * SpherePaint.EDGE)
    val mid = disc.cols() / 2
    val half = min(mid, (BELOW * round).toInt())
    val l = b.mat()
    Imgproc.cvtColor(b.add(disc.submat(mid - half, mid + half, mid - half, mid + half)), l, Imgproc.COLOR_RGB2GRAY)
    l.convertTo(l, CvType.CV_32F)
    val s = b.mat()
    Imgproc.GaussianBlur(l, s, Size(0.0, 0.0), 1.5)
    Core.subtract(l, s, s)
    Core.multiply(s, s, s)
    Imgproc.blur(s, s, Size(25.0, 25.0))
    Core.compare(s, Scalar(GRAIN * GRAIN), l, Core.CMP_LT)
    val zone = b.mat()
    Imgproc.connectedComponents(l, zone, 4, CvType.CV_32S)
    if (l.get(half, half)[0] == 0.0) return null
    val n = 2 * half
    val at = IntArray(n * n).also { zone.get(0, 0, it) }
    val here = at[half * n + half]
    val w = SpaceRoom3.MAP_W
    val per = w / 360.0
    val none = BooleanArray(w * SpaceRoom3.MAP_H) { i ->
      val r = (90 + SpaceRoom3.TOP - (i / w + 0.5) / per) * round
      val a = (i % w + 0.5) / per * Math.PI / 180
      r < half - 1 && at[(half - r * cos(a)).toInt() * n + (half + r * sin(a)).toInt()] == here
    }
    val rows = IntArray(SpaceRoom3.MAP_H) { y -> (0 until w).count { none[y * w + it] } }
    val whole = rows.indices.reversed().takeWhile { rows[it] >= ROUND * w }.size
    val all = rows.size - rows.indexOfFirst { it > 0 }
    none.takeIf { whole > 0 && all - whole <= RIM * per && all < (BELOW - RIM) * per }
  }

  /** The distances and what stands there. A function of its own: what the photos said (12 MB) is gone when it returns. */
  private fun things(
    look: SpaceLook, box: SpaceBox, calm: SpaceCalm, pic: Mat, solved: SphereSolved, photo: (Int) -> Mat, crew: Crew, log: (String) -> Unit, ask: SphereRun.Ask, w: SphereRun.Watch,
    signs: MutableMap<String, Double>,
  ): ThingsOut {
    val z = SpaceFar(solved, photo, crew, ask).use { far ->
      w.step("votes") { far.votes() }
      ask()
      w.step("first") { far.first() }
      ask()
      w.step("deep") { far.deep(look, box.out, box.away, box.ground, calm.diff) }
    }
    for ((name, x) in z.signs) signs["far.$name"] = x
    val size = z.signs["size50"] ?: Double.NaN
    if (size !in SIZE) throw SpaceNo("photos", "size $size")
    val moved = z.signs["moved50"] ?: Double.NaN
    if (!(moved < MOVED)) throw SpaceNo("photos", "moved $moved")
    ask()
    return w.step("things") {
      val t = SpaceThings(ThingsIn(box.out, box.away, box.ground, pic, calm.diff, calm.light, calm.shade, z.rho, z.off, z.conf, z.cor, z.cost, z.tried), crew, log, ask)
      val p = t.pieces()
      // an empty room is a room too: floor and walls, as the photos have them
      if (p == null) ThingsOut(IntArray(calm.near.size), 0, calm.near, IntArray(0)) else t.faces(p) ?: throw SpaceNo("things", "too many")
    }
  }

  /** Dev: what the solve found, to run all this again on a laptop with the numbers of the phone. Big endian; read by work/sphere/port/3d-join. */
  fun write(to: File, s: SphereSolved) = DataOutputStream(to.outputStream().buffered()).use { o ->
    fun all(a: DoubleArray) { o.writeInt(a.size); a.forEach { o.writeDouble(it) } }
    fun all(a: IntArray) { o.writeInt(a.size); a.forEach { o.writeInt(it) } }
    all(intArrayOf(s.lens.w, s.lens.h, s.level))
    all(doubleArrayOf(s.lens.f, s.ground))
    o.writeInt(s.cams.size)
    for (c in s.cams) { o.writeUTF(c.name); all(c.rows); all(c.at); o.writeDouble(c.spin) }
    all(s.points); all(s.point); all(s.cam); all(s.place); all(s.miss); all(s.apart)
  }
}
