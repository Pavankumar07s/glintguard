package expo.modules.glint

import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * The same small thing in two views of a sweep. The band shows each place from ONE view, and a find is often best seen in
 * another. The phone moves in the hand between the two, so something near lies several degrees beside where the other view has
 * it: the webcam of 29 December was 3.7 degrees away and its ring hung on the trousers next to it. So a mark is put where the
 * view that the band shows there has it ([RoomPano.place]), and when the detector did not see it there it is looked for here.
 *
 * Small pieces, because what is behind a near thing changes; and the contrast around each pixel instead of its brightness,
 * because the torch moves with the phone. tools/test_roompano.py does the same sums and reads the constants from this text.
 */
internal object RoomPlace {
  /** half sizes of the pieces compared, px */
  private val HALVES = intArrayOf(16, 26)
  private val SCALES = doubleArrayOf(0.85, 1.0, 1.18)
  /** how far from where it should be, px */
  const val REACH = 110
  /** a place 100 px away must be this much more alike */
  const val PULL = 0.1
  /** the mean around a pixel, and what keeps the noise of a dark wall small */
  const val SOFT = 8.0
  const val DARK = 6.0
  const val EDGE = 32
  /** not another peak, but the side of the same one */
  const val PEAK = 12
  const val LEAST = 0.6
  /** ... and so much more than anywhere else */
  const val AHEAD = 0.12

  /** One view with the thing at ([x], [y]). Grey, full size. */
  class Seen(val image: Mat, val x: Double, val y: Double)

  /** Where the thing of [from] is in [image], near ([x], [y]). Null = not found for sure. */
  fun find(from: List<Seen>, image: Mat, x: Double, y: Double): DoubleArray? {
    val all = ArrayList<Mat>()
    fun mat(m: Mat = Mat()): Mat { all.add(m); return m }

    /** The contrast in the piece of 2 [half] + 1 px round a point, over the edge too. */
    fun piece(m: Mat, px: Double, py: Double, half: Int): Mat {
      val n = 2 * (half + EDGE) + 1.0
      val a = mat()
      Imgproc.getRectSubPix(m, Size(n, n), Point(px, py), a, CvType.CV_32F)
      Imgproc.GaussianBlur(a, a, Size(0.0, 0.0), 1.0)
      val mean = mat()
      Imgproc.GaussianBlur(a, mean, Size(0.0, 0.0), SOFT)
      Core.subtract(a, mean, a)
      Core.add(mean, Scalar(DARK), mean)
      Core.divide(a, mean, a)
      return mat(a.submat(Rect(EDGE, EDGE, 2 * half + 1, 2 * half + 1)))
    }

    try {
      val side = 2 * REACH + 1
      val sum = mat(Mat.zeros(side, side, CvType.CV_32FC1))
      for (s in from) for (half in HALVES) {
        val field = piece(image, x, y, REACH + half)
        val more = (half / SCALES.first()).toInt() + 2
        val whole = piece(s.image, s.x, s.y, more)
        var best: Mat? = null
        for (scale in SCALES) {
          val how = mat(Mat(2, 3, CvType.CV_64FC1))
          how.put(0, 0, 1 / scale, 0.0, more - half / scale, 0.0, 1 / scale, more - half / scale)
          val t = mat()
          Imgproc.warpAffine(whole, t, how, Size(2 * half + 1.0, 2 * half + 1.0), Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE, Scalar(0.0))
          val alike = mat()
          Imgproc.matchTemplate(field, t, alike, Imgproc.TM_CCOEFF_NORMED)
          Core.patchNaNs(alike, 0.0)
          best = best?.also { Core.max(it, alike, it) } ?: alike
        }
        Core.add(sum, best!!, sum)
      }
      val v = FloatArray(side * side).also { sum.get(0, 0, it) }
      val n = from.size * HALVES.size
      fun at(k: Int) = v[k] / n - PULL * hypot(k % side - REACH.toDouble(), k / side - REACH.toDouble()) / 100
      val top = v.indices.maxByOrNull { at(it) } ?: return null
      var next = -9.0
      for (k in v.indices) if (max(kotlin.math.abs(k % side - top % side), kotlin.math.abs(k / side - top / side)) > PEAK) next = max(next, at(k))
      val score = v[top] / n
      if (!score.isFinite() || score < LEAST || at(top) - next < AHEAD) return null
      return doubleArrayOf(x + top % side - REACH, y + top / side - REACH, min(1.0, score.toDouble()))
    } finally {
      all.forEach { it.release() }
    }
  }
}
