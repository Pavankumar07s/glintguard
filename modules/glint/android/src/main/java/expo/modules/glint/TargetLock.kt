package expo.modules.glint

import android.graphics.BitmapFactory
import android.util.Base64
import org.opencv.android.Utils
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Rect
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * "Find it" visual lock: the orientation sensor gets the user near a room-scan spot, but standing
 * a little elsewhere (parallax) or holding the phone further out moves nearby objects by several
 * degrees. This finds the saved crop of the spot in the live preview (normalised cross-correlation,
 * a few scales, quarter resolution) so the ring sits on the actual object.
 *
 * [dataUri] is the room spot's cropLit JPEG; ([gx], [gy]) is the glint inside it (px).
 */
class TargetLock(dataUri: String, private val gx: Int, private val gy: Int) {
  data class Hit(val x: Double, val y: Double, val score: Double, val margin: Double, val scale: Double)

  private val template: Mat? = decode(dataUri)

  val valid get() = template != null

  /** [y] is the sensor-orientation luma plane (w x h). Returns the glint position, upright and normalised. */
  fun process(y: ByteArray, w: Int, h: Int, sensorOrientation: Int): Hit? {
    val tpl = template ?: return null
    val raw = Mat(h, w, CvType.CV_8UC1)
    val up = Mat()
    val small = Mat()
    try {
      raw.put(0, 0, y, 0, w * h)
      when ((sensorOrientation % 360 + 360) % 360) {
        90 -> Core.rotate(raw, up, Core.ROTATE_90_CLOCKWISE)
        180 -> Core.rotate(raw, up, Core.ROTATE_180)
        270 -> Core.rotate(raw, up, Core.ROTATE_90_COUNTERCLOCKWISE)
        else -> raw.copyTo(up)
      }
      Imgproc.resize(up, small, Size(up.cols() * Q, up.rows() * Q), 0.0, 0.0, Imgproc.INTER_AREA)
      var best: Hit? = null
      for (sc in SCALES) {
        val tw = (tpl.cols() * Q * sc).roundToInt(); val th = (tpl.rows() * Q * sc).roundToInt()
        if (tw < 16 || th < 16 || tw >= small.cols() || th >= small.rows()) continue
        val t = Mat(); val res = Mat()
        try {
          Imgproc.resize(tpl, t, Size(tw.toDouble(), th.toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
          Imgproc.matchTemplate(small, t, res, Imgproc.TM_CCOEFF_NORMED)
          val mm = Core.minMaxLoc(res)
          if (best != null && mm.maxVal <= best.score) continue
          // ambiguity: the best match must beat the best one elsewhere (tiles, fabric patterns repeat)
          val bx = mm.maxLoc.x.toInt(); val by = mm.maxLoc.y.toInt()
          val r = Rect(max(0, bx - tw / 2), max(0, by - th / 2), min(res.cols() - max(0, bx - tw / 2), tw), min(res.rows() - max(0, by - th / 2), th))
          res.submat(r).setTo(org.opencv.core.Scalar(-1.0))
          val second = Core.minMaxLoc(res).maxVal
          val k = Q * sc
          val px = (bx + gx * k) / small.cols(); val py = (by + gy * k) / small.rows()
          best = Hit(px, py, mm.maxVal, mm.maxVal - second, sc)
        } finally {
          t.release(); res.release()
        }
      }
      return best
    } finally {
      raw.release(); up.release(); small.release()
    }
  }

  fun release() { template?.release() }

  private fun decode(uri: String): Mat? = runCatching {
    GlintPipeline.ensureOpenCv()
    val b64 = uri.substringAfter("base64,", uri)
    val bytes = Base64.decode(b64, Base64.DEFAULT)
    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
    val rgba = Mat()
    Utils.bitmapToMat(bmp, rgba)
    bmp.recycle()
    val gray = Mat()
    Imgproc.cvtColor(rgba, gray, Imgproc.COLOR_RGBA2GRAY)
    rgba.release()
    gray
  }.getOrNull()

  companion object {
    /** quarter resolution: 240x320 frame, ~60 px template — a few ms per scale */
    const val Q = 0.25
    /** standing closer or further than during the sweep changes the size a little */
    val SCALES = doubleArrayOf(0.8, 1.0, 1.25)
  }
}
