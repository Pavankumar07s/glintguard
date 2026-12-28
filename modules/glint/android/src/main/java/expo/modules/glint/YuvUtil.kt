package expo.modules.glint

import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.Image
import java.io.ByteArrayOutputStream

/** Small helpers for YUV_420_888 frames. All buffers are NV21 (Y plane, then interleaved V/U). */
object YuvUtil {

  /** Copies only the Y (luma) plane into out[0 until w*h]. Bulk copies; cheap enough for every frame. */
  fun copyY(image: Image, out: ByteArray) {
    val w = image.width
    val h = image.height
    val p = image.planes[0]
    val buf = p.buffer.duplicate()
    val row = p.rowStride
    if (row == w) {
      buf.position(0)
      buf.get(out, 0, w * h)
    } else {
      for (r in 0 until h) {
        buf.position(r * row)
        buf.get(out, r * w, w)
      }
    }
  }

  /** Copies an Image into a reusable NV21 buffer of size w*h*3/2 (Y, then interleaved V/U). */
  fun toNv21(image: Image, out: ByteArray) {
    val w = image.width
    val h = image.height
    copyY(image, out)
    val uPlane = image.planes[1]
    val vPlane = image.planes[2]
    val cw = w / 2
    val ch = h / 2
    val uvRow = vPlane.rowStride
    val uvPix = vPlane.pixelStride
    val vBuf = vPlane.buffer.duplicate()
    val uBuf = uPlane.buffer.duplicate()
    var o = w * h

    // Fast path (most Qualcomm devices): V plane already is interleaved VUVU... (NV21 layout).
    if (uvPix == 2 && uvRow == w) {
      val n = minOf(vBuf.remaining(), cw * ch * 2)
      vBuf.position(0)
      vBuf.get(out, o, n)
      if (n < cw * ch * 2) out[o + cw * ch * 2 - 1] = uBuf.get(uBuf.limit() - 1) // last U
      return
    }
    if (uvPix == 2) {
      val rowBytes = cw * 2
      val tmp = ByteArray(rowBytes)
      for (r in 0 until ch) {
        val start = r * uvRow
        val n = minOf(rowBytes, vBuf.limit() - start)
        vBuf.position(start)
        vBuf.get(tmp, 0, n)
        System.arraycopy(tmp, 0, out, o, n)
        if (n < rowBytes) out[o + rowBytes - 1] = uBuf.get(uBuf.limit() - 1)
        o += rowBytes
      }
      return
    }
    // Generic planar (I420-like): interleave by hand.
    for (r in 0 until ch) {
      val base = r * uvRow
      for (c in 0 until cw) {
        val i = base + c * uvPix
        out[o++] = vBuf.get(i)
        out[o++] = uBuf.get(i)
      }
    }
  }

  /** Mean luma over the central half of the frame, sampled every 4th pixel. */
  fun centralMean(nv21: ByteArray, w: Int, h: Int): Float {
    var sum = 0L
    var n = 0
    val x0 = w / 4; val x1 = 3 * w / 4
    val y0 = h / 4; val y1 = 3 * h / 4
    var y = y0
    while (y < y1) {
      var x = x0
      val row = y * w
      while (x < x1) {
        sum += (nv21[row + x].toInt() and 0xFF)
        n++
        x += 4
      }
      y += 4
    }
    return if (n == 0) 0f else sum.toFloat() / n
  }

  /** Fraction of sampled pixels at >= 250 (blown-out highlights). */
  fun clippedFraction(nv21: ByteArray, w: Int, h: Int): Float {
    var clipped = 0
    var n = 0
    var i = 0
    val total = w * h
    while (i < total) {
      if ((nv21[i].toInt() and 0xFF) >= 250) clipped++
      n++
      i += 16
    }
    return clipped.toFloat() / n
  }

  /** Variance of a 4-neighbour Laplacian on the central half (a blur score; higher = sharper). */
  fun sharpness(nv21: ByteArray, w: Int, h: Int): Float {
    var sum = 0.0
    var sumSq = 0.0
    var n = 0
    val step = 2
    var y = h / 4
    while (y < 3 * h / 4) {
      var x = w / 4
      while (x < 3 * w / 4) {
        val c = nv21[y * w + x].toInt() and 0xFF
        val l = (nv21[y * w + x - step].toInt() and 0xFF) +
          (nv21[y * w + x + step].toInt() and 0xFF) +
          (nv21[(y - step) * w + x].toInt() and 0xFF) +
          (nv21[(y + step) * w + x].toInt() and 0xFF) - 4 * c
        sum += l
        sumSq += l.toDouble() * l
        n++
        x += 3
      }
      y += 3
    }
    val mean = sum / n
    return (sumSq / n - mean * mean).toFloat()
  }

  /** Side of the squares a frame is turned in, px: walking whole columns would miss the processor's cache at every pixel. */
  private const val BLOCK = 32

  /** Rotates an NV21 frame 90° clockwise. Returns a new buffer; new size is h x w. */
  fun rotateNv21Cw(src: ByteArray, w: Int, h: Int): ByteArray {
    val dst = ByteArray(src.size)
    // Y
    for (by in 0 until h step BLOCK) {
      for (bx in 0 until w step BLOCK) {
        for (y in by until minOf(by + BLOCK, h)) {
          for (x in bx until minOf(bx + BLOCK, w)) {
            dst[x * h + h - 1 - y] = src[y * w + x]
          }
        }
      }
    }
    // VU pairs (half resolution)
    val cw = w / 2
    val ch = h / 2
    val base = w * h
    for (by in 0 until ch step BLOCK) {
      for (bx in 0 until cw step BLOCK) {
        for (y in by until minOf(by + BLOCK, ch)) {
          for (x in bx until minOf(bx + BLOCK, cw)) {
            val s = base + y * w + x * 2
            val d = base + (x * ch + ch - 1 - y) * 2
            dst[d] = src[s]
            dst[d + 1] = src[s + 1]
          }
        }
      }
    }
    return dst
  }

  /** The same, 90° counter-clockwise (270° clockwise). */
  fun rotateNv21Ccw(src: ByteArray, w: Int, h: Int): ByteArray {
    val dst = ByteArray(src.size)
    // Y
    for (by in 0 until h step BLOCK) {
      for (bx in 0 until w step BLOCK) {
        for (y in by until minOf(by + BLOCK, h)) {
          for (x in bx until minOf(bx + BLOCK, w)) {
            dst[(w - 1 - x) * h + y] = src[y * w + x]
          }
        }
      }
    }
    // VU pairs (half resolution)
    val cw = w / 2
    val ch = h / 2
    val base = w * h
    for (by in 0 until ch step BLOCK) {
      for (bx in 0 until cw step BLOCK) {
        for (y in by until minOf(by + BLOCK, ch)) {
          for (x in bx until minOf(bx + BLOCK, cw)) {
            val s = base + y * w + x * 2
            val d = base + ((cw - 1 - x) * ch + y) * 2
            dst[d] = src[s]
            dst[d + 1] = src[s + 1]
          }
        }
      }
    }
    return dst
  }

  fun rotateNv21(src: ByteArray, w: Int, h: Int, degrees: Int): Triple<ByteArray, Int, Int> = when ((degrees % 360 + 360) % 360) {
    90 -> Triple(rotateNv21Cw(src, w, h), h, w)
    180 -> {
      val a = rotateNv21Cw(src, w, h)
      Triple(rotateNv21Cw(a, h, w), w, h)
    }
    270 -> Triple(rotateNv21Ccw(src, w, h), h, w)
    else -> Triple(src.copyOf(), w, h)
  }

  /** lin16[v] = round(16·255·(v/255)^2.2): approximate linear light ×16 when the ISP curve is unknown (two-light). */
  private val LUT22 = ShortArray(256) { v -> Math.round(16.0 * 255.0 * Math.pow(v / 255.0, 2.2)).toInt().toShort() }
  /** Identity ×16, for frames taken with a linear tonemap curve the camera echoed back. */
  private val LUT_LIN = ShortArray(256) { v -> (16 * v).toShort() }

  /**
   * Two-light work image: a 2×2 box filter to (w/2)×(h/2) in sensor orientation, then the luma LUT.
   * out holds linear light ×16 (0..4080); out.size must be (w/2)*(h/2). Returns the central-50% mean in
   * linear units (0..255), the frame's `meanLin`.
   */
  fun halfLin16(image: Image, out: ShortArray, linear: Boolean): Float {
    val w = image.width; val h = image.height
    val hw = w / 2; val hh = h / 2
    val p = image.planes[0]
    val buf = p.buffer.duplicate()
    val row = p.rowStride
    val lut = if (linear) LUT_LIN else LUT22
    val r0 = ByteArray(w); val r1 = ByteArray(w)
    var sum = 0L; var n = 0
    val x0 = hw / 4; val x1 = 3 * hw / 4; val y0 = hh / 4; val y1 = 3 * hh / 4
    for (y in 0 until hh) {
      buf.position(2 * y * row); buf.get(r0, 0, w)
      buf.position((2 * y + 1) * row); buf.get(r1, 0, w)
      val o = y * hw
      for (x in 0 until hw) {
        val a = (r0[2 * x].toInt() and 0xFF) + (r0[2 * x + 1].toInt() and 0xFF) +
          (r1[2 * x].toInt() and 0xFF) + (r1[2 * x + 1].toInt() and 0xFF)
        // LUT on the 2x2 mean (rounded): cheaper than four lookups and the same within 1/16 lin for smooth areas
        val v = lut[(a + 2) shr 2]
        out[o + x] = v
        if (y in y0 until y1 && x in x0 until x1) { sum += v; n++ }
      }
    }
    return if (n == 0) 0f else sum.toFloat() / n / 16f
  }

  fun jpeg(nv21: ByteArray, w: Int, h: Int, quality: Int = 92, crop: Rect = Rect(0, 0, w, h)): ByteArray {
    val out = ByteArrayOutputStream()
    YuvImage(nv21, ImageFormat.NV21, w, h, null).compressToJpeg(crop, quality, out)
    return out.toByteArray()
  }
}
