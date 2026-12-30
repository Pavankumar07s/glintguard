package expo.modules.glint

import android.media.Image
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Live infrared-LED finder for the Infrared screen.
 *
 * Night-vision cameras light the room with 850/940 nm LEDs. The colour filters of a phone's sensor hardly tell red, green and
 * blue apart there, and the white balance then lifts red and blue: an infrared light is purple. A strong or near one clips to
 * white in the middle, and in a dark room, where the camera turns its gain up, it blooms into a wide disc. Its edge stays
 * purple. So this looks, in each preview frame, for:
 *  - a light: much brighter than a ring around it, whose distance grows with the light. A purple one may be wide, a white one
 *    must be a point: a lamp, a window or a screen is neither
 *  - tint: of the pixels that did not clip, compared with the surroundings (in a room lit by a violet screen everything is
 *    violet). Purple, white, or the colour of an indicator LED, which is dropped
 *  - seen in several of the last looks before it is shown: noise never flashes a ring, a light that pulses still gets one
 * It only points; the user still looks. Positions are normalised to the UPRIGHT preview (0..1).
 */
class IrDetector {
  /**
   * [n] is a stable display number; [misses] > 0 means it was not seen in the latest frames (fade it). [tint] is what most of the
   * looks at it said: "purple", or "white" for a point that is very bright and shows no purple edge (a reflection, a white LED).
   */
  data class Mark(val id: Int, val n: Int, val x: Double, val y: Double, val r: Double, val strength: Int, val tint: String,
                  val cluster: Int, val misses: Int)

  /** One raw detection of the latest frame (upright, normalised, mirrored for the front camera, tint-filtered).
   *  The Lights-off test uses these instead of the held marks, because the hold would blur its timing. */
  data class Det(val x: Double, val y: Double, val strength: Int, val strong: Boolean, val white: Boolean)

  /** A light in the pooled picture: its middle (cells), peak, cells at half height, the longer side of its box, the level around it. */
  private class Blob(val cx: Double, val cy: Double, val peak: Int, val area: Int, val side: Int, val bg: Int,
                     val x0: Int, val y0: Int, val x1: Int, val y1: Int) {
    val contrast get() = peak - bg
  }

  private class Found(val x: Double, val y: Double, val r: Double, val strength: Int, val strong: Boolean, val purple: Boolean,
                      val peak: Int, val px: Int, val u: Int, val v: Int) {
    /** May a ring begin with it? A faint light is one far away, so a point: a wide faint patch of purple is a reflection. */
    val starts get() = strong || purple && px <= FAINT_SIDE * POOL
  }

  private class Track(val id: Int, d: Found) {
    var x = d.x; var y = d.y; var r = d.r
    var last = d
    var misses = 0
    /** the last looks, newest in bit 0: was it seen, and was it purple */
    var seen = 1
    var purple = if (d.purple) 1 else 0
    var shown = false
    var n = 0
    fun looks(k: Int) = Integer.bitCount(seen and ((1 shl k) - 1))
    /** by the looks that saw it: the edge of a light is a few pixels, and one look can miss its colour */
    val isPurple get() = Integer.bitCount(purple and VOTE) * 2 >= max(1, Integer.bitCount(seen and VOTE))
  }

  private val tracks = ArrayList<Track>()
  private var nextId = 1
  private var nextNumber = 1
  private var pool = IntArray(0)
  /** 0 = free, 1 = part of something too wide, 2 = part of a light that was found */
  private var taken = ByteArray(0)
  private var stamp = IntArray(0)
  private var stampNo = 0
  private var stack = IntArray(0)
  private var pw = 0
  private var ph = 0

  /** Mean brightness of the last frame (0..255): IR spotting only works well in the dark. */
  var sceneMean = 0.0; private set

  /** Raw detections of the last process() call (docs/DARK_TRIGGER.md §4.2). */
  var lastDets: List<Det> = emptyList(); private set

  private var lastFound: List<Found> = emptyList()
  private var refusedWide = 0
  private var refusedColour = 0

  /**
   * [y] is the sensor-orientation luma plane (w x h). Returns the confirmed marks, upright.
   * [image] is still open (used to sample chroma around candidates only).
   */
  fun process(y: ByteArray, w: Int, h: Int, image: Image, sensorOrientation: Int, mirror: Boolean): List<Mark> {
    poolMax(y, w, h)

    // 1) lights, and their tint from the chroma planes (sensor coordinates)
    refusedWide = 0; refusedColour = 0
    val chroma = Chroma(image)
    val found = ArrayList<Found>()
    for (b in blobs()) {
      val c = chroma.around(b, y, w, h)
      val purple = isPurple(c)
      if (!purple) {
        if (b.area > POINT_AREA) { refusedWide++; continue } // a lamp, a window, a screen
        if (abs(c.u) > WHITE_TINT || abs(c.v) > WHITE_TINT) { refusedColour++; continue } // an indicator LED
      } else if (b.side > POINT_SIDE && !roundish(b)) { refusedWide++; continue }
      val sx = (b.cx + 0.5) * POOL; val sy = (b.cy + 0.5) * POOL
      val (ux, uy, uw, uh) = upright(sx, sy, w, h, sensorOrientation)
      found.add(Found(if (mirror) 1.0 - ux / uw else ux / uw, uy / uh, (sqrt(b.area.toDouble()) * POOL * 1.6 + 10) / uw,
        b.contrast, b.peak >= MIN_PEAK && b.contrast >= MIN_CONTRAST, purple, b.peak, b.side * POOL, c.u, c.v))
    }
    // purple first: many reflections must not push the one light out of the lists
    found.sortWith(compareByDescending<Found> { it.purple }.thenByDescending { it.strength })
    while (found.size > MAX_CANDIDATES) found.removeAt(found.size - 1)
    lastFound = found
    lastDets = found.map { Det(it.x, it.y, it.strength, it.strong, !it.purple) }

    follow(found)

    // 2) confirmed = seen in enough of the last looks; keep showing briefly through missed ones
    val out = ArrayList<Mark>()
    for (t in tracks) {
      val purple = t.isPurple
      val needs = if (!purple) CONFIRM_WHITE else if (t.last.strong) CONFIRM_PURPLE else CONFIRM_FAINT
      if (!t.shown && t.looks(CONFIRM_OF) >= needs && (purple || glaring(t.last))) {
        t.shown = true; t.n = nextNumber++
      }
      if (t.shown) out.add(Mark(t.id, t.n, t.x, t.y, t.r, t.last.strength, if (purple) "purple" else "white", 0, t.misses))
    }
    // IR illuminators are often a ring of LEDs: count neighbours as a confidence cue
    return out.map { m ->
      m.copy(cluster = out.count { o -> o.id != m.id && hypot(o.x - m.x, o.y - m.y) < CLUSTER_RADIUS })
    }.sortedWith(compareByDescending<Mark> { it.tint == "purple" }.thenBy { it.n }).take(MAX_SHOWN)
  }

  fun reset() { tracks.clear(); nextNumber = 1; lastDets = emptyList(); lastFound = emptyList() }

  /** For the log (tag GLINT_IR), JSON without the outer braces: the level, what the last look found, and the marks. No pictures. */
  fun note(): String {
    fun p(v: Double) = Math.round(v * 1000) / 1000.0
    val raw = lastFound.take(6).joinToString(",") {
      "{\"x\":${p(it.x)},\"y\":${p(it.y)},\"px\":${it.px},\"peak\":${it.peak},\"s\":${it.strength},\"cb\":${it.u},\"cr\":${it.v},\"t\":\"${if (it.purple) "purple" else "white"}\"}"
    }
    val marks = tracks.filter { it.shown }.take(MAX_SHOWN).joinToString(",") {
      "{\"n\":${it.n},\"x\":${p(it.x)},\"y\":${p(it.y)},\"px\":${it.last.px},\"s\":${it.last.strength},\"t\":\"${if (it.isPurple) "purple" else "white"}\",\"seen\":${it.looks(10)},\"miss\":${it.misses}}"
    }
    return "\"mean\":${Math.round(sceneMean)},\"wide\":$refusedWide,\"colour\":$refusedColour,\"found\":${lastFound.size},\"raw\":[$raw],\"marks\":[$marks]"
  }

  // ------------------------------------------------------------------ lights

  /** 4x4 max-pool: keeps a 2-3 px LED at full brightness while cutting work 16x. */
  private fun poolMax(y: ByteArray, w: Int, h: Int) {
    val s = POOL
    val nw = w / s; val nh = h / s
    if (pool.size != nw * nh) {
      pool = IntArray(nw * nh); taken = ByteArray(nw * nh); stamp = IntArray(nw * nh); stack = IntArray(nw * nh); stampNo = 0
    }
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
  }

  /** Everything that stands out from its surroundings and is not wider than [MAX_SIDE], brightest first. */
  private fun blobs(): List<Blob> {
    val seeds = ArrayList<Int>()
    for (by in EDGE until ph - EDGE) for (bx in EDGE until pw - EDGE) {
      val i = by * pw + bx
      val p = pool[i]
      if (p < WEAK_PEAK) continue
      // the first cell of a flat top stands for all of it
      if (pool[i - pw - 1] >= p || pool[i - pw] >= p || pool[i - pw + 1] >= p || pool[i - 1] >= p) continue
      if (pool[i + 1] > p || pool[i + pw - 1] > p || pool[i + pw] > p || pool[i + pw + 1] > p) continue
      seeds.add(i)
    }
    seeds.sortByDescending { pool[it] }
    taken.fill(0)
    val out = ArrayList<Blob>()
    var fills = 0
    for (i in seeds) {
      if (out.size >= MAX_BLOBS || fills >= MAX_FILLS) break
      if (taken[i] == FOUND) continue
      val p = pool[i]
      for (k in RINGS.indices) {
        if (k > 0 && taken[i] == WIDE) break // part of a lamp or a screen: only a point on it can still be a light
        val bg = ringMedian(i % pw, i / pw, RINGS[k])
        if (bg < 0 || p - bg < WEAK_CONTRAST) continue // still inside it: look further out
        fills++
        val b = fill(i, p, bg, SIDES[k])
        if (b != null) { out.add(b); break }
        if (hitFound) break // the skirt of a light that was found already
      }
    }
    return out
  }

  private var hitFound = false

  /** The cells at half height that hang together with [seed]; null when they are wider than [maxSide] or belong to another light. */
  private fun fill(seed: Int, p: Int, bg: Int, maxSide: Int): Blob? {
    val half = (p + bg) / 2
    stampNo++
    hitFound = false
    var n = 0; var top = 0
    var x0 = pw; var x1 = -1; var y0 = ph; var y1 = -1
    var sw = 0.0; var sx = 0.0; var sy = 0.0
    var wide = false
    stack[top++] = seed; stamp[seed] = stampNo
    while (top > 0) {
      val i = stack[--top]
      if (taken[i] == FOUND) { hitFound = true; return null }
      val x = i % pw; val y = i / pw
      n++
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
      if (max(x1 - x0, y1 - y0) >= maxSide) { wide = true; break }
      val k = (pool[i] - half + 1).toDouble()
      sw += k; sx += k * x; sy += k * y
      for (dy in -1..1) for (dx in -1..1) {
        val nx = x + dx; val ny = y + dy
        if (nx < 0 || ny < 0 || nx >= pw || ny >= ph) continue
        val j = ny * pw + nx
        if (stamp[j] != stampNo && pool[j] >= half) { stamp[j] = stampNo; stack[top++] = j }
      }
    }
    if (wide) {
      if (maxSide == MAX_SIDE) { mark(x0, y0, x1, y1, WIDE); refusedWide++ }
      return null
    }
    mark(x0, y0, x1, y1, FOUND)
    return Blob(sx / sw, sy / sw, p, n, max(x1 - x0, y1 - y0) + 1, bg, x0, y0, x1, y1)
  }

  private fun mark(x0: Int, y0: Int, x1: Int, y1: Int, as_: Byte) {
    for (y in y0..y1) for (x in x0..x1) { val i = y * pw + x; if (stamp[i] == stampNo) taken[i] = as_ }
  }

  /** The level on a ring [r] cells out; -1 when most of it is outside the picture. */
  private fun ringMedian(bx: Int, by: Int, r: Int): Int {
    var k = 0
    for (a in 0 until 16) {
      val x = bx + Math.round(RING_X[a] * r); val y = by + Math.round(RING_Y[a] * r)
      if (x < 0 || y < 0 || x >= pw || y >= ph) continue
      ringVals[k++] = pool[y * pw + x]
    }
    if (k < 9) return -1
    ringVals.sort(0, k)
    return ringVals[k / 2]
  }
  private val ringVals = IntArray(16)

  /** A wide light is a disc, also when the phone moves; a strip or a corner of something is not. */
  private fun roundish(b: Blob): Boolean {
    val bw = b.x1 - b.x0 + 1; val bh = b.y1 - b.y0 + 1
    return max(bw, bh) <= 3 * min(bw, bh) && b.area * 2 >= bw * bh
  }

  /**
   * So much brighter than what is round it that it may be a light: only then a white point gets a ring at all. Not by its own level:
   * beside a lit screen the exposure is short, and an infrared light is a small white point there that hardly clips.
   */
  private fun glaring(d: Found) = d.strong && d.strength >= GLARE_CONTRAST

  // ------------------------------------------------------------------ tint

  /** Mean Cb and Cr of the light, less those of its surroundings. */
  private class Tint(val u: Int, val v: Int)

  /** Blue has Cr below neutral and red has Cb below it: purple is the only colour with both above. */
  private fun isPurple(c: Tint) = c.u >= PURPLE_MIN && c.v >= PURPLE_MIN && c.u + c.v >= PURPLE_SUM && c.v * 8 >= c.u

  private inner class Chroma(img: Image) {
    private val pu = img.planes[1]; private val pv = img.planes[2]
    private val bu = pu.buffer; private val bv = pv.buffer
    private val ur = pu.rowStride; private val us = pu.pixelStride
    private val vr = pv.rowStride; private val vs = pv.pixelStride
    private val cw = img.width / 2; private val ch = img.height / 2
    private fun u(x: Int, y: Int) = (bu.get(y * ur + x * us).toInt() and 0xFF) - 128
    private fun v(x: Int, y: Int) = (bv.get(y * vr + x * vs).toInt() and 0xFF) - 128

    /** Of the pixels that belong to the light and did not clip: the middle of a strong one is white whatever its colour. */
    fun around(b: Blob, y: ByteArray, w: Int, h: Int): Tint {
      val m = max(2, (b.side * 2 + 4) / 5) // cells: the glow round it grows with it
      val step = max(1, b.side / 6)
      val x0 = max(0, (b.x0 - m) * POOL / 2); val x1 = min(cw - 1, (b.x1 + 1 + m) * POOL / 2)
      val y0 = max(0, (b.y0 - m) * POOL / 2); val y1 = min(ch - 1, (b.y1 + 1 + m) * POOL / 2)
      val floor = b.bg + max(GLOW_MIN, b.contrast / 10)
      var su = 0; var sv = 0; var sw = 0; var n = 0
      var au = 0; var av = 0; var an = 0
      var cy = y0
      while (cy <= y1) {
        var cx = x0
        while (cx <= x1) {
          val l = y[min(h - 1, cy * 2) * w + min(w - 1, cx * 2)].toInt() and 0xFF
          if (l >= floor) {
            val pu = u(cx, cy); val pv = v(cx, cy)
            au += pu; av += pv; an++
            // by brightness: a wide faint glow has little colour and many pixels, and would wash out the edge
            if (l < CLIPPED) { val k = l - b.bg; su += k * pu; sv += k * pv; sw += k; n++ }
          }
          cx += step
        }
        cy += step
      }
      if (n < 4) { su = au; sv = av; sw = an }
      if (sw == 0) return Tint(0, 0)
      // the surroundings, a little further out than the glow
      var gu = 0; var gv = 0; var gn = 0
      val r = (b.side / 2.0 + m + 2) * POOL / 2
      for (a in 0 until 16) {
        val x = ((b.cx + 0.5) * POOL / 2 + RING_X[a] * r).toInt(); val yy = ((b.cy + 0.5) * POOL / 2 + RING_Y[a] * r).toInt()
        if (x < 0 || yy < 0 || x >= cw || yy >= ch) continue
        gu += u(x, yy); gv += v(x, yy); gn++
      }
      if (gn == 0) gn = 1
      return Tint(Math.round(su.toFloat() / sw - gu.toFloat() / gn), Math.round(sv.toFloat() / sw - gv.toFloat() / gn))
    }
  }

  // ------------------------------------------------------------------ over time

  /** The user pans, so match generously; and a light that pulses is missed in many looks. */
  private fun follow(found: List<Found>) {
    val used = BooleanArray(found.size)
    for (t in tracks.sortedByDescending { Integer.bitCount(it.seen) }) {
      var best = -1; var bd = MATCH_RADIUS + min(t.misses, 3) * MATCH_GROWS
      for ((i, d) in found.withIndex()) {
        if (used[i]) continue
        if (!d.starts && !t.shown) continue // a weak one only keeps a confirmed ring alive (hysteresis)
        val dist = hypot(d.x - t.x, d.y - t.y)
        // while a purple light is dark between two pulses, its ring must not jump to a sparkle beside it
        if (d.purple != t.isPurple && dist > OTHER_TINT_RADIUS) continue
        if (dist < bd) { bd = dist; best = i }
      }
      t.seen = t.seen shl 1; t.purple = t.purple shl 1
      if (best >= 0) {
        used[best] = true
        val d = found[best]
        // a trembling hand is smoothed away, a real movement is followed at once: the ring must not trail behind the light
        val k = (bd / FOLLOW_FROM).coerceIn(SMOOTH, 1.0)
        t.x += k * (d.x - t.x); t.y += k * (d.y - t.y); t.r += SMOOTH * (d.r - t.r)
        t.last = d
        t.seen = t.seen or 1; if (d.purple) t.purple = t.purple or 1
        t.misses = 0
      } else t.misses++
    }
    // a confirmed ring is held (fading) for about a second, so a missed frame never makes it blink
    tracks.removeAll { it.misses > (if (it.shown) HOLD_MISSES else MAX_MISSES) }
    for ((i, d) in found.withIndex()) if (!used[i] && d.starts && tracks.size < MAX_TRACKS) tracks.add(Track(nextId++, d))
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
    const val WEAK_PEAK = 115
    const val WEAK_CONTRAST = 45
    /** cells from the edge of the picture that are not looked at */
    const val EDGE = 5
    /** a white light must be a point: cells at half height (a 4 px light covers up to 4, a 10 px one 9 and more) */
    const val POINT_AREA = 6
    /** up to this side (cells) a light may have any shape: the grid is too coarse to tell */
    const val POINT_SIDE = 5
    /** cells: the widest light that may be faint */
    const val FAINT_SIDE = 3
    /** cells: about 140 px, a seventh of the picture's width. A remote held close, whose light blooms in the dark. Only for purple */
    const val MAX_SIDE = 36
    /** where the surroundings are measured (cells out), and how wide a light may be for each */
    private val RINGS = intArrayOf(5, 11, 19, 27)
    private val SIDES = intArrayOf(7, 15, 25, MAX_SIDE)
    const val MAX_BLOBS = 40
    const val MAX_FILLS = 400
    const val MAX_CANDIDATES = 12
    const val MAX_TRACKS = 24
    const val MAX_SHOWN = 6
    const val MATCH_RADIUS = 0.07
    /** for a light whose tint is not the one of the ring: only the same light, whose edge was not seen this time */
    const val OTHER_TINT_RADIUS = 0.025
    /** further for each look that missed it, up to three */
    const val MATCH_GROWS = 0.01
    const val MAX_MISSES = 4
    /** ~1.2 s at ~10 analyses/s */
    const val HOLD_MISSES = 12
    const val SMOOTH = 0.45
    /** of the picture: a step this long between two looks is a movement and not a tremble */
    const val FOLLOW_FROM = 0.012
    /** looks that must have seen it, of the last [CONFIRM_OF] */
    const val CONFIRM_OF = 6
    const val CONFIRM_PURPLE = 2
    /** a faint one far away */
    const val CONFIRM_FAINT = 4
    const val CONFIRM_WHITE = 3
    /** the last 8 looks decide the tint */
    const val VOTE = 0xFF
    const val CLUSTER_RADIUS = 0.06
    const val GLARE_CONTRAST = 105
    const val PURPLE_MIN = 3
    const val PURPLE_SUM = 14
    const val WHITE_TINT = 12
    /** brighter than this the colour is washed out */
    const val CLIPPED = 225
    /** the glow of a light begins this far above its surroundings: noise is below */
    const val GLOW_MIN = 14
    private const val WIDE: Byte = 1
    private const val FOUND: Byte = 2
    private val RING_X = FloatArray(16) { Math.cos(it * Math.PI / 8).toFloat() }
    private val RING_Y = FloatArray(16) { Math.sin(it * Math.PI / 8).toFloat() }
  }
}
