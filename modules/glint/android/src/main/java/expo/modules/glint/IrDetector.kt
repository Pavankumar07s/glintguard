package expo.modules.glint

import android.media.Image
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Live infrared-LED finder for the Infrared screen.
 *
 * Night-vision cameras light the room with 850/940 nm LEDs. Phone sensors (front ones especially)
 * see them as small, sharp points that are purple or white, often in a ring of several. This
 * looks for exactly that in each preview frame:
 *  - small: a bright core much brighter than a ring around it (not a lamp, window or screen)
 *  - tint: purple or white (Cb and Cr both near/above neutral), not a red/green/blue indicator LED
 *  - steady: seen in most of the last frames before it is shown, so noise never flashes a ring
 * It only points; the user still looks. Positions are normalised to the UPRIGHT preview (0..1).
 */
class IrDetector {
  /** [n] is a stable display number; [misses] > 0 means it was not seen in the latest frames (fade it). */
  data class Mark(val id: Int, val n: Int, val x: Double, val y: Double, val r: Double, val strength: Int, val tint: String,
                  val cluster: Int, val misses: Int)

  /** One raw detection of the latest frame (upright, normalised, mirrored for the front camera, tint-filtered).
   *  The Lights-off test uses these instead of the held marks, because the hold would blur its timing. */
  data class Det(val x: Double, val y: Double, val strength: Int, val strong: Boolean, val white: Boolean)

  private class Track(var id: Int, var x: Double, var y: Double, var r: Double, var strength: Int, var tint: String) {
    var hits = 1
    var misses = 0
    var age = 1
    var shown = false
    var n = 0
  }

  private val tracks = ArrayList<Track>()
  private var nextId = 1
  private var nextNumber = 1
  private var pool = IntArray(0)
  private var pw = 0
  private var ph = 0

  /** Mean brightness of the last frame (0..255): IR spotting only works well in the dark. */
  var sceneMean = 0.0; private set

  /** Raw detections of the last process() call (docs/DARK_TRIGGER.md §4.2). */
  var lastDets: List<Det> = emptyList(); private set

  /**
   * [y] is the sensor-orientation luma plane (w x h). Returns the confirmed marks, upright.
   * [image] is still open (used to sample chroma at candidate points only).
   */
  fun process(y: ByteArray, w: Int, h: Int, image: Image, sensorOrientation: Int, mirror: Boolean): List<Mark> {
    // 1) 4x4 max-pool: keeps a 2-3 px LED at full brightness while cutting work 16x
    val s = POOL
    val nw = w / s; val nh = h / s
    if (pool.size != nw * nh) pool = IntArray(nw * nh)
    pw = nw; ph = nh
    var sum = 0L
    for (by in 0 until nh) {
      val y0 = by * s
      for (bx in 0 until nw) {
        val x0 = bx * s
        var m = 0
        for (dy in 0 until s) {
          val row = (y0 + dy) * w + x0
          for (dx in 0 until s) { val v = y[row + dx].toInt() and 0xFF; if (v > m) m = v }
        }
        pool[by * nw + bx] = m
        sum += m
      }
    }
    sceneMean = sum.toDouble() / (nw * nh)

    // 2) candidates: local maxima, bright, much brighter than a ring 3-5 cells out, and small
    val cands = ArrayList<IntArray>() // bx, by, peak, area, ring
    for (by in RING_OUT until nh - RING_OUT) for (bx in RING_OUT until nw - RING_OUT) {
      val p = pool[by * nw + bx]
      if (p < WEAK_PEAK) continue
      var isMax = true
      loop@ for (dy in -1..1) for (dx in -1..1) {
        if (dx == 0 && dy == 0) continue
        val q = pool[(by + dy) * nw + bx + dx]
        if (q > p || (q == p && (dy < 0 || (dy == 0 && dx < 0)))) { isMax = false; break@loop }
      }
      if (!isMax) continue
      val ring = ringMedian(bx, by)
      if (p - ring < WEAK_CONTRAST) continue
      val half = (p + ring) / 2
      var area = 0
      for (dy in -2..2) for (dx in -2..2) if (pool[(by + dy) * nw + bx + dx] >= half) area++
      if (area > MAX_AREA) continue // bigger than a point source
      val strong = if (p >= MIN_PEAK && p - ring >= MIN_CONTRAST) 1 else 0
      cands.add(intArrayOf(bx, by, p, area, ring, strong))
    }
    cands.sortByDescending { it[2] - it[4] }
    val top = cands.take(MAX_CANDIDATES)

    // 3) tint at each candidate from the chroma planes (sensor coordinates)
    val dets = ArrayList<Triple<DoubleArray, Int, String>>() // [xn, yn, rn, strong], strength, tint
    for (c in top) {
      val sx = c[0] * s + s / 2; val sy = c[1] * s + s / 2
      val tint = tintAt(image, sx, sy) ?: continue
      // upright, normalised
      val (ux, uy, uw, uh) = upright(sx.toDouble(), sy.toDouble(), w, h, sensorOrientation)
      val xn = if (mirror) 1.0 - ux / uw else ux / uw
      val yn = uy / uh
      val rn = (sqrt(c[3].toDouble()) * s * 1.6 + 10) / uw
      dets.add(Triple(doubleArrayOf(xn, yn, rn, c[5].toDouble()), c[2] - c[4], tint))
    }
    lastDets = dets.map { Det(it.first[0], it.first[1], it.second, it.first[3] >= 0.5, it.third == "white") }

    // 4) track across frames (the user pans, so match generously)
    for (t in tracks) { t.age++ }
    val used = BooleanArray(dets.size)
    for (t in tracks.sortedByDescending { it.hits }) {
      var best = -1; var bd = MATCH_RADIUS
      for ((i, d) in dets.withIndex()) {
        if (used[i]) continue
        if (d.first[3] < 0.5 && !t.shown) continue // weak glows only keep a confirmed ring alive (hysteresis)
        val dist = hypot(d.first[0] - t.x, d.first[1] - t.y)
        if (dist < bd) { bd = dist; best = i }
      }
      if (best >= 0) {
        used[best] = true
        val d = dets[best]
        // smooth the ring so it glides instead of jittering
        t.x += SMOOTH * (d.first[0] - t.x); t.y += SMOOTH * (d.first[1] - t.y); t.r += SMOOTH * (d.first[2] - t.r)
        t.strength = d.second; t.tint = d.third
        t.hits = min(t.hits + 1, 20); t.misses = 0
      } else {
        t.misses++
        t.hits = max(0, t.hits - 1)
      }
    }
    // a confirmed ring is held (fading) for about a second, so a missed frame never makes it blink
    tracks.removeAll { it.misses > (if (it.shown) HOLD_MISSES else MAX_MISSES) }
    for ((i, d) in dets.withIndex()) if (!used[i] && d.first[3] >= 0.5 && tracks.size < MAX_TRACKS) {
      tracks.add(Track(nextId++, d.first[0], d.first[1], d.first[2], d.second, d.third))
    }

    // 5) confirmed = seen in most recent frames; keep showing briefly through a missed frame
    val out = ArrayList<Mark>()
    for (t in tracks) {
      if (!t.shown && t.hits >= CONFIRM_HITS) { t.shown = true; t.n = nextNumber++ }
      if (t.shown) out.add(Mark(t.id, t.n, t.x, t.y, t.r, t.strength, t.tint, 0, t.misses))
    }
    // IR illuminators are often a ring of LEDs: count neighbours as a confidence cue
    return out.map { m ->
      m.copy(cluster = out.count { o -> o.id != m.id && hypot(o.x - m.x, o.y - m.y) < CLUSTER_RADIUS })
    }.sortedBy { it.n }.take(MAX_SHOWN)
  }

  fun reset() { tracks.clear(); nextNumber = 1; lastDets = emptyList() }

  private fun ringMedian(bx: Int, by: Int): Int {
    val vals = IntArray(RING_SAMPLES.size / 2)
    var k = 0
    var i = 0
    while (i < RING_SAMPLES.size) {
      vals[k++] = pool[(by + RING_SAMPLES[i + 1]) * pw + bx + RING_SAMPLES[i]]
      i += 2
    }
    vals.sort()
    return vals[vals.size / 2]
  }

  /** "purple", "white", or null for a coloured indicator LED (red / green / blue / amber). */
  private fun tintAt(img: Image, sx: Int, sy: Int): String? {
    val pu = img.planes[1]; val pv = img.planes[2]
    val cx = sx / 2; val cy = sy / 2
    var su = 0; var sv = 0; var n = 0
    // sample a small ring around the (often clipped, so colourless) core
    for (d in intArrayOf(-2, 0, 2)) for (e in intArrayOf(-2, 0, 2)) {
      val x = (cx + d).coerceIn(0, img.width / 2 - 1)
      val y = (cy + e).coerceIn(0, img.height / 2 - 1)
      su += pu.buffer.get(y * pu.rowStride + x * pu.pixelStride).toInt() and 0xFF
      sv += pv.buffer.get(y * pv.rowStride + x * pv.pixelStride).toInt() and 0xFF
      n++
    }
    val u = su / n - 128 // Cb: + blue
    val v = sv / n - 128 // Cr: + red
    return when {
      u >= -6 && v >= -6 && (u >= 6 || v >= 6) && u + v >= 14 -> "purple"
      kotlin.math.abs(u) <= 10 && kotlin.math.abs(v) <= 10 -> "white"
      else -> null
    }
  }

  private data class Up(val x: Double, val y: Double, val w: Double, val h: Double)

  /** Sensor (x, y) -> upright portrait pixel, same rotation as YuvUtil.rotateNv21. */
  private fun upright(x: Double, y: Double, w: Int, h: Int, deg: Int): Up = when ((deg % 360 + 360) % 360) {
    90 -> Up(h - 1 - y, x, h.toDouble(), w.toDouble())
    180 -> Up(w - 1 - x, h - 1 - y, w.toDouble(), h.toDouble())
    270 -> Up(y, w - 1 - x, h.toDouble(), w.toDouble())
    else -> Up(x, y, w.toDouble(), h.toDouble())
  }

  companion object {
    const val POOL = 4
    const val MIN_PEAK = 150
    const val MIN_CONTRAST = 70
    const val MAX_AREA = 6 // pooled cells at >= half height (about 24x24 px max)
    const val RING_OUT = 5
    const val MAX_CANDIDATES = 12
    const val MAX_TRACKS = 24
    const val MAX_SHOWN = 6
    const val MATCH_RADIUS = 0.07
    const val MAX_MISSES = 4
    /** ~1.2 s at ~10 analyses/s */
    const val HOLD_MISSES = 12
    const val WEAK_PEAK = 115
    const val WEAK_CONTRAST = 45
    const val SMOOTH = 0.45
    const val CONFIRM_HITS = 3
    const val CLUSTER_RADIUS = 0.06
    /** (dx, dy) cells on a ring 4 out: background level around a candidate. */
    private val RING_SAMPLES = intArrayOf(
      -4, 0, 4, 0, 0, -4, 0, 4, -3, -3, 3, -3, -3, 3, 3, 3,
      -4, -2, 4, -2, -4, 2, 4, 2, -2, -4, 2, -4, -2, 4, 2, 4,
    )
  }
}
