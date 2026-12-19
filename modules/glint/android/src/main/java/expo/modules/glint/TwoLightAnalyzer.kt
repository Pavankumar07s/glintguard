package expo.modules.glint

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDouble
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Two-light analysis of the finished cycles (docs/TWO_LIGHT.md §6 stages A-C; the Review corrections win).
 * On-device port of tools/twolight.py `analyze` (keep the two in step; P is identical). Pure analysis:
 * in = the valid cycles' step means (TlCycle, lin×4), out = the analysis part of TwoLightCompleteEvent
 * (ok/reason, sceneLift, farLift, spots, glows, overview). Spots carry raw measures; src/lib/twolight.ts decides.
 *
 * A  same-light registration (N_c→N_0, F_c→F_0; darks take the N shift), then the N̄↔F̄ offset only when it
 *    agrees with the gyro (per review 5)
 * B  D̄ = max(D̄1, D̄2) (per review 23); Rn, Rf = max(0, light − dilate3(D̄)); top-hats; candidates on th_n;
 *    glows on th_d (per review 4)
 * C  per candidate: nearSum, farLocal, farStrip along the phone's long axis (per review 1), g from the ring,
 *    q, per-cycle q, area, crowd, dark, clipping, cv
 */
object TwoLightAnalyzer {

  data class P(
    val tophatK: Int = 11, val dilateDark: Int = 3, val minPeak: Double = 6.0, val kSigma: Double = 6.0,
    val nms: Int = 6, val maxCand: Int = 12, val win: Int = 5, val farSearch: Int = 2, val annIn: Int = 6, val annOut: Int = 12,
    val stripLen: Int = 24, val stripHalfWidth: Int = 2,            // (per review 1)
    val gMin: Double = 0.3, val gMax: Double = 1.5, val maxShiftAcross: Double = 12.0,
    val minResp: Double = 0.15, val gyroAgreePx: Double = 1.5,     // (per review 5)
    val glowPeak: Double = 15.0, val glowMaxArea: Int = 60,        // (per review 4)
    val cropHalf: Int = 32,
    /** Below this gyro angle a rejected N̄↔F̄ phase shift becomes 0; above it the test fails with `moved`. */
    val gyroZeroDeg: Double = 0.3,
    val maxGlows: Int = 6, val glowWin: Int = 15, val crowdRadius: Double = 30.0, val areaHalf: Int = 7,
    /** (per review 2) farLift < 0.35·sceneLift: a thumb or palm over the far band. */
    val coveredFrac: Double = 0.35,
    val minCycles: Int = 3,
    /** N̄ gamma-luma ≥ 250 in linear units: 244.6 through the 2.2 LUT, 250 with the echoed linear tonemap. */
    val clipLin: Double = 244.6,
    val log: Boolean = true,
  )

  private class Reg(val c: TlCycle, val n: Mat, val f: Mat, val d1: Mat, val d2: Mat)

  fun analyze(cycles: List<TlCycle>, w: Int, h: Int, sensorOrientation: Int, p: P = P()): Map<String, Any?> {
    GlintPipeline.ensureOpenCv()
    val out = LinkedHashMap<String, Any?>()
    out["ok"] = true; out["spots"] = emptyList<Any>(); out["glows"] = emptyList<Any>(); out["regCycles"] = 0
    if (cycles.isEmpty()) { out["ok"] = false; out["reason"] = "timing"; return out }
    val alongX = ((sensorOrientation % 180) + 180) % 180 == 90 // both bands lie on the phone's long axis
    val mats = ArrayList<Mat>() // released at the end
    fun keep(m: Mat): Mat { mats.add(m); return m }
    try {
      // ---- A.2 same-light registration only (per review 5)
      val ref = cycles[0]
      val refN = keep(lin(ref.near, w, h)); val refF = keep(lin(ref.far, w, h))
      val regs = ArrayList<Reg>()
      val shifts = JSONArray()
      for (c in cycles) {
        val n = if (c === ref) refN else keep(lin(c.near, w, h))
        val f = if (c === ref) refF else keep(lin(c.far, w, h))
        val sn = if (c === ref) doubleArrayOf(0.0, 0.0, 1.0) else register(refN, n)
        val sf = if (c === ref) doubleArrayOf(0.0, 0.0, 1.0) else register(refF, f)
        val ok = listOf(sn, sf).all { it[2] >= p.minResp && hypot(it[0], it[1]) <= p.maxShiftAcross }
        shifts.put(JSONObject().put("c", c.index).put("n", JSONArray(listOf(r2(sn[0]), r2(sn[1]))))
          .put("f", JSONArray(listOf(r2(sf[0]), r2(sf[1])))).put("resp", r3(min(sn[2], sf[2]))).put("ok", ok))
        if (!ok) continue
        regs.add(Reg(c, keep(shift(n, sn[0], sn[1])), keep(shift(f, sf[0], sf[1])),
          keep(shift(keep(lin(c.dark1, w, h)), sn[0], sn[1])), keep(shift(keep(lin(c.dark2, w, h)), sn[0], sn[1]))))
      }
      out["regCycles"] = regs.size
      val info = JSONObject().put("cycles", cycles.size).put("regCycles", regs.size).put("shifts", shifts)
      if (regs.size < p.minCycles) {
        out["ok"] = false; out["reason"] = "moved"
        log(p, "analyze", info.put("reason", "moved"))
        return out
      }
      val nm = keep(meanOf(regs.map { it.n })); val fm0 = keep(meanOf(regs.map { it.f }))
      val d1m = keep(meanOf(regs.map { it.d1 })); val d2m = keep(meanOf(regs.map { it.d2 }))

      // ---- A.3 the N̄↔F̄ offset: phase correlation only when it agrees with the gyro (per review 5)
      val ph = register(nm, fm0)
      val gx = ref.gyroShiftPx.getOrElse(0) { 0f }.toDouble(); val gy = ref.gyroShiftPx.getOrElse(1) { 0f }.toDouble()
      val off: DoubleArray
      val src: String
      if (ph[2] >= p.minResp && hypot(ph[0] - gx, ph[1] - gy) <= p.gyroAgreePx) { off = doubleArrayOf(ph[0], ph[1]); src = "phase" }
      else if (ref.gyroDeg <= p.gyroZeroDeg) { off = doubleArrayOf(0.0, 0.0); src = "zero" }
      else {
        out["ok"] = false; out["reason"] = "moved"
        log(p, "analyze", info.put("reason", "moved").put("phase", JSONArray(listOf(r2(ph[0]), r2(ph[1]))))
          .put("resp", r3(ph[2])).put("gyroShiftPx", JSONArray(listOf(r2(gx), r2(gy)))).put("gyroDeg", r3(ref.gyroDeg)))
        return out
      }
      info.put("offset", JSONArray(listOf(r2(off[0]), r2(off[1])))).put("offsetSource", src)
        .put("phase", JSONArray(listOf(r2(ph[0]), r2(ph[1])))).put("resp", r3(ph[2]))
        .put("gyroShiftPx", JSONArray(listOf(r2(gx), r2(gy))))
      val fm = keep(shift(fm0, off[0], off[1]))
      val fc = regs.map { keep(shift(it.f, off[0], off[1])) }

      // ---- B.0 the brighter of the two dark steps (per review 23); lifts against their average
      val dm = keep(Mat()); Core.max(d1m, d2m, dm)
      val dLift = keep(Mat()); Core.addWeighted(d1m, 0.5, d2m, 0.5, 0.0, dLift)
      val scene = centralMeanDiff(nm, dLift, w, h)
      val farl = centralMeanDiff(fm, dLift, w, h)
      out["sceneLift"] = r3(scene); out["farLift"] = r3(farl)
      out["offset"] = listOf(r2(off[0]), r2(off[1])); out["offsetSource"] = src
      info.put("sceneLift", r3(scene)).put("farLift", r3(farl))
      if (farl < p.coveredFrac * scene) {
        out["ok"] = false; out["reason"] = "covered"
        log(p, "analyze", info.put("reason", "covered"))
        return out
      }

      // ---- B.1-B.2 residuals and top-hats on the means, and per cycle (qCycles, cv)
      val (rn, rf) = residuals(nm, fm, dm, p).also { keep(it.first); keep(it.second) }
      val thn = keep(tophat(rn, p.tophatK)); val thf = keep(tophat(rf, p.tophatK)); val thd = keep(tophat(dm, p.tophatK))
      val sn = keep(box(thn, p.win)).floats(); val sf = keep(box(thf, p.win)).floats(); val sd = keep(box(thd, p.win)).floats()
      val thnA = thn.floats(); val thdA = thd.floats(); val rnA = rn.floats(); val rfA = rf.floats(); val nmA = nm.floats()
      val per = ArrayList<Pair<FloatArray, FloatArray>>()
      for ((i, r) in regs.withIndex()) {
        val dmax = Mat(); Core.max(r.d1, r.d2, dmax)
        val (a, b) = residuals(r.n, fc[i], dmax, p)
        val ta = tophat(a, p.tophatK); val tb = tophat(b, p.tophatK)
        val ba = box(ta, p.win); val bb = box(tb, p.win)
        per.add(ba.floats() to bb.floats())
        listOf(dmax, a, b, ta, tb, ba, bb).forEach { it.release() }
      }

      // ---- B.3 candidates
      val ms = MatOfDouble(); val sdv = MatOfDouble()
      Core.meanStdDev(thn, ms, sdv)
      val thr = max(p.minPeak, ms.toArray()[0] + p.kSigma * sdv.toArray()[0])
      val allMax = maxima(thn, thnA, w, h, thr, p.nms)
      val cands = allMax.take(p.maxCand)

      // g fallback: the global median ratio over the central 50%
      val mrn = median(central(rnA, w, h)); val mrf = median(central(rfA, w, h))
      val gGlobal = if (mrn >= 1.0) mrf / mrn else if (scene > 0.05) farl / scene else 0.0
      val ring = ringOffsets(p)

      val (uw, uh) = uprightSize(w, h, sensorOrientation)
      val nUp = rotate(nmA, w, h, sensorOrientation); val fUp = rotate(fm.floats(), w, h, sensorOrientation)
      val dUp = rotate(dm.floats(), w, h, sensorOrientation)
      val spots = ArrayList<Map<String, Any?>>()
      for ((i, cand) in cands.withIndex()) {
        val (x, y, peak) = cand
        val nearSum = sn[y * w + x].toDouble()
        val farLocal = winMax(sf, w, h, x, y, p.farSearch, p.farSearch)
        val (farStrip, stripShift) = stripSearch(sf, w, h, x, y, alongX, p)
        val farSum = max(farLocal, farStrip)
        // the strip (plus the 5×5 window) runs out of the frame along the long axis: a highlight that moved under
        // the far light may have moved out of view, so a low q here can't tell a lens from rounded gloss
        val (pos, span) = if (alongX) x to w else y to h
        val edgeClipped = pos - p.stripLen - p.win / 2 < 0 || pos + p.stripLen + p.win / 2 >= span
        val mn = ringMedian(rnA, w, h, x, y, ring)
        val gRaw = if (mn >= 1.0) ringMedian(rfA, w, h, x, y, ring) / mn else gGlobal
        val g = gRaw.coerceIn(p.gMin, p.gMax)
        val q = if (nearSum > 0) farSum / (g * nearSum) else 99.0
        val qc = ArrayList<Double>(); val ns = ArrayList<Double>()
        for ((psn, psf) in per) {
          val nc = psn[y * w + x].toDouble()
          val fcS = max(winMax(psf, w, h, x, y, p.farSearch, p.farSearch), stripSearch(psf, w, h, x, y, alongX, p).first)
          ns.add(nc); qc.add(if (nc > 1e-6) fcS / (g * nc) else 99.0)
        }
        val meanNs = ns.average()
        val cv = if (meanNs > 0) sqrt(ns.sumOf { (it - meanNs) * (it - meanNs) } / ns.size) / meanNs else 9.99
        val area = floodArea(thnA, w, h, x, y, 0.5 * peak, p.areaHalf)
        val crowd = allMax.count { (ox, oy, op) -> !(ox == x && oy == y) && hypot((ox - x).toDouble(), (oy - y).toDouble()) <= p.crowdRadius && op >= 0.5 * peak }
        val darkPeak = winMax(thdA, w, h, x, y, p.win / 2, p.win / 2)
        val clipped = winMax(nmA, w, h, x, y, p.win / 2, p.win / 2) >= p.clipLin
        val (ux, uy) = upright(x, y, w, h, sensorOrientation)
        val (cn, cf) = pairCrop(nUp, fUp, uw, uh, ux, uy, p.cropHalf)
        val s = linkedMapOf<String, Any?>(
          "id" to i + 1, "x" to r4(ux.toDouble() / uw), "y" to r4(uy.toDouble() / uh), "wx" to x, "wy" to y,
          "nearSum" to r2(nearSum), "nearPeak" to r2(peak), "farSum" to r2(farSum), "farLocal" to r2(farLocal),
          "farStrip" to r2(farStrip), "stripShiftPx" to stripShift, "g" to r3(g), "gRaw" to r3(gRaw), "q" to r4(q),
          "qCycles" to qc.map { r4(it) }, "areaPx" to area, "crowd" to crowd, "darkSum" to r2(sd[y * w + x].toDouble()),
          "darkPeak" to r2(darkPeak), "clipped" to clipped, "cv" to r3(cv), "edgeClipped" to edgeClipped,
          "cropNear" to cn, "cropFar" to cf,
        )
        spots.add(s)
        log(p, "spot", JSONObject().put("i", i + 1).put("x", s["x"]).put("y", s["y"]).put("wx", x).put("wy", y)
          .put("nearSum", s["nearSum"]).put("nearPeak", s["nearPeak"]).put("farSum", s["farSum"]).put("farLocal", s["farLocal"])
          .put("farStrip", s["farStrip"]).put("stripShiftPx", stripShift).put("g", s["g"]).put("gRaw", s["gRaw"]).put("q", s["q"])
          .put("qc", JSONArray(qc.map { r4(it) })).put("area", area).put("crowd", crowd).put("darkSum", s["darkSum"])
          .put("darkPeak", s["darkPeak"]).put("clip", clipped).put("cv", s["cv"]).put("edge", edgeClipped))
      }
      out["spots"] = spots

      // ---- B.4 glows on the dark frame (per review 4)
      val glows = ArrayList<Map<String, Any?>>()
      for ((x, y, peak) in maxima(thd, thdA, w, h, p.glowPeak, p.nms)) {
        val area = floodArea(thdA, w, h, x, y, 0.5 * peak, p.glowWin)
        if (area > p.glowMaxArea) continue
        val (ux, uy) = upright(x, y, w, h, sensorOrientation)
        glows.add(linkedMapOf("id" to glows.size + 1, "x" to r4(ux.toDouble() / uw), "y" to r4(uy.toDouble() / uh),
          "wx" to x, "wy" to y, "peak" to r2(peak), "areaPx" to area, "cropDark" to singleCrop(dUp, uw, uh, ux, uy, p.cropHalf)))
        if (glows.size >= p.maxGlows) break
      }
      out["glows"] = glows

      // ---- overview: upright, un-mirrored N̄, scaled by its p99
      out["overview"] = overview(nUp, uw, uh)
      out["overviewW"] = uw; out["overviewH"] = uh
      log(p, "analyze", info.put("candidates", allMax.size).put("thr", r2(thr)).put("spots", spots.size).put("glows", glows.size)
        .put("gGlobal", r3(gGlobal)))
      return out
    } finally {
      mats.forEach { it.release() }
    }
  }

  // ------------------------------------------------------------------ images

  /** lin×4 ShortArray -> CV_32F linear luma (0..255). */
  private fun lin(a: ShortArray, w: Int, h: Int): Mat {
    val f = FloatArray(w * h) { a[it] / 4f }
    val m = Mat(h, w, CvType.CV_32F)
    m.put(0, 0, f)
    return m
  }

  private fun Mat.floats(): FloatArray { val a = FloatArray(rows() * cols()); get(0, 0, a); return a }

  private fun meanOf(ms: List<Mat>): Mat {
    val acc = Mat.zeros(ms[0].size(), CvType.CV_32F)
    for (m in ms) Core.add(acc, m, acc)
    Core.multiply(acc, Scalar(1.0 / ms.size), acc)
    return acc
  }

  /** Shift that moves img onto ref, and the phase-correlation response (as pipeline.py align_pair). */
  private fun register(ref: Mat, img: Mat): DoubleArray {
    fun norm(src: Mat): Mat {
      val f = Mat(); Imgproc.GaussianBlur(src, f, Size(0.0, 0.0), 2.0)
      val m = MatOfDouble(); val s = MatOfDouble(); Core.meanStdDev(f, m, s)
      Core.subtract(f, Scalar(m.toArray()[0]), f)
      Core.divide(f, Scalar(s.toArray()[0] + 1e-6), f)
      return f
    }
    val a = norm(ref); val b = norm(img)
    val win = Mat(); Imgproc.createHanningWindow(win, a.size(), CvType.CV_32F)
    val resp = DoubleArray(1)
    val sh = Imgproc.phaseCorrelate(b, a, win, resp)
    a.release(); b.release(); win.release()
    return doubleArrayOf(sh.x, sh.y, resp[0])
  }

  private fun shift(img: Mat, dx: Double, dy: Double): Mat {
    if (dx == 0.0 && dy == 0.0) return img.clone()
    val m = Mat(2, 3, CvType.CV_64F); m.put(0, 0, 1.0, 0.0, dx, 0.0, 1.0, dy)
    val out = Mat()
    Imgproc.warpAffine(img, out, m, img.size(), Imgproc.INTER_LINEAR, Core.BORDER_REPLICATE)
    m.release()
    return out
  }

  private fun tophat(x: Mat, k: Int): Mat {
    val out = Mat()
    val se = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, Size(k.toDouble(), k.toDouble()))
    Imgproc.morphologyEx(x, out, Imgproc.MORPH_TOPHAT, se)
    se.release()
    return out
  }

  private fun box(x: Mat, k: Int): Mat {
    val out = Mat()
    Imgproc.boxFilter(x, out, -1, Size(k.toDouble(), k.toDouble()), Point(-1.0, -1.0), false)
    return out
  }

  /** Rn, Rf = max(0, light − dilate3(dark)): shake can't create edge residue, and errors go the safe way. */
  private fun residuals(n: Mat, f: Mat, d: Mat, p: P): Pair<Mat, Mat> {
    val dd = Mat()
    val se = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(p.dilateDark.toDouble(), p.dilateDark.toDouble()))
    Imgproc.dilate(d, dd, se)
    val rn = Mat(); Core.subtract(n, dd, rn); Core.max(rn, Scalar(0.0), rn)
    val rf = Mat(); Core.subtract(f, dd, rf); Core.max(rf, Scalar(0.0), rf)
    dd.release(); se.release()
    return rn to rf
  }

  private fun centralMeanDiff(a: Mat, b: Mat, w: Int, h: Int): Double {
    val r = Rect(w / 4, h / 4, 3 * w / 4 - w / 4, 3 * h / 4 - h / 4)
    val sa = a.submat(r); val sb = b.submat(r)
    val d = Mat(); Core.subtract(sa, sb, d)
    val m = Core.mean(d).`val`[0]
    d.release(); sa.release(); sb.release()
    return m
  }

  private fun central(a: FloatArray, w: Int, h: Int): FloatArray {
    val x0 = w / 4; val x1 = 3 * w / 4; val y0 = h / 4; val y1 = 3 * h / 4
    val out = FloatArray((x1 - x0) * (y1 - y0))
    var k = 0
    for (y in y0 until y1) for (x in x0 until x1) out[k++] = a[y * w + x]
    return out
  }

  /** numpy.median: the middle value, or the mean of the two middle values. */
  private fun median(v: FloatArray): Double {
    if (v.isEmpty()) return 0.0
    val s = v.copyOf(); s.sort()
    val n = s.size
    return if (n % 2 == 1) s[n / 2].toDouble() else (s[n / 2 - 1].toDouble() + s[n / 2].toDouble()) / 2.0
  }

  // ------------------------------------------------------------------ measures

  /** Local maxima ≥ thr (equal to their (2·nms+1)² dilation), greedy NMS radius nms, strongest first; ties row-major. */
  private fun maxima(img: Mat, a: FloatArray, w: Int, h: Int, thr: Double, nms: Int): List<Triple<Int, Int, Double>> {
    val dil = Mat()
    val se = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size((2 * nms + 1).toDouble(), (2 * nms + 1).toDouble()))
    Imgproc.dilate(img, dil, se)
    val d = dil.floats(); dil.release(); se.release()
    val raw = ArrayList<Triple<Int, Int, Double>>()
    for (y in 0 until h) for (x in 0 until w) {
      val v = a[y * w + x]
      if (v >= d[y * w + x] && v >= thr) raw.add(Triple(x, y, v.toDouble()))
    }
    raw.sortWith(compareBy<Triple<Int, Int, Double>>({ -it.third }, { it.second }, { it.first }))
    val kept = ArrayList<Triple<Int, Int, Double>>()
    val rr = nms * nms
    for (c in raw) {
      if (kept.all { (kx, ky, _) -> (c.first - kx) * (c.first - kx) + (c.second - ky) * (c.second - ky) > rr }) kept.add(c)
    }
    return kept
  }

  private fun winMax(a: FloatArray, w: Int, h: Int, x: Int, y: Int, rx: Int, ry: Int): Double {
    var m = Float.NEGATIVE_INFINITY
    for (yy in max(0, y - ry)..min(h - 1, y + ry)) for (xx in max(0, x - rx)..min(w - 1, x + rx)) m = max(m, a[yy * w + xx])
    return m.toDouble()
  }

  /** (per review 1) max 5×5 far sum along the phone's long axis (±stripLen), ±stripHalfWidth across, and its shift. */
  private fun stripSearch(sf: FloatArray, w: Int, h: Int, x: Int, y: Int, alongX: Boolean, p: P): Pair<Double, Int> {
    var best = -1.0; var bestS = 0
    for (s in -p.stripLen..p.stripLen) for (a in -p.stripHalfWidth..p.stripHalfWidth) {
      val xx = if (alongX) x + s else x + a
      val yy = if (alongX) y + a else y + s
      if (xx in 0 until w && yy in 0 until h) {
        val v = sf[yy * w + xx].toDouble()
        if (v > best) { best = v; bestS = s }
      }
    }
    return max(best, 0.0) to bestS
  }

  private fun ringOffsets(p: P): List<Pair<Int, Int>> {
    val out = ArrayList<Pair<Int, Int>>()
    for (dy in -p.annOut..p.annOut) for (dx in -p.annOut..p.annOut) {
      val d2 = dx * dx + dy * dy
      if (d2 >= p.annIn * p.annIn && d2 <= p.annOut * p.annOut) out.add(dx to dy)
    }
    return out
  }

  private fun ringMedian(a: FloatArray, w: Int, h: Int, x: Int, y: Int, ring: List<Pair<Int, Int>>): Double {
    val v = ArrayList<Float>(ring.size)
    for ((dx, dy) in ring) {
      val xx = x + dx; val yy = y + dy
      if (xx in 0 until w && yy in 0 until h) v.add(a[yy * w + xx])
    }
    return median(v.toFloatArray())
  }

  /** 8-connected pixels ≥ thr containing (x, y), inside the (2·half+1)² window. */
  private fun floodArea(a: FloatArray, w: Int, h: Int, x: Int, y: Int, thr: Double, half: Int): Int {
    if (a[y * w + x] < thr) return 0
    val x0 = max(0, x - half); val x1 = min(w - 1, x + half); val y0 = max(0, y - half); val y1 = min(h - 1, y + half)
    val ww = x1 - x0 + 1
    val seen = BooleanArray(ww * (y1 - y0 + 1))
    val stack = ArrayDeque<Int>()
    seen[(y - y0) * ww + (x - x0)] = true; stack.addLast(y * w + x)
    var n = 1
    while (stack.isNotEmpty()) {
      val i = stack.removeLast(); val cx = i % w; val cy = i / w
      for (ny in cy - 1..cy + 1) for (nx in cx - 1..cx + 1) {
        if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue
        val k = (ny - y0) * ww + (nx - x0)
        if (!seen[k] && a[ny * w + nx] >= thr) { seen[k] = true; n++; stack.addLast(ny * w + nx) }
      }
    }
    return n
  }

  // ------------------------------------------------------------------ upright crops (true view: rotated, never mirrored)

  private fun uprightSize(w: Int, h: Int, orient: Int): Pair<Int, Int> =
    if (((orient % 180) + 180) % 180 == 90) h to w else w to h

  /** Work (x, y) -> upright pixel: rotate clockwise by the sensor orientation (tools/twolight.py upright). */
  private fun upright(x: Int, y: Int, w: Int, h: Int, orient: Int): Pair<Int, Int> = when (((orient % 360) + 360) % 360) {
    90 -> (h - 1 - y) to x
    180 -> (w - 1 - x) to (h - 1 - y)
    270 -> y to (w - 1 - x)
    else -> x to y
  }

  private fun rotate(a: FloatArray, w: Int, h: Int, orient: Int): FloatArray {
    val (uw, _) = uprightSize(w, h, orient)
    val out = FloatArray(a.size)
    for (y in 0 until h) for (x in 0 until w) {
      val (ux, uy) = upright(x, y, w, h, orient)
      out[uy * uw + ux] = a[y * w + x]
    }
    return out
  }

  /** A (2·half)² window around (cx, cy), moved inside the image at the edges. */
  private fun window(a: FloatArray, w: Int, h: Int, cx: Int, cy: Int, half: Int): Triple<FloatArray, Int, Int> {
    val cw = min(2 * half, w); val ch = min(2 * half, h)
    val x0 = (cx - half).coerceIn(0, w - cw); val y0 = (cy - half).coerceIn(0, h - ch)
    val out = FloatArray(cw * ch)
    for (y in 0 until ch) for (x in 0 until cw) out[y * cw + x] = a[(y0 + y) * w + x0 + x]
    return Triple(out, cw, ch)
  }

  /** NEAR and FAR crops gamma-encoded with one shared scale, so the FAR crop is never auto-brightened. */
  private fun pairCrop(n: FloatArray, f: FloatArray, w: Int, h: Int, cx: Int, cy: Int, half: Int): Pair<String, String> {
    val (cn, cw, ch) = window(n, w, h, cx, cy, half)
    val (cf, _, _) = window(f, w, h, cx, cy, half)
    val top = max(cn.max(), cf.max()).toDouble().coerceAtLeast(1e-3)
    return jpeg(cn, cw, ch, top, 90) to jpeg(cf, cw, ch, top, 90)
  }

  private fun singleCrop(d: FloatArray, w: Int, h: Int, cx: Int, cy: Int, half: Int): String {
    val (c, cw, ch) = window(d, w, h, cx, cy, half)
    return jpeg(c, cw, ch, c.max().toDouble().coerceAtLeast(1e-3), 90)
  }

  private fun overview(n: FloatArray, w: Int, h: Int): String {
    val sample = FloatArray((n.size + 3) / 4) { n[min(n.size - 1, it * 4)] }
    sample.sort()
    val p99 = sample[floor(0.99 * (sample.size - 1)).toInt()].toDouble().coerceAtLeast(1e-3)
    return jpeg(n, w, h, p99, 85)
  }

  /** Linear values / top, gamma 1/2.2, as grey JPEG (neutral chroma) through YuvUtil.jpeg. */
  private fun jpeg(a: FloatArray, w: Int, h: Int, top: Double, quality: Int): String {
    val ew = w and 1.inv(); val eh = h and 1.inv()
    val nv21 = ByteArray(ew * eh * 3 / 2) { 128.toByte() }
    for (y in 0 until eh) for (x in 0 until ew) {
      val v = (a[y * w + x] / top).coerceIn(0.0, 1.0)
      nv21[y * ew + x] = (255.0 * v.pow(1.0 / 2.2)).roundToInt().toByte()
    }
    return "data:image/jpeg;base64," + Base64.encodeToString(YuvUtil.jpeg(nv21, ew, eh, quality), Base64.NO_WRAP)
  }

  // ------------------------------------------------------------------ misc

  private fun log(p: P, event: String, o: JSONObject) { if (p.log) GlintCamera.twoLightLog(event, o.toString()) }
  private fun r2(v: Double) = (v * 100).roundToInt() / 100.0
  private fun r3(v: Double) = (v * 1000).roundToInt() / 1000.0
  private fun r4(v: Double) = if (v.isFinite() && abs(v) < 1e5) (v * 10000).roundToInt() / 10000.0 else 99.0
}
