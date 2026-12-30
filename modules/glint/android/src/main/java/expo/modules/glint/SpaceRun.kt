package expo.modules.glint

import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.imgcodecs.Imgcodecs
import java.io.DataOutputStream
import java.io.File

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
    val look = w.step("open") {
      SpaceLook(b.add(sphere.band.picture()), sphere.band.top, b.add(sphere.disc()), b.add(SphereViews.read(sphere.on, Imgcodecs.IMREAD_GRAYSCALE)))
    }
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
    ask()
    w.step("mesh") {
      val fine = b.add(look.sheet(2 * SpaceRoom.K, 2 * SpaceRoom.H, SpaceRoom.TOP, crew))
      SpaceMesh.build(
        SpaceMesh.In(box.ground, box.skirt, box.out, box.away, box.ends, ByteArray(things.id.size) { things.id[it].toByte() }, things.near, calm.diff, things.keep, pic, fine), crew, ask,
      ).also { r ->
        signs["corners"] = r.corners.size / 3.0
        r.turn.let { signs["from"] = it.from.toDouble(); signs["start"] = it.start.toDouble(); signs["to"] = it.to.toDouble(); signs["share"] = it.share.toDouble() }
      }
    }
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
