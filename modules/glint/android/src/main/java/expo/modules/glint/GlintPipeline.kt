package expo.modules.glint

import android.graphics.Rect
import android.util.Base64
import org.opencv.android.OpenCVLoader
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.DMatch
import org.opencv.core.Mat
import org.opencv.core.MatOfDMatch
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.features2d.BFMatcher
import org.opencv.features2d.ORB
import org.opencv.imgproc.CLAHE
import org.opencv.imgproc.Imgproc
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * On-device port of tools/pipeline.py (keep the two in step; parameters are identical).
 *
 * per view : align unlit->lit (phase correlation), residual = lit - gain*dilate(unlit), top-hat, blobs
 * across   : ORB + RANSAC homography view_k -> view_0 on the UNLIT frames
 * tracks   : blobs mapped to view-0 coords, greedy clustering, re-probed in every view
 * features : torch_gain, drift, persistence, shape, isolation, dark-without-torch
 */
object GlintPipeline {

  data class Params(
    val workScale: Double = 0.5,
    val tophatKernel: Int = 15,
    val diffThreshMin: Double = 18.0,
    val diffThreshK: Double = 6.0,
    val minArea: Int = 1,
    val maxArea: Int = 400,
    val maxRegion: Int = 300,
    val trackRadius: Double = 10.0,
    val probeRadius: Int = 4,
    val probeThreshFrac: Double = 0.5,
    val orbFeatures: Int = 2000,
    val minInliers: Int = 15,
    val matchRatio: Float = 0.8f,
    val driftNorm: Double = 8.0,
    val gainNorm: Double = 120.0,
    val wGain: Double = 0.30,
    val wDrift: Double = 0.25,
    val wPersist: Double = 0.30,
    val wShape: Double = 0.15,
    val minPersistence: Double = 0.5,
    val bandLook: Double = 0.70,
    val bandUncertain: Double = 0.50,
    val minPeakLook: Double = 90.0,
    val crowdRadius: Double = 60.0,
    val maxCrowd: Int = 2,
    val maxIsolation: Double = 4.0,
    val minAlignedViews: Int = 2,
    val nmsRadius: Double = 12.0,
    val maxAreaLook: Double = 75.0,
    val maxInstability: Double = 0.5,
    /** Room scans turn far between views: count only views where the glint is inside the frame. */
    val persistenceInFrame: Boolean = false,
    val nearRadius: Int = 8,
    val maxUnlitNear: Double = 150.0,
    // Only for a room sweep ([ofRoom]). false / 0 = as an object scan has always done it.
    /** region = what is at least half as bright as the glint itself, not as the threshold */
    val ownRegion: Boolean = false,
    /** work-scale px: a region up to this size is a pinpoint whatever its isolation says */
    val minLineRegion: Int = 0,
    /** longer than this many times its width = a line, not a pinpoint */
    val maxAspect: Double = 0.0,
    /** only glints that were seen in the same view are a crowd */
    val crowdSameView: Boolean = false,
    /** false: one of a crowd is "uncertain" with the reason, not dropped */
    val crowdDrops: Boolean = true,
    // Only for an object scan: a near lens in its barrel ([barrelFinds]). barrelMax 0 = off, as in a room sweep.
    /** work-scale px: radius of the dark round barrel */
    val barrelMin: Int = 10,
    val barrelMax: Int = 32,
    /** its inside is at most this bright, as a share of what is around it */
    val barrelDark: Double = 0.5,
    /** in so many of [BARREL_WAYS] directions it may be otherwise: a shine, a narrow housing */
    val barrelMiss: Int = 3,
    /** share of the radius: the point is at most this far from the middle */
    val barrelMiddle: Double = 0.1,
    /** area of the point / radius^2 at most: the print on a key is bigger */
    val barrelPoint: Double = 0.2,
    /** in at least so many views, and in all but one: the highlight on a round button wanders off */
    val barrelViews: Int = 3,
  ) {
    /**
     * For a room sweep. On white cloth or a lit wall everything around a lens is above half the threshold, so the lens
     * counted as part of a larger shiny area and was dropped without a word. Here its region is measured at its own strength.
     * The arm moves the phone, so a lens at 1 m slides about 12 work-scale px per view against a wall at 2.5 m, more than
     * [trackRadius]: it became one track per view, and those counted each other as a crowd. A real crowd is in the same view.
     * And a doubt about its neighbours must not take a lens away without a word: it goes down in the list, with the reason.
     */
    fun ofRoom() = copy(persistenceInFrame = true, ownRegion = true, minLineRegion = 12, maxAspect = 3.5, crowdSameView = true, crowdDrops = false, barrelMax = 0)
  }

  class Blob(
    val view: Int, val x: Double, val y: Double, val area: Int, val peak: Double, val gain: Double,
    val litPeak: Double, val unlitMean: Double, val circularity: Double, val region: Int,
    val instability: Double = -1.0, // -1 = unknown (no second torch-on frame)
    val unlitNear: Double = 0.0,    // brightest torch-off pixel around the glint (light sources)
    val half: Double = 0.0,         // work-scale px: half its longer side
    val aspect: Double = 1.0,       // length / width, only with maxAspect
  ) { var x0 = 0.0; var y0 = 0.0 }

  class Track(val id: Int, var x0: Double, var y0: Double) {
    val blobs = ArrayList<Blob>()
    val seenViews = HashSet<Int>()
    var score = 0.0
    var band = "ordinary"
    var dropped: String? = null
    var reasons = listOf<String>()
    var features = mapOf<String, Any>()
  }

  @Volatile private var cvReady = false

  fun ensureOpenCv() {
    if (!cvReady) {
      if (!OpenCVLoader.initLocal()) throw IllegalStateException("OpenCV failed to load")
      cvReady = true
    }
  }

  // ------------------------------------------------------------------ helpers

  private fun lumaMat(nv21: ByteArray, w: Int, h: Int, scale: Double): Mat {
    val full = Mat(h, w, CvType.CV_8UC1)
    full.put(0, 0, nv21, 0, w * h)
    if (scale == 1.0) return full
    val small = Mat()
    Imgproc.resize(full, small, Size(), scale, scale, Imgproc.INTER_AREA)
    full.release()
    return small
  }

  private fun meanStd(m: Mat): Pair<Double, Double> {
    val mean = MatOfDouble(); val std = MatOfDouble()
    Core.meanStdDev(m, mean, std)
    return mean.toArray()[0] to std.toArray()[0]
  }

  /** Shift unlit onto lit (the phone moves a little between the two frames). */
  private fun alignPair(lit: Mat, unlit: Mat): Mat {
    fun norm(src: Mat): Mat {
      val f = Mat(); src.convertTo(f, CvType.CV_32F)
      Imgproc.GaussianBlur(f, f, Size(0.0, 0.0), 2.0)
      val (m, s) = meanStd(f)
      Core.subtract(f, Scalar(m), f)
      Core.divide(f, Scalar(s + 1e-6), f)
      return f
    }
    val a = norm(lit); val b = norm(unlit)
    val win = Mat()
    Imgproc.createHanningWindow(win, a.size(), CvType.CV_32F)
    val resp = DoubleArray(1)
    val shift = Imgproc.phaseCorrelate(b, a, win, resp)
    a.release(); b.release(); win.release()
    if (resp[0] < 0.05 || abs(shift.x) > 40 || abs(shift.y) > 40) return unlit.clone()
    val m = Mat(2, 3, CvType.CV_32F)
    m.put(0, 0, floatArrayOf(1f, 0f, shift.x.toFloat(), 0f, 1f, shift.y.toFloat()))
    val out = Mat()
    Imgproc.warpAffine(unlit, out, m, unlit.size(), Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    m.release()
    return out
  }

  /** Returns (top-hat of residual, raw residual). See tools/pipeline.py torch_residual. */
  private fun torchResidual(lit: Mat, unlit: Mat, k: Int): Pair<Mat, Mat> {
    val litf = Mat(); lit.convertTo(litf, CvType.CV_32F)
    val unf = Mat(); unlit.convertTo(unf, CvType.CV_32F)
    val a = Mat(); Core.add(litf, Scalar(8.0), a)
    val b = Mat(); Core.add(unf, Scalar(8.0), b)
    val ratio = Mat(); Core.divide(a, b, ratio)
    val w = lit.cols(); val h = lit.rows()
    val small = Mat()
    Imgproc.resize(ratio, small, Size(max(1, w / 16).toDouble(), max(1, h / 16).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
    val small8 = Mat(); small.convertTo(small8, CvType.CV_8U, 32.0)  // saturating clip to 0..255
    Imgproc.medianBlur(small8, small8, 5)
    val gainSmall = Mat(); small8.convertTo(gainSmall, CvType.CV_32F, 1.0 / 32.0)
    val gain = Mat(); Imgproc.resize(gainSmall, gain, lit.size(), 0.0, 0.0, Imgproc.INTER_LINEAR)
    val unMax = Mat()
    Imgproc.dilate(unf, unMax, Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(5.0, 5.0)))
    val pred = Mat(); Core.multiply(gain, unMax, pred)
    val residF = Mat(); Core.subtract(litf, pred, residF)
    val resid = Mat(); residF.convertTo(resid, CvType.CV_8U) // saturates negatives to 0
    val th = Mat()
    Imgproc.morphologyEx(resid, th, Imgproc.MORPH_TOPHAT,
      Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, Size(k.toDouble(), k.toDouble())))
    listOf(litf, unf, a, b, ratio, small, small8, gainSmall, gain, unMax, pred, residF).forEach { it.release() }
    return th to resid
  }

  /** lit2Max: dilated second torch-on frame (luma bytes, work scale) or null when not captured. at: a threshold to use in place of the one of the whole picture. */
  private fun detectBlobs(view: Int, lit: Mat, unlit: Mat, th: Mat, raw: Mat, p: Params, lit2Max: ByteArray? = null, at: Double? = null): Pair<List<Blob>, Double> {
    val (m, s) = meanStd(th)
    val thr = at ?: max(p.diffThreshMin, m + p.diffThreshK * s)
    val w = th.cols(); val h = th.rows()

    // exact >= comparisons, same as tools/pipeline.py
    val mask = Mat(); Core.compare(th, Scalar(thr), mask, Core.CMP_GE)
    val rmask = Mat(); Core.compare(raw, Scalar(0.5 * thr), rmask, Core.CMP_GE)
    val rLabels = Mat(); val rStats = Mat(); val rCents = Mat()
    Imgproc.connectedComponentsWithStats(rmask, rLabels, rStats, rCents, 8, CvType.CV_32S)
    val labels = Mat(); val stats = Mat(); val cents = Mat()
    val n = Imgproc.connectedComponentsWithStats(mask, labels, stats, cents, 8, CvType.CV_32S)

    val lab = IntArray(w * h); labels.get(0, 0, lab)
    val rlab = IntArray(w * h); rLabels.get(0, 0, rlab)
    val thB = ByteArray(w * h); th.get(0, 0, thB)
    val litB = ByteArray(w * h); lit.get(0, 0, litB)
    val unB = ByteArray(w * h); unlit.get(0, 0, unB)
    val rawB = if (p.ownRegion) ByteArray(w * h).also { raw.get(0, 0, it) } else null

    val blobs = ArrayList<Blob>()
    for (i in 1 until n) {
      val area = stats.get(i, Imgproc.CC_STAT_AREA)[0].toInt()
      if (area < p.minArea || area > p.maxArea) continue
      val bx = stats.get(i, Imgproc.CC_STAT_LEFT)[0].toInt()
      val by = stats.get(i, Imgproc.CC_STAT_TOP)[0].toInt()
      val bw = stats.get(i, Imgproc.CC_STAT_WIDTH)[0].toInt()
      val bh = stats.get(i, Imgproc.CC_STAT_HEIGHT)[0].toInt()
      var sw = 0.0; var sx = 0.0; var sy = 0.0; var peak = 0.0; var gsum = 0.0; var litPeak = 0.0; var unSum = 0.0; var cnt = 0
      var lostSum = 0.0
      var ix = 0L; var iy = 0L; var ixx = 0L; var iyy = 0L; var ixy = 0L
      var rawTop = -1; var rawAt = 0
      for (y in by until by + bh) for (x in bx until bx + bw) {
        val idx = y * w + x
        if (lab[idx] != i) continue
        val t = (thB[idx].toInt() and 0xFF).toDouble()
        val l = (litB[idx].toInt() and 0xFF).toDouble()
        val u = (unB[idx].toInt() and 0xFF).toDouble()
        sw += t; sx += t * x; sy += t * y
        peak = max(peak, t); litPeak = max(litPeak, l)
        gsum += l - u; unSum += u; cnt++
        if (p.maxAspect > 0) { val dx = (x - bx).toLong(); val dy = (y - by).toLong(); ix += dx; iy += dy; ixx += dx * dx; iyy += dy * dy; ixy += dx * dy }
        if (rawB != null) { val v = rawB[idx].toInt() and 0xFF; if (v > rawTop) { rawTop = v; rawAt = idx } }
        if (lit2Max != null) lostSum += max(0.0, l - (lit2Max[idx].toInt() and 0xFF))
      }
      if (sw <= 0 || cnt == 0) continue
      val cx = sx / sw; val cy = sy / sw
      var circ = 1.0
      if (area >= 5) {
        val roi = Mat(bh + 2, bw + 2, CvType.CV_8UC1, Scalar(0.0))
        val roiB = ByteArray((bw + 2) * (bh + 2))
        for (y in by until by + bh) for (x in bx until bx + bw) {
          if (lab[y * w + x] == i) roiB[(y - by + 1) * (bw + 2) + (x - bx + 1)] = 1
        }
        roi.put(0, 0, roiB)
        val contours = ArrayList<MatOfPoint>()
        Imgproc.findContours(roi, contours, Mat(), Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_NONE)
        if (contours.isNotEmpty()) {
          val per = Imgproc.arcLength(MatOfPoint2f(*contours[0].toArray()), true)
          if (per > 0) circ = 4 * PI * area / (per * per)
        }
        roi.release()
      }
      val ci = cy.roundToInt().coerceIn(0, h - 1) * w + cx.roundToInt().coerceIn(0, w - 1)
      val rl = rlab[ci]
      val region = if (rawB != null) ownRegion(rawB, w, h, rawAt, 0.5 * rawTop, p.maxRegion + 1)
        else if (rl > 0) rStats.get(rl, Imgproc.CC_STAT_AREA)[0].toInt() else area
      val aspect = if (p.maxAspect > 0) aspectOf(cnt.toDouble(), ix, iy, ixx, iyy, ixy) else 1.0
      val instability = if (lit2Max != null) (lostSum / cnt) / max(gsum / cnt, 1.0) else -1.0
      var near = 0
      val r = p.nearRadius; val icx = cx.toInt(); val icy = cy.toInt()
      for (yy in max(0, icy - r)..min(h - 1, icy + r)) for (xx in max(0, icx - r)..min(w - 1, icx + r)) {
        near = max(near, unB[yy * w + xx].toInt() and 0xFF)
      }
      blobs.add(Blob(view, cx, cy, area, peak, gsum / cnt, litPeak, unSum / cnt, min(circ, 1.0), region, instability, near.toDouble(), max(bw, bh) / 2.0, aspect))
    }
    listOf(mask, rmask, rLabels, rStats, rCents, labels, stats, cents).forEach { it.release() }
    return blobs to thr
  }

  /** How many connected pixels around the pixel [at] are at least [level]. Stops at [limit]; looks no further than about its side. */
  private fun ownRegion(raw: ByteArray, w: Int, h: Int, at: Int, level: Double, limit: Int): Int {
    val r = sqrt(limit.toDouble()).toInt() + 2
    val x0 = max(0, at % w - r); val x1 = min(w - 1, at % w + r)
    val y0 = max(0, at / w - r); val y1 = min(h - 1, at / w + r)
    val side = x1 - x0 + 1
    val seen = BooleanArray(side * (y1 - y0 + 1))
    val todo = IntArray(limit)
    todo[0] = at; seen[(at / w - y0) * side + at % w - x0] = true
    var n = 1; var next = 0
    while (next < n) {
      val o = todo[next++]
      for (y in max(y0, o / w - 1)..min(y1, o / w + 1)) for (x in max(x0, o % w - 1)..min(x1, o % w + 1)) {
        val s = (y - y0) * side + x - x0
        if (seen[s] || (raw[y * w + x].toInt() and 0xFF) < level) continue
        if (n >= limit) return limit
        seen[s] = true; todo[n++] = y * w + x
      }
    }
    return n
  }

  /** Length / width of the pixels of a blob, from their spread; 1/12 is the spread of a single pixel. */
  private fun aspectOf(n: Double, ix: Long, iy: Long, ixx: Long, iyy: Long, ixy: Long): Double {
    val a = ixx / n - (ix / n) * (ix / n) + 1.0 / 12
    val b = iyy / n - (iy / n) * (iy / n) + 1.0 / 12
    val c = ixy / n - (ix / n) * (iy / n)
    val mid = (a + b) / 2; val off = hypot((a - b) / 2, c)
    return sqrt((mid + off) / max(mid - off, 1.0 / 12))
  }

  /** ORB corners of one view and what they look like. [looks] is native memory: release it. */
  private class Corners(val points: Array<Point>, val looks: Mat)

  private fun cornersOf(img: Mat, p: Params): Corners {
    val keys = MatOfKeyPoint(); val everywhere = Mat(); val looks = Mat()
    val orb = ORB.create(p.orbFeatures)
    try {
      orb.detectAndCompute(img, everywhere, keys, looks)
      java.lang.ref.Reference.reachabilityFence(orb) // not freed as garbage while it still works
      return Corners(keys.toArray().map { it.pt }.toTypedArray(), looks)
    } finally {
      keys.release(); everywhere.release()
    }
  }

  private fun homographyToRef(ref: Mat, img: Mat, p: Params): DoubleArray? {
    val c1 = cornersOf(ref, p); val c2 = cornersOf(img, p)
    try {
      return matchToRef(c1, c2, p)
    } finally {
      c1.looks.release(); c2.looks.release()
    }
  }

  private fun matchToRef(ref: Corners, img: Corners, p: Params): DoubleArray? {
    val d1 = ref.looks; val d2 = img.looks
    if (d1.empty() || d2.empty() || ref.points.size < 10 || img.points.size < 10) return null
    val knn = ArrayList<MatOfDMatch>() // one Mat for each corner
    val mats = ArrayList<Mat>()
    try {
      val matcher = BFMatcher.create(Core.NORM_HAMMING)
      matcher.knnMatch(d2, d1, knn, 2)
      java.lang.ref.Reference.reachabilityFence(matcher) // not freed as garbage while it still works
      val good = ArrayList<DMatch>()
      for (mm in knn) {
        val arr = mm.toArray()
        if (arr.size >= 2 && arr[0].distance < p.matchRatio * arr[1].distance) good.add(arr[0])
      }
      if (good.size < p.minInliers) return null
      val src = MatOfPoint2f(*good.map { img.points[it.queryIdx] }.toTypedArray()).also { mats.add(it) }
      val dst = MatOfPoint2f(*good.map { ref.points[it.trainIdx] }.toTypedArray()).also { mats.add(it) }
      val inl = Mat().also { mats.add(it) }
      val H = Calib3d.findHomography(src, dst, Calib3d.RANSAC, 3.0, inl).also { mats.add(it) }
      if (H.empty() || Core.countNonZero(inl) < p.minInliers) return null
      val out = DoubleArray(9); H.get(0, 0, out)
      return out
    } finally {
      knn.forEach { it.release() }
      mats.forEach { it.release() }
    }
  }

  private fun mul3(a: DoubleArray, b: DoubleArray): DoubleArray {
    val o = DoubleArray(9)
    for (r in 0..2) for (c in 0..2) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
    return o
  }

  private fun mapPt(H: DoubleArray, x: Double, y: Double): Pair<Double, Double> {
    val X = H[0] * x + H[1] * y + H[2]
    val Y = H[3] * x + H[4] * y + H[5]
    val Z = H[6] * x + H[7] * y + H[8]
    return X / Z to Y / Z
  }

  private fun invert(H: DoubleArray): DoubleArray {
    val m = Mat(3, 3, CvType.CV_64F); m.put(0, 0, *H)
    val inv = m.inv()
    val out = DoubleArray(9); inv.get(0, 0, out)
    m.release(); inv.release()
    return out
  }

  private fun probe(th: ByteArray, w: Int, h: Int, x: Double, y: Double, r: Int): Double {
    val xi = x.roundToInt(); val yi = y.roundToInt()
    if (xi < 0 || yi < 0 || xi >= w || yi >= h) return -1.0
    var best = 0
    for (yy in max(0, yi - r)..min(h - 1, yi + r)) for (xx in max(0, xi - r)..min(w - 1, xi + r)) {
      best = max(best, th[yy * w + xx].toInt() and 0xFF)
    }
    return best.toDouble()
  }

  private fun median(v: List<Double>): Double {
    val s = v.sorted(); val n = s.size
    return if (n == 0) 0.0 else if (n % 2 == 1) s[n / 2] else (s[n / 2 - 1] + s[n / 2]) / 2
  }

  // ------------------------------------------------------------------ main

  /**
   * What one view gives by itself, whatever window it is part of. [weaker]: only for barrels, the glints from minPeakLook on
   * that lie in a dark disc, when the threshold is above that.
   */
  private class Seen(val tophat: ByteArray, val threshold: Double, val blobs: List<Blob>, val weaker: List<Blob>? = null)

  private fun see(i: Int, view: ViewPair, lit: Mat, unlit: Mat, p: Params): Seen {
    val w = lit.cols(); val h = lit.rows(); val s = p.workScale
    val unAl = alignPair(lit, unlit)
    val (th, raw) = torchResidual(lit, unAl, p.tophatKernel)
    // second torch-on frame: aligned to lit, dilated (tolerates 1-2 px shake), as bytes
    val lit2Max: ByteArray? = view.lit2?.let { l2 ->
      val m2 = lumaMat(l2, view.width, view.height, s)
      val al2 = alignPair(lit, m2)
      Imgproc.dilate(al2, al2, Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(5.0, 5.0)))
      val b = ByteArray(w * h); al2.get(0, 0, b)
      m2.release(); al2.release()
      b
    }
    val (blobs, thr) = detectBlobs(i, lit, unAl, th, raw, p, lit2Max)
    val thB = ByteArray(w * h); th.get(0, 0, thB)
    // The threshold is one for the whole picture, and a cloth with a strong pattern lifts it over the point of a lens (webcam on
    // a black and white check: threshold 200-206, its point 152-189). In its dark barrel that point is alone whatever lies
    // around the thing, so there it needs no more than any lens point needs.
    val weaker = if (p.barrelMax > 0 && thr > p.minPeakLook) {
      val litB = ByteArray(w * h); lit.get(0, 0, litB)
      inDark(BarrelView(litB, thB, w, h, detectBlobs(i, lit, unAl, th, raw, p, lit2Max, p.minPeakLook).first), p)
    } else null
    unAl.release(); th.release(); raw.release()
    return Seen(thB, thr, blobs, weaker)
  }

  /** Views are matched on contrast-equalised LIT frames: unlit frames can be black in a dark room. */
  private fun equalised(clahe: CLAHE, lit: Mat): Mat {
    val o = Mat(); clahe.apply(lit, o); Imgproc.GaussianBlur(o, o, Size(3.0, 3.0), 0.0)
    return o
  }

  /** View k -> view 0 for [n] views. [match] (a, b) = view b -> view a, null when they don't match. */
  private fun chain(n: Int, match: (Int, Int) -> DoubleArray?): List<DoubleArray?> {
    val Hs = ArrayList<DoubleArray?>()
    Hs.add(doubleArrayOf(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0))
    // chain consecutive views (they overlap far more than view k vs view 0), compose back to view 0;
    // if a link fails, match directly to view 0 so one bad pair doesn't drop the rest
    for (i in 1 until n) {
      var H: DoubleArray? = null
      val prev = Hs[i - 1]
      if (prev != null) match(i - 1, i)?.let { H = mul3(prev, it) }
      if (H == null) H = match(0, i)
      Hs.add(H)
    }
    return Hs
  }

  class Analysis(val tracks: List<Track>, val alignedViews: List<Int>, val scale: Double, val baseline: List<Pair<Double, Double>>, val ms: Long)

  /** [withBaseline]: also what a single bright frame would show. Room scans don't use it. */
  fun analyze(scan: Scan, p: Params = Params(), withBaseline: Boolean = true): Analysis {
    ensureOpenCv()
    val t0 = System.currentTimeMillis()
    val s = p.workScale
    val views = scan.views
    val lits = views.map { lumaMat(it.lit, it.width, it.height, s) }
    val unlits = views.map { lumaMat(it.unlit, it.width, it.height, s) }
    val w = lits[0].cols(); val h = lits[0].rows()

    val seen = views.indices.map { see(it, views[it], lits[it], unlits[it], p) }

    val clahe = Imgproc.createCLAHE(3.0, Size(8.0, 8.0))
    val al = lits.map { equalised(clahe, it) }
    val Hs = chain(views.size) { a, b -> homographyToRef(al[a], al[b], p) }
    al.forEach { it.release() }
    val (judged, aligned) = judge(seen, Hs, w, h, p)
    val tracks = if (p.barrelMax > 0) {
      val lit = lits.map { m -> ByteArray(w * h).also { m.get(0, 0, it) } }
      addBarrels(judged, seen.indices.map { BarrelView(lit[it], seen[it].tophat, w, h, seen[it].blobs, seen[it].weaker) }, Hs, p)
    } else judged

    val baseline = if (withBaseline) brightnessBaseline(lits[0], p) else emptyList()
    (lits + unlits).forEach { it.release() }
    return Analysis(tracks, aligned, s, baseline, System.currentTimeMillis() - t0)
  }

  /** From the blobs of each view to what the app may say about them. */
  private fun judge(views: List<Seen>, Hs: List<DoubleArray?>, w: Int, h: Int, p: Params): Pair<List<Track>, List<Int>> {
    val s = p.workScale
    val aligned = Hs.indices.filter { Hs[it] != null }

    for (i in aligned) for (b in views[i].blobs) {
      val (x0, y0) = mapPt(Hs[i]!!, b.x, b.y); b.x0 = x0; b.y0 = y0
    }

    val tracks = ArrayList<Track>()
    val pool = aligned.flatMap { views[it].blobs }.sortedByDescending { it.peak }
    for (b in pool) {
      var best: Track? = null; var bestD = p.trackRadius
      for (t in tracks) {
        if (b.view in t.seenViews) continue
        val d = hypot(b.x0 - t.x0, b.y0 - t.y0)
        if (d < bestD) { best = t; bestD = d }
      }
      val t = best ?: Track(tracks.size, b.x0, b.y0).also { tracks.add(it) }
      t.blobs.add(b); t.seenViews.add(b.view)
      val n = t.blobs.size
      t.x0 += (b.x0 - t.x0) / n; t.y0 += (b.y0 - t.y0) / n
    }

    val nAligned = max(1, aligned.size)
    val invs = aligned.associateWith { invert(Hs[it]!!) }
    val sq = s * s
    for (t in tracks) {
      var seen = 0
      var inView = 0 // views where the glint's position is inside the frame (edge glints aren't penalised)
      val probes = ArrayList<Double>()
      for (i in aligned) {
        val (x, y) = mapPt(invs[i]!!, t.x0, t.y0)
        val v = probe(views[i].tophat, w, h, x, y, p.probeRadius)
        probes.add(v)
        if (v < 0 && p.persistenceInFrame) continue
        inView++
        if (v >= p.probeThreshFrac * views[i].threshold) seen++
      }
      val persistence = seen.toDouble() / max(1, inView)
      val mx = t.blobs.map { it.x0 }.average(); val my = t.blobs.map { it.y0 }.average()
      val drift = if (t.blobs.size > 1) t.blobs.map { hypot(it.x0 - mx, it.y0 - my) }.average() else 0.0
      val gain = median(t.blobs.map { it.gain })
      val area = median(t.blobs.map { it.area.toDouble() })
      val circ = median(t.blobs.map { it.circularity })
      val unlitLevel = median(t.blobs.map { it.unlitMean })
      val region = median(t.blobs.map { it.region.toDouble() })
      val peak = median(t.blobs.map { it.peak })
      val sizeTerm = if (area <= 15) 1.0 else max(0.0, 1.0 - (area - 15) / 85)
      val isolation = region / max(area, 1.0)
      val unlitNear = median(t.blobs.map { it.unlitNear })
      val aspect = median(t.blobs.map { it.aspect })
      val instVals = t.blobs.map { it.instability }.filter { it >= 0 }
      val instability = if (instVals.isEmpty()) -1.0 else median(instVals)
      val shape = 0.5 * circ + 0.5 * sizeTerm
      val darkTerm = if (unlitLevel < 120) 1.0 else max(0.0, 1.0 - (unlitLevel - 120) / 100)
      val g = min(1.0, max(0.0, gain / p.gainNorm))
      val d = if (t.blobs.size >= 2) min(1.0, drift / p.driftNorm) else 0.5
      t.score = (p.wGain * g + p.wDrift * (1 - d) + p.wPersist * persistence + p.wShape * shape) * darkTerm
      t.features = mapOf(
        "torchGain" to round1(gain),
        "driftPx" to round1(drift / s),
        "persistence" to round1(persistence * 100) / 100,
        "viewsSeen" to seen,
        "viewsTotal" to inView,
        "areaPx" to round1(area / sq),
        "circularity" to round1(circ * 100) / 100,
        "unlitLevel" to round1(unlitLevel),
        "shape" to round1(shape * 100) / 100,
        "regionPx" to round1(region / sq),
        "peak" to round1(peak),
        "isolation" to round1(isolation),
        "instability" to round1(instability * 100) / 100,
      )
      t.reasons = listOf(
        "Brightens by ${gain.roundToInt()}/255 with the torch on",
        "Seen in $seen of $inView views",
        if (t.blobs.size == 1 && nAligned > 1) "Detected as a clear spot in one view only"
        else "Stayed within ${"%.1f".format(drift / s)} px on the object while you moved",
        if (shape > 0.7) "Small and round (${(area / sq).roundToInt()} px)" else "Large or irregular (${(area / sq).roundToInt()} px)",
      )
      t.dropped = when {
        region > p.maxRegion -> "Part of a larger shiny area (glossy surface, not a pinpoint)"
        isolation > p.maxIsolation && region > p.minLineRegion || p.maxAspect > 0 && aspect > p.maxAspect -> "Part of a bright line or edge (glossy edge highlight, not a pinpoint)"
        instability > p.maxInstability -> "Changes brightness on its own (a screen or flickering light, not a reflection)"
        darkTerm < 1 || unlitNear > p.maxUnlitNear -> "Bright even without the torch (a light or LED, not a reflection)"
        persistence < p.minPersistence -> "Appeared in too few views (glare from a shiny surface)"
        else -> null
      }
      t.band = when {
        t.dropped != null -> "ordinary"
        t.score >= p.bandLook && peak >= p.minPeakLook && aligned.size >= p.minAlignedViews && (inView >= p.minAlignedViews || !p.persistenceInFrame) &&
          area <= p.maxAreaLook -> "look_closer"
        t.score >= p.bandUncertain -> "uncertain"
        else -> "ordinary"
      }
    }
    val bandRank = mapOf("look_closer" to 0, "uncertain" to 1, "ordinary" to 2)
    tracks.sortWith(compareBy<Track>({ it.dropped != null }, { bandRank[it.band] ?: 3 }, { -it.score }))
    // merge overlapping tracks: keep the best-scoring one in each neighbourhood
    val kept = ArrayList<Track>()
    for (t in tracks) if (kept.none { hypot(t.x0 - it.x0, t.y0 - it.y0) < p.nmsRadius }) kept.add(t)
    tracks.clear(); tracks.addAll(kept)
    // crowding: a real lens is alone; a cluster of look-alike glints is a textured glossy surface
    val cands = tracks.filter { it.dropped == null } // after NMS: duplicates of one glint are not "a crowd"
    for (t in cands) {
      val crowd = cands.count { it !== t && hypot(it.x0 - t.x0, it.y0 - t.y0) < p.crowdRadius &&
        (!p.crowdSameView || it.seenViews.any { v -> v in t.seenViews }) }
      t.features = t.features + ("crowd" to crowd)
      if (crowd > p.maxCrowd && t.band != "ordinary") {
        // keycaps, sequins, glossy textures: many look-alike glints together are not a lens
        if (!p.crowdDrops) {
          t.band = "uncertain"
          t.score *= 0.9
          t.reasons = t.reasons + "One of ${crowd + 1} similar reflections close together"
          continue
        }
        t.band = "ordinary"
        t.dropped = "One of ${crowd + 1} similar reflections close together (e.g. keyboard, glossy texture)"
      }
    }
    tracks.sortWith(compareBy<Track>({ it.dropped != null }, { bandRank[it.band] ?: 3 }, { -it.score }))
    return tracks to aligned
  }

  // ------------------------------------------------------------------ a near lens in its barrel (object scans only)
  //
  // The twin of barrel_finds in tools/pipeline.py, which says why. No OpenCV in here, so it can be run on a computer.

  internal const val BARREL_WAYS = 16
  private val BARREL_INSIDE = doubleArrayOf(0.72, 0.8, 0.88)
  private val BARREL_AROUND = doubleArrayOf(1.1, 1.18)
  private const val BARREL_NEAR = 0.15
  private const val BARREL_STEP = 15.0
  private const val BARREL_SAME = 1.3
  private const val BARREL_MOVE = 3.0
  private val WAY_X = DoubleArray(BARREL_WAYS) { cos(it * 2 * PI / BARREL_WAYS) }
  private val WAY_Y = DoubleArray(BARREL_WAYS) { sin(it * 2 * PI / BARREL_WAYS) }

  internal class BarrelView(val lit: ByteArray, val tophat: ByteArray, val w: Int, val h: Int, val blobs: List<Blob>, val weaker: List<Blob>? = null) {
    /** Outside the picture it is dark. */
    fun at(x: Int, y: Int) = if (x < 0 || y < 0 || x >= w || y >= h) 0 else lit[y * w + x].toInt() and 0xFF
  }

  /** [x], [y]: its middle, work-scale coords in its own view. [point]: the glint in its middle, [px], [py] from the middle. */
  internal class Barrel(val view: Int, val x: Double, val y: Double, val r: Int) {
    var point: Blob? = null
    var px = 0.0
    var py = 0.0
  }

  /** The light in one direction from (cx, cy): how much darker it is inside a disc of radius r than around it, 0..1. */
  private fun darkerThere(v: BarrelView, cx: Double, cy: Double, r: Int, way: Int): Double {
    fun light(far: Double) = v.at(floor(cx + WAY_X[way] * far + 0.5).toInt(), floor(cy + WAY_Y[way] * far + 0.5).toInt())
    var inside = 0
    for (f in BARREL_INSIDE) inside = max(inside, light(f * r))
    var around = 0.0
    for (f in BARREL_AROUND) around += light(f * r)
    around /= BARREL_AROUND.size
    return if (around - inside >= BARREL_STEP) (around - inside) / max(around, 1.0) else 0.0
  }

  /** The blobs that have a dark round disc around them: a quick look, because a patterned cloth has 1000 of them in each view. */
  internal fun inDark(v: BarrelView, p: Params): List<Blob> = v.blobs.filter { q ->
    (p.barrelMin..p.barrelMax).any { r -> q.area <= p.barrelPoint * r * r && darkAround(v, q, r, p) }
  }

  private fun darkAround(v: BarrelView, q: Blob, r: Int, p: Params): Boolean {
    val far = max(1.5, BARREL_NEAR * r); val reach = far.toInt()
    for (dy in -reach..reach) for (dx in -reach..reach) {
      if (dx * dx + dy * dy > far * far) continue
      var misses = 0; var k = 0
      while (k < BARREL_WAYS && misses <= p.barrelMiss) if (darkerThere(v, q.x + dx, q.y + dy, r, k++) <= 1 - p.barrelDark) misses++
      if (misses <= p.barrelMiss) return true
    }
    return false
  }

  /** The dark round disc whose middle is within 0.3 radii of (x, y), the darkest one against its surroundings. */
  internal fun findBarrel(view: Int, v: BarrelView, x: Double, y: Double, p: Params): Barrel? {
    var best = 1 - p.barrelDark
    var found: Barrel? = null
    val darker = DoubleArray(BARREL_WAYS)
    for (r in p.barrelMin..p.barrelMax) {
      val reach = (0.3 * r).toInt()
      for (dy in -reach..reach) for (dx in -reach..reach) {
        if (dx * dx + dy * dy > 0.09 * r * r) continue
        val cx = x + dx; val cy = y + dy
        var misses = 0 // directions that are no better than the best disc so far: with too many of them this one can't be
        var k = 0
        while (k < BARREL_WAYS && misses <= p.barrelMiss) {
          darker[k] = darkerThere(v, cx, cy, r, k)
          if (darker[k] <= best) misses++
          k++
        }
        if (misses > p.barrelMiss) continue
        best = darker.sortedArray()[p.barrelMiss]
        found = Barrel(view, cx, cy, r)
      }
    }
    return found
  }

  /** The brightest small peak of light in the middle of a barrel, if there is one: sets b.point. */
  private fun pointIn(b: Barrel, v: BarrelView, p: Params) {
    val far = max(1.5, p.barrelMiddle * b.r)
    var best = -1
    for (y in max(1, ceil(b.y - far).toInt())..min(v.h - 2, floor(b.y + far).toInt())) {
      for (x in max(1, ceil(b.x - far).toInt())..min(v.w - 2, floor(b.x + far).toInt())) {
        val light = v.at(x, y)
        if (hypot(x - b.x, y - b.y) > far || light <= best || (v.tophat[y * v.w + x].toInt() and 0xFF) < p.minPeakLook) continue
        var top = 0
        for (yy in y - 1..y + 1) for (xx in x - 1..x + 1) top = max(top, v.at(xx, yy))
        if (light < top) continue
        // the glint that it belongs to: the lens's point and a shine on the glass are often one blob
        val of = v.blobs.filter { hypot(it.x - x, it.y - y) <= it.half + 1 }.minByOrNull { hypot(it.x - x, it.y - y) }
        if (of != null && of.area <= p.barrelPoint * b.r * b.r) {
          best = light; b.point = of; b.px = x - b.x; b.py = y - b.y
        }
      }
    }
  }

  /** All barrels of one view that have a glint in them, with or without one in the middle. */
  internal fun barrelsIn(view: Int, v: BarrelView, p: Params): List<Barrel> {
    val found = ArrayList<Barrel>()
    for (q in v.blobs.sortedByDescending { it.peak }) {
      if (q.peak < p.minPeakLook || found.any { hypot(q.x - it.x, q.y - it.y) < it.r }) continue
      val b = findBarrel(view, v, q.x, q.y, p) ?: continue
      pointIn(b, v, p)
      found.add(b)
    }
    return found
  }

  /** Barrels that keep a point in their middle: one list for each, a barrel per view. */
  internal fun barrelFinds(views: List<BarrelView>, Hs: List<DoubleArray?>, p: Params): List<List<Barrel>> {
    val aligned = Hs.indices.filter { Hs[it] != null }
    val rows = ArrayList<ArrayList<Barrel>>()
    for (i in aligned) for (b in barrelsIn(i, views[i], p)) {
      var best: ArrayList<Barrel>? = null; var bestD = 1.0
      for (row in rows) {
        val a = row.last()
        if (a.view == i || max(a.r, b.r) > BARREL_SAME * min(a.r, b.r)) continue
        // against what is behind it a near thing moves far from view to view, so not by trackRadius
        val (x, y) = mapPt(Hs[i]!!, b.x, b.y); val (u, v) = mapPt(Hs[a.view]!!, a.x, a.y)
        val d = hypot(x - u, y - v) / (BARREL_MOVE * a.r * (i - a.view))
        if (d < bestD) { best = row; bestD = d }
      }
      if (best == null) rows.add(arrayListOf(b)) else best.add(b)
    }
    val need = max(p.barrelViews, aligned.size - 1)
    return rows.filter { row -> row.count { it.point != null } >= need }
  }

  /** A barrel with a point in its middle as a track. null = the point is a light of its own. */
  private fun barrelTrack(id: Int, row: List<Barrel>, Hs: List<DoubleArray?>, p: Params): Track? {
    val s = p.workScale; val sq = s * s
    val withPoint = row.filter { it.point != null }
    val pts = withPoint.map { it.point!! }
    val gain = median(pts.map { it.gain }); val area = median(pts.map { it.area.toDouble() }); val circ = median(pts.map { it.circularity })
    val peak = median(pts.map { it.peak }); val region = median(pts.map { it.region.toDouble() })
    val unlitLevel = median(pts.map { it.unlitMean }); val unlitNear = median(pts.map { it.unlitNear })
    val inst = pts.map { it.instability }.filter { it >= 0 }
    val instability = if (inst.isEmpty()) -1.0 else median(inst)
    if (instability > p.maxInstability || unlitLevel >= 120 || unlitNear > p.maxUnlitNear) return null
    // how far the point moves in its barrel, not on what is behind it
    val mx = withPoint.map { it.px }.average(); val my = withPoint.map { it.py }.average()
    val drift = withPoint.map { hypot(it.px - mx, it.py - my) }.average()
    val total = Hs.count { it != null }
    val sizeTerm = if (area <= 15) 1.0 else max(0.0, 1.0 - (area - 15) / 85)
    val shape = 0.5 * circ + 0.5 * sizeTerm
    val persistence = pts.size.toDouble() / total
    val (x0, y0) = mapPt(Hs[row[0].view]!!, row[0].x, row[0].y) // where it is in view 0, not a mean: it moves far from view to view
    val t = Track(id, x0, y0)
    t.blobs.addAll(pts); t.seenViews.addAll(withPoint.map { it.view })
    t.score = p.wGain * min(1.0, max(0.0, gain / p.gainNorm)) + p.wDrift * (1 - min(1.0, drift / p.driftNorm)) + p.wPersist * persistence + p.wShape * shape
    t.features = mapOf(
      "torchGain" to round1(gain),
      "driftPx" to round1(drift / s),
      "persistence" to round1(persistence * 100) / 100,
      "viewsSeen" to pts.size,
      "viewsTotal" to total,
      "areaPx" to round1(area / sq),
      "circularity" to round1(circ * 100) / 100,
      "unlitLevel" to round1(unlitLevel),
      "shape" to round1(shape * 100) / 100,
      "regionPx" to round1(region / sq),
      "peak" to round1(peak),
      "isolation" to round1(region / max(area, 1.0)),
      "instability" to round1(instability * 100) / 100,
      "crowd" to 0,
      "barrelPx" to round1(median(row.map { it.r.toDouble() }) / s),
    )
    t.reasons = listOf(
      "Brightens by ${gain.roundToInt()}/255 with the torch on",
      "Seen in ${pts.size} of $total views",
      "Stays in the middle of a dark round disc while you move, as the point in a lens does",
      if (shape > 0.7) "Small and round (${(area / sq).roundToInt()} px)" else "Large or irregular (${(area / sq).roundToInt()} px)",
    )
    t.band = when {
      t.score >= p.bandLook && peak >= p.minPeakLook && area <= p.maxAreaLook -> "look_closer"
      t.score >= p.bandUncertain -> "uncertain"
      else -> "ordinary"
    }
    return t
  }

  /** Adds the near lenses that [judge] took for a part of their housing. What it already calls "look closer" stays as it is. */
  internal fun addBarrels(judged: List<Track>, views: List<BarrelView>, Hs: List<DoubleArray?>, p: Params): List<Track> {
    var rows = barrelFinds(views, Hs, p)
    if (rows.isEmpty() && views.any { it.weaker != null }) {
      rows = barrelFinds(views.map { v -> v.weaker?.let { BarrelView(v.lit, v.tophat, v.w, v.h, it) } ?: v }, Hs, p)
    }
    if (rows.isEmpty() || rows.size > p.maxCrowd + 1) return judged // many alike: rivets, a grille, a keyboard
    var tracks = judged
    for (row in rows) {
      val at = row.associateBy { it.view }
      fun inside(t: Track) = 2 * t.blobs.count { b -> at[b.view]?.let { hypot(b.x - it.x, b.y - it.y) < it.r } == true } > t.blobs.size
      val mine = tracks.filter { inside(it) }
      if (mine.any { it.band == "look_closer" }) continue
      val new = barrelTrack(1 + (tracks.maxOfOrNull { it.id } ?: -1), row, Hs, p) ?: continue
      if (new.band != "ordinary") tracks = tracks.filter { !inside(it) } + new
    }
    val bandRank = mapOf("look_closer" to 0, "uncertain" to 1, "ordinary" to 2)
    return tracks.sortedWith(compareBy<Track>({ it.dropped != null }, { bandRank[it.band] ?: 3 }, { -it.score }))
  }

  // ------------------------------------------------------------------ a room: each view once

  /** ORB corners kept on the Java heap, so nobody has to release them. */
  internal class KeptCorners(val points: Array<Point>, val rows: Int, val cols: Int, val type: Int, val looks: ByteArray)

  internal class KeptView(val w: Int, val h: Int, val tophat: ByteArray, val threshold: Double, val blobs: List<Blob>, val corners: KeptCorners)

  /** What was worked out for the views of one sweep, by their number in the sweep. For one thread at a time. */
  class RoomCache {
    internal val views = HashMap<Int, KeptView>()
    /** (a, b) = view b -> view a. A null value: they were tried and don't match. */
    internal val pairs = HashMap<Pair<Int, Int>, DoubleArray?>()

    fun dropBefore(view: Int) {
      views.keys.removeAll { it < view }
      pairs.keys.removeAll { it.first < view }
    }
  }

  private fun keep(v: ViewPair, p: Params): KeptView {
    val lit = lumaMat(v.lit, v.width, v.height, p.workScale)
    val unlit = lumaMat(v.unlit, v.width, v.height, p.workScale)
    try {
      val seen = see(0, v, lit, unlit, p)
      val al = equalised(Imgproc.createCLAHE(3.0, Size(8.0, 8.0)), lit)
      val c = try { cornersOf(al, p) } finally { al.release() }
      val d = c.looks
      try {
        val bytes = ByteArray(d.rows() * d.cols())
        if (bytes.isNotEmpty()) d.get(0, 0, bytes)
        return KeptView(lit.cols(), lit.rows(), seen.tophat, seen.threshold, seen.blobs, KeptCorners(c.points, d.rows(), d.cols(), d.type(), bytes))
      } finally {
        d.release()
      }
    } finally {
      lit.release(); unlit.release()
    }
  }

  private fun unpack(c: KeptCorners): Corners {
    if (c.looks.isEmpty()) return Corners(c.points, Mat())
    val m = Mat(c.rows, c.cols, c.type)
    m.put(0, 0, c.looks)
    return Corners(c.points, m)
  }

  /**
   * The same answer as [analyze] for a window of a room sweep, but every view and every pair is worked out once and kept in
   * [cache] for the next window. [first] = the number of the first view in the sweep. RoomProcessor.parity compares the two.
   */
  fun analyzeRoom(views: List<ViewPair>, first: Int, cache: RoomCache, p: Params): Analysis {
    ensureOpenCv()
    val t0 = System.currentTimeMillis()
    val kept = views.mapIndexed { k, v -> cache.views.getOrPut(first + k) { keep(v, p) } }
    // copies: a blob says which view of the window it is in, and where it lies in the first one
    val seen = kept.mapIndexed { k, v ->
      Seen(v.tophat, v.threshold, v.blobs.map { b ->
        Blob(k, b.x, b.y, b.area, b.peak, b.gain, b.litPeak, b.unlitMean, b.circularity, b.region, b.instability, b.unlitNear, b.half, b.aspect)
      })
    }
    val Hs = chain(views.size) { a, b ->
      val key = (first + a) to (first + b)
      if (key !in cache.pairs) {
        val c1 = unpack(kept[a].corners); val c2 = unpack(kept[b].corners)
        cache.pairs[key] = try { matchToRef(c1, c2, p) } finally { c1.looks.release(); c2.looks.release() }
      }
      cache.pairs[key]
    }
    val (tracks, aligned) = judge(seen, Hs, kept[0].w, kept[0].h, p)
    return Analysis(tracks, aligned, p.workScale, emptyList(), System.currentTimeMillis() - t0)
  }

  /** What a single torch-on frame shows: the brightest small spots, no physics checks. */
  private fun brightnessBaseline(lit: Mat, p: Params, maxSpots: Int = 10): List<Pair<Double, Double>> {
    val th = Mat()
    Imgproc.morphologyEx(lit, th, Imgproc.MORPH_TOPHAT,
      Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, Size(p.tophatKernel.toDouble(), p.tophatKernel.toDouble())))
    val (m, sd) = meanStd(th)
    val thr = max(p.diffThreshMin, m + p.diffThreshK * sd)
    val mask = Mat(); Core.compare(th, Scalar(thr), mask, Core.CMP_GE)
    val labels = Mat(); val stats = Mat(); val cents = Mat()
    val n = Imgproc.connectedComponentsWithStats(mask, labels, stats, cents, 8, CvType.CV_32S)
    val spots = ArrayList<Triple<Double, Double, Double>>()
    for (i in 1 until n) {
      if (stats.get(i, Imgproc.CC_STAT_AREA)[0] > p.maxArea) continue
      val x = cents.get(i, 0)[0]; val y = cents.get(i, 1)[0]
      val roi = th.submat(
        stats.get(i, Imgproc.CC_STAT_TOP)[0].toInt(), (stats.get(i, Imgproc.CC_STAT_TOP)[0] + stats.get(i, Imgproc.CC_STAT_HEIGHT)[0]).toInt(),
        stats.get(i, Imgproc.CC_STAT_LEFT)[0].toInt(), (stats.get(i, Imgproc.CC_STAT_LEFT)[0] + stats.get(i, Imgproc.CC_STAT_WIDTH)[0]).toInt(),
      )
      spots.add(Triple(x, y, Core.minMaxLoc(roi).maxVal))
    }
    listOf(th, mask, labels, stats, cents).forEach { it.release() }
    return spots.sortedByDescending { it.third }.take(maxSpots).map { it.first to it.second }
  }

  private fun round1(v: Double) = (v * 10).roundToInt() / 10.0

  // ------------------------------------------------------------------ result for JS

  private fun dataUri(jpeg: ByteArray) = "data:image/jpeg;base64," + Base64.encodeToString(jpeg, Base64.NO_WRAP)

  /** Where the point (cx, cy) lands inside the crop that [crop] makes (crops clamp at the frame edges). */
  fun cropOffset(w: Int, h: Int, cx: Int, cy: Int, half: Int): Pair<Int, Int> {
    var x0 = (cx - half).coerceIn(0, max(0, w - 2 * half)); var y0 = (cy - half).coerceIn(0, max(0, h - 2 * half))
    x0 = x0 and 1.inv(); y0 = y0 and 1.inv()
    return (cx - x0) to (cy - y0)
  }

  fun crop(nv21: ByteArray, w: Int, h: Int, cx: Int, cy: Int, half: Int): String {
    var x0 = (cx - half).coerceIn(0, max(0, w - 2 * half)); var y0 = (cy - half).coerceIn(0, max(0, h - 2 * half))
    x0 = x0 and 1.inv(); y0 = y0 and 1.inv() // YuvImage needs even offsets
    val r = Rect(x0, y0, min(w, x0 + 2 * half), min(h, y0 + 2 * half))
    return dataUri(YuvUtil.jpeg(nv21, w, h, 90, r))
  }

  fun toJs(scan: Scan, a: Analysis, maxSpots: Int = 8): Map<String, Any?> {
    val v0 = scan.views[0]
    val s = a.scale
    val spots = a.tracks.take(maxSpots).map { t ->
      val x = (t.x0 / s).roundToInt(); val y = (t.y0 / s).roundToInt()
      mapOf(
        "id" to t.id, "x" to x, "y" to y,
        "score" to (t.score * 1000).roundToInt() / 1000.0,
        "band" to t.band, "dropped" to t.dropped, "reasons" to t.reasons, "features" to t.features,
        "cropLit" to if (t.dropped == null) crop(v0.lit, v0.width, v0.height, x, y, 120) else null,
        "cropUnlit" to if (t.dropped == null) crop(v0.unlit, v0.width, v0.height, x, y, 120) else null,
      )
    }
    return mapOf(
      "scanId" to scan.id,
      "width" to v0.width, "height" to v0.height,
      "views" to scan.views.size,
      "alignedViews" to a.alignedViews.size,
      "enoughViews" to (a.alignedViews.size >= Params().minAlignedViews),
      "analysisMs" to a.ms,
      "overview" to dataUri(YuvUtil.jpeg(v0.lit, v0.width, v0.height, 70)),
      "overviewUnlit" to dataUri(YuvUtil.jpeg(v0.unlit, v0.width, v0.height, 70)),
      "spots" to spots,
      "flaggedCount" to a.tracks.count { it.band == "look_closer" },
      "uncertainCount" to a.tracks.count { it.band == "uncertain" },
      "ignoredCount" to a.tracks.count { it.dropped != null },
      "baseline" to a.baseline.map { mapOf("x" to (it.first / s).roundToInt(), "y" to (it.second / s).roundToInt()) },
    )
  }
}
