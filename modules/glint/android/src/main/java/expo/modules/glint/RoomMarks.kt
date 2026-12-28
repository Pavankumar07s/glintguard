package expo.modules.glint

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.opengl.GLES30
import android.opengl.GLUtils
import kotlin.math.min

/**
 * The marks on a sharp room picture, drawn in the same frame as the picture, so that they never trail behind a fling
 * (docs/ROOMVIEW.md, 3.5 and 7.6). Shapes, sizes and colours are those of src/r3/parts/Marker.tsx and its icons;
 * tools/r3-native.test.mjs compares them. JS keeps the touch areas and the words. GL thread.
 */
internal class RoomMarks(private val density: Double) {
  /** Which sign; the order is that of the cells in [signs]. */
  enum class Look { LIKELY, UNSURE, FINE, UNSEEN }

  private var program: GlProgram? = null
  private var vao = 0
  private var texture = 0

  /** A new context. Throws when this phone can't draw it. */
  fun created() {
    program = null
    val p = GlProgram(MARK_VERT, MARK_FRAG)
    val a = IntArray(1)
    GLES30.glGenVertexArrays(1, a, 0)
    vao = a[0]
    GLES30.glGenTextures(1, a, 0)
    texture = a[0]
    val signs = signs()
    try {
      GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
      GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
      GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
      GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 4)
      GLUtils.texImage2D(GLES30.GL_TEXTURE_2D, 0, signs, 0) // premultiplied, as Canvas makes it
    } finally {
      signs.recycle()
    }
    program = p
  }

  fun gone() {
    program = null
    texture = 0
  }

  /** Before the first [draw] of a frame. Lengths in dp. */
  fun begin(vw: Double, vh: Double) {
    val p = program ?: return
    p.use()
    GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
    GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, texture)
    GLES30.glUniform1i(p.at("T"), 0)
    p.set("Vw", vw, vh)
    GLES30.glBindVertexArray(vao)
    GLES30.glEnable(GLES30.GL_BLEND)
    GLES30.glBlendFunc(GLES30.GL_ONE, GLES30.GL_ONE_MINUS_SRC_ALPHA)
  }

  /** The middle of the mark at ([x], [y]). [ring]: 0 = the disc, 1 = the ring that leaves the thing itself free. */
  fun draw(look: Look, x: Double, y: Double, scale: Double, opacity: Double, ring: Double) {
    val rings = if (look == Look.LIKELY || look == Look.UNSURE) ring.coerceIn(0.0, 1.0) else 0.0
    if (rings < 1) one(look.ordinal, x, y, scale, opacity * (1 - rings))
    if (rings > 0) one(RING + look.ordinal, x, y, scale * (0.8 + 0.2 * rings), opacity * rings)
  }

  private fun one(cell: Int, x: Double, y: Double, scale: Double, opacity: Double) {
    val p = program ?: return
    if (opacity <= 0.003) return
    p.set("At", x, y)
    p.set("Sz", CELL / 2 * scale)
    p.set("Ce", (cell % COLUMNS).toDouble(), (cell / COLUMNS).toDouble())
    p.set("Al", opacity.coerceIn(0.0, 1.0))
    GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4)
  }

  fun end() {
    GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glBindVertexArray(0)
  }

  // ---------------------------------------------------------------- the signs, once for each context

  /**
   * All signs in one picture: [COLUMNS] x [ROWS] cells of [CELL] dp. Large enough for a chosen mark, which is 1.3 times larger.
   * Everything is drawn in pixels (k for each dp) and not on a scaled canvas, because shadows are measured in pixels.
   */
  private fun signs(): Bitmap {
    val cell = min(CELL * density * GROWN, MAX_CELL_PX).toInt().coerceAtLeast(1)
    val k = (cell / CELL).toFloat()
    val b = Bitmap.createBitmap(cell * COLUMNS, cell * ROWS, Bitmap.Config.ARGB_8888)
    val c = Canvas(b)
    fun at(i: Int, block: () -> Unit) {
      c.save()
      c.translate((i % COLUMNS + 0.5f) * cell, (i / COLUMNS + 0.5f) * cell)
      block()
      c.restore()
    }
    val badge = BADGE_AT * k
    at(Look.LIKELY.ordinal) { disc(c, 32f, ORANGE, k); sign(c, likely(), 0f, 0f, 32f * 2 / 3 * k, ON_ORANGE) }
    at(Look.UNSURE.ordinal) { disc(c, 27f, AMBER, k); sign(c, unsure(), 0f, 0f, 27f * 2 / 3 * k, ON_AMBER) }
    at(Look.FINE.ordinal) { disc(c, 13f, GREY, k) }
    at(Look.UNSEEN.ordinal) { unseenDisc(c, k); sign(c, unseen(), 0f, 0f, 18f * k, GREEN) }
    at(RING + Look.LIKELY.ordinal) { ring(c, ORANGE, k); sign(c, likely(), badge, -badge, BADGE * 2 / 3 * k, ON_ORANGE) }
    at(RING + Look.UNSURE.ordinal) { ring(c, AMBER, k); sign(c, unsure(), badge, -badge, BADGE * 2 / 3 * k, ON_AMBER) }
    return b
  }

  private fun fill(colour: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = colour }

  private fun stroke(colour: Int, width: Float) = fill(colour).apply {
    style = Paint.Style.STROKE
    strokeWidth = width
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }

  /** '0 3px 10px rgba(0,0,0,0.35)' of the Marker; the radius that Android wants is about 0.87 of a CSS blur. */
  private fun shadow(p: Paint, k: Float, blur: Float = 10f, down: Float = 3f) = p.apply { setShadowLayer(blur * 0.87f * k, 0f, down * k, SHADOW) }

  /** With the white edge of 2.5 inside its size, as React Native draws a border. */
  private fun disc(c: Canvas, size: Float, colour: Int, k: Float) {
    c.drawCircle(0f, 0f, size / 2 * k, shadow(fill(WHITE), k))
    c.drawCircle(0f, 0f, (size / 2 - 2.5f) * k, fill(colour))
  }

  private fun unseenDisc(c: Canvas, k: Float) {
    val line = stroke(GREEN, 1.5f * k)
    line.strokeCap = Paint.Cap.BUTT
    line.pathEffect = DashPathEffect(floatArrayOf(4f * k, 3f * k), 0f)
    c.drawCircle(0f, 0f, (27f / 2 - 1) * k, fill(DIM))
    c.drawCircle(0f, 0f, (27f / 2 - 1) * k, line)
  }

  /** 56 across, 3 wide, with its sign at the upper right. The soft dark line round it keeps it visible on a bright wall. */
  private fun ring(c: Canvas, colour: Int, k: Float) {
    c.drawCircle(0f, 0f, (RING_SIZE / 2 - 1.5f) * k, shadow(stroke(colour, 3f * k), k, blur = 6f, down = 1f))
    c.drawCircle(BADGE_AT * k, -BADGE_AT * k, BADGE / 2 * k, shadow(fill(colour), k, blur = 6f, down = 1f))
  }

  /** An icon of 18 x 18 with its middle at ([x], [y]). Pixels. */
  private fun sign(c: Canvas, path: Path, x: Float, y: Float, size: Float, colour: Int) {
    c.save()
    c.translate(x, y)
    c.scale(size / 18f, size / 18f)
    c.translate(-9f, -9f)
    c.drawPath(path, stroke(colour, 2.4f))
    c.restore()
  }

  companion object {
    /** dp round the middle of a mark: a ring with its sign and shadow. */
    private const val CELL = 84.0
    private const val COLUMNS = 3
    private const val ROWS = 2
    /** The rings come after the four signs, in the order of [Look]. */
    private const val RING = 4
    private const val GROWN = 1.3
    private const val MAX_CELL_PX = 420.0
    private const val RING_SIZE = 56f
    private const val BADGE = 22f
    /** On the ring, 45 degrees up and to the right. */
    private const val BADGE_AT = (RING_SIZE / 2 - 1.5f) * 0.7071f

    private const val WHITE = 0xFFFFFFFF.toInt()
    private const val ORANGE = 0xFFFF6B47.toInt()
    private const val ON_ORANGE = 0xFF2A0A02.toInt()
    private const val AMBER = 0xFFFFC24A.toInt()
    private const val ON_AMBER = 0xFF2E1D00.toInt()
    private const val GREEN = 0xFF2EE592.toInt()
    /** text2 of the tokens: what looks fine is grey, as in Marker.tsx */
    private const val GREY = 0xFF9BABA3.toInt()
    /** rgba(20,24,22,0.7) */
    private const val DIM = 0xB3141816.toInt()
    private const val SHADOW = 0x59000000

    fun lookOf(name: String?): Look? = when (name) {
      "likely" -> Look.LIKELY
      "unsure" -> Look.UNSURE
      "fine" -> Look.FINE
      "unseen" -> Look.UNSEEN
      else -> null
    }

    /** iconPaths sign-likely: M9 4.4v5.4M9 13.2v.01 */
    private fun likely() = Path().apply { moveTo(9f, 4.4f); rLineTo(0f, 5.4f); moveTo(9f, 13.2f); rLineTo(0f, 0.01f) }

    /** iconPaths sign-unsure: M6.7 7.2a2.3 2.3 0 1 1 3.4 2c-.7.4-1.1.8-1.1 1.6M9 13.4v.01 */
    private fun unsure() = Path().apply {
      // the arc from (6.7, 7.2) to (10.1, 9.2), given by its middle
      val (x, y, r) = Triple(9.0f, 7.18f, 2.3f)
      arcTo(x - r, y - r, x + r, y + r, 179.5f, 241.9f, true)
      lineTo(10.1f, 9.2f)
      rCubicTo(-0.7f, 0.4f, -1.1f, 0.8f, -1.1f, 1.6f)
      moveTo(9f, 13.4f)
      rLineTo(0f, 0.01f)
    }

    /** iconPaths sign-unseen: M9 4.5v9M4.5 9h9 */
    private fun unseen() = Path().apply { moveTo(9f, 4.5f); rLineTo(0f, 9f); moveTo(4.5f, 9f); rLineTo(9f, 0f) }
  }
}

internal const val MARK_VERT = """#version 300 es
precision highp float;precision highp int;
uniform vec2 Vw,At,Ce;uniform float Sz;out vec2 vT;
void main(){vec2 k=vec2(gl_VertexID&1,(gl_VertexID>>1)&1);vT=(Ce+k)/vec2(3.,2.);vec2 p=At+(k*2.-1.)*Sz;
 gl_Position=vec4(p.x/Vw.x*2.-1.,1.-p.y/Vw.y*2.,0.,1.);}"""

internal const val MARK_FRAG = """#version 300 es
precision highp float;precision highp int;
in vec2 vT;uniform sampler2D T;uniform float Al;out vec4 O;
void main(){O=texture(T,vT)*Al;}"""
