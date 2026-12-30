package expo.modules.glint

import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc

// What the inside view as photos (work/sphere/final/ALGORITHM.md) is made of. [SphereRun] makes it. No Android here: a laptop can run it.
// Directions: x to the right of where the turn began, y ahead, z up. Bearings and elevations in degrees, lengths in metres from the eye.

/** One photo. [rows]: right, up, forward (3 x 3, row by row). [at]: where its camera stood; null = nobody knows, a photo of the floor lap. */
internal class SphereShot(
  /** the view of the turn, or the part of the floor lap (0..17) */
  val id: Int,
  val rows: DoubleArray, val at: DoubleArray?,
  /** how far the camera turned to the right while the sensor was read, radians, with the sign of geo.py's Cam.spin. 0 for the level turn */
  val spin: Double,
)

/** A find on the picture of the room, as PanoSource has it: degrees from the start of the scan, and above the horizon. */
internal class SphereMark(
  val id: Int, val rel: Double, val elevation: Double,
  /** where the photos of the turn show it: px by [SphereShot.id]. Empty = nobody wrote it down (a lap kept by an older app): then it is looked for */
  val sights: Map<Int, DoubleArray> = emptyMap(),
)

/** The level turn's picture as it is stored, unpacked only when somebody asks. The Mats belong to who asked. */
internal class StoredBand(
  /** px of the whole picture. Column = rel / 360 x [w], row = ([top] - elevation) / [high] x [h] */
  val w: Int, val h: Int, val top: Double, val high: Double,
  /** JPEG, from left to right, each w / tiles.size wide */
  val tiles: List<ByteArray>,
  /** PNG, 8 bit grey, coarse (512 x 96) but over the whole picture: 0 = no view saw it */
  private val seen: ByteArray,
) {
  /** RGB, 8 bit */
  fun tile(k: Int): Mat = SphereViews.rgb(tiles[k])

  /** RGB, 8 bit, all of it: 36 MB for 8192 x 1456 */
  fun picture(): Mat {
    val out = Mat(h, w, CvType.CV_8UC3)
    val each = w / tiles.size
    for (k in tiles.indices) {
      val t = tile(k)
      val to = out.colRange(k * each, (k + 1) * each)
      try {
        if (t.size() != to.size()) error("sizes") // copyTo would leave it black
        t.copyTo(to)
      } finally {
        t.release(); to.release()
      }
    }
    return out
  }

  fun seen(): Mat = SphereViews.read(seen, Imgcodecs.IMREAD_GRAYSCALE)
}

/** Everything the builder gets, the same from a scan that was just made and from a kept sweep ([RoomRebuild]). */
internal class SphereViews(
  /** px of every photo, upright (960 x 1280), and the focal length for all of them. The lens: true = seen x (1 + [LENS] r^2), r in focal lengths */
  val w: Int, val h: Int, val focal: Double,
  /** by part, so the bearing grows; [SphereShot.at] is null */
  val floor: List<SphereShot>,
  /** RGB, 8 bit, [w] x [h]: a new Mat each time, it belongs to who asked. From any thread */
  val floorView: (Int) -> Mat,
  /** the photos the band was made of, by bearing, as its solve left them */
  val level: List<SphereShot>,
  /** grey, 8 bit, HALF the size (w / 2 x h / 2): the method uses no more of them. As [floorView] */
  val levelView: (Int) -> Mat,
  val band: StoredBand,
  /** the finds; where the new pictures show them comes back in [SpherePainted.marks] */
  val marks: List<SphereMark>,
) {
  companion object {
    const val LENS = -0.03

    fun read(b: ByteArray, how: Int): Mat {
      val from = MatOfByte(*b)
      try {
        return Imgcodecs.imdecode(from, how).also { if (it.empty()) { it.release(); error("damaged") } }
      } finally {
        from.release()
      }
    }

    fun rgb(b: ByteArray): Mat = read(b, Imgcodecs.IMREAD_COLOR).also { Imgproc.cvtColor(it, it, Imgproc.COLOR_BGR2RGB) }
  }
}
