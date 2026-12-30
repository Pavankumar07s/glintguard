package expo.modules.glint

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import android.graphics.fonts.FontStyle
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.max

/**
 * The report as a PDF: the light page of screens 070, 073 and 074 on A4. It draws exactly the text and pictures JS sends
 * (shape = TS ReportSpec) and adds no claim of its own. Text keeps the design's sizes; picture and column widths are the
 * design's 301 dp column scaled to the page. Pictures are decoded and drawn again, so no camera metadata is passed on.
 */
object ReportPdf {
  private const val TAG = "GLINT_PDF"
  private const val W = 595 // A4 in points
  private const val H = 842
  private const val MARGIN = 48f
  private const val CONTENT = W - 2 * MARGIN
  private const val BOTTOM = H - MARGIN
  private const val SCALE = CONTENT / 301f
  private const val LABEL_W = 92 * SCALE
  private const val VALUE_X = 104 * SCALE

  private const val PAPER = 0xFFFBFCFA.toInt()
  private const val INK = 0xFF121916.toInt()
  private const val INK2 = 0xFF56615C.toInt()
  private const val HAIRLINE = 0x24121916
  private const val PICTURE_BACK = 0xFF0B1210.toInt()
  private const val ON_PICTURE = 0xFF9BABA3.toInt()
  private const val ORANGE = 0xFFFF6B47.toInt()

  /** Own thread: a report with photos takes a while and must not hold up vault writes or other native calls. */
  val scope = CoroutineScope(
    Executors.newSingleThreadExecutor { r -> Thread(r, "glint-pdf") }.asCoroutineDispatcher() + SupervisorJob() +
      CoroutineExceptionHandler { _, e -> Log.w(TAG, "late call: ${e.javaClass.simpleName}") },
  )

  private class Picture(val uri: String, val cover: Boolean, val caption: String, val markX: Double, val markY: Double)

  private class Spec(
    val title: String, val subtitle: String, val note: String, val date: String,
    val pictures: List<Picture>, val rows: List<Pair<String, String>>, val checks: List<Pair<String, String>>,
    val footnote: String, val hashes: List<Pair<String, String>>,
  )

  /** Returns the path of a new file in cache/share, ready for shareFile. */
  fun make(ctx: Context, json: String): String {
    val startedAt = ShareFiles.generation
    ShareFiles.sweep(ctx)
    val spec = try {
      parse(JSONObject(json))
    } catch (e: JSONException) {
      throw CodedException("E_PDF_JSON", "The report data is not valid", null) // no cause: its text quotes the report
    }
    val doc = PdfDocument()
    try {
      Sheet(ctx, doc).draw(spec)
      // No place name in the file name: it stays visible in chats and downloads.
      val name = "GlintGuard-report-${SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.ROOT).format(Date())}.pdf"
      return ShareFiles.publish(ctx, startedAt, name) { doc.writeTo(it) }.absolutePath
    } catch (e: OutOfMemoryError) {
      throw CodedException("E_PDF_MEMORY", "Not enough memory to make the report", null)
    } finally {
      runCatching { doc.close() }
    }
  }

  // ---- data ----

  private fun text(o: JSONObject, key: String) = if (o.isNull(key)) "" else o.getString(key).trim()

  private fun <T> items(o: JSONObject, key: String, read: (JSONArray, Int) -> T): List<T> {
    if (o.isNull(key)) return emptyList()
    val a = o.getJSONArray(key)
    return (0 until a.length()).map { read(a, it) }
  }

  private fun pair(a: JSONArray, i: Int): Pair<String, String> {
    val p = a.getJSONArray(i)
    return p.getString(0).trim() to p.getString(1).trim()
  }

  private fun parse(o: JSONObject): Spec {
    val title = text(o, "title")
    if (title.isEmpty()) throw JSONException("title")
    return Spec(
      title = title,
      subtitle = text(o, "subtitle"),
      note = text(o, "note"),
      date = text(o, "date"),
      rows = items(o, "rows") { a, i -> pair(a, i) },
      checks = items(o, "checks") { a, i -> pair(a, i) },
      footnote = text(o, "footnote"),
      hashes = items(o, "sha256s") { a, i -> if (a.opt(i) is JSONArray) pair(a, i) else "" to a.getString(i).trim() },
      pictures = items(o, "images") { a, i ->
        // As drawn in the design: the first picture (the room) is shown whole, photos fill their box.
        val first = i == 0
        val item = a.optJSONObject(i)
        if (item == null) Picture(a.getString(i), !first, "", Double.NaN, Double.NaN)
        else {
          val mark = item.optJSONArray("mark")
          Picture(
            uri = item.getString("uri"),
            cover = when (text(item, "fit")) { "cover" -> true; "contain" -> false; else -> !first },
            caption = text(item, "caption"),
            markX = mark?.optDouble(0) ?: Double.NaN,
            markY = mark?.optDouble(1) ?: Double.NaN,
          )
        }
      },
    )
  }

  // ---- drawing ----

  private class Sheet(ctx: Context, private val doc: PdfDocument) {
    private val display = face(ctx, R.font.gg_red_hat_display_bold, 700)
    private val regular = face(ctx, R.font.gg_red_hat_text_regular, 400)
    private val medium = face(ctx, R.font.gg_red_hat_text_medium, 500)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    private var page: PdfDocument.Page? = null
    private var number = 0
    private var y = MARGIN

    fun draw(s: Spec) {
      newPage()
      logo(MARGIN, y, 26f)
      if (s.date.isNotEmpty()) {
        val date = layout(s.date, medium, 13f, 18f, INK2, CONTENT - 42f, align = Layout.Alignment.ALIGN_OPPOSITE)
        columns(listOf(MARGIN + 42f to date), startY = y + 4f)
      }
      y = max(y, MARGIN + 26f) + 16f
      block(layout(s.title, display, 24f, 29f, INK, CONTENT, spacing = -0.025f))
      if (s.subtitle.isNotEmpty()) {
        y += 3f
        block(layout(s.subtitle, medium, 15f, 20f, INK2, CONTENT))
      }
      if (s.note.isNotEmpty()) {
        y += 8f
        block(layout(s.note, medium, 13f, 18f, INK, CONTENT))
      }
      y += 14f
      pictures(s.pictures)
      table(s.rows)
      if (s.rows.isNotEmpty() && s.checks.isNotEmpty()) y += 14f
      table(s.checks)
      if (s.footnote.isNotEmpty()) {
        y += 12f
        block(layout(s.footnote, regular, 13f, 18f, INK2, CONTENT))
      }
      hashes(s.hashes)
      finish()
    }

    private fun canvas(): Canvas = page!!.canvas

    private fun newPage() {
      finish()
      number++
      val p = doc.startPage(PdfDocument.PageInfo.Builder(W, H, number).create())
      page = p
      p.canvas.drawColor(PAPER)
      if (number > 1) {
        val n = layout(number.toString(), regular, 10f, 14f, INK2, CONTENT, align = Layout.Alignment.ALIGN_OPPOSITE)
        lines(n, 0, n.lineCount, MARGIN, H - 32f)
      }
      y = MARGIN
    }

    private fun finish() {
      page?.let { doc.finishPage(it) }
      page = null
    }

    /** Moves to a new page when [height] doesn't fit here but would on an empty one (or when hardly any room is left). */
    private fun keepTogether(height: Float) {
      if (y + height > BOTTOM && y > MARGIN && (height <= BOTTOM - MARGIN || y > BOTTOM - 40f)) newPage()
    }

    private fun logo(x: Float, top: Float, size: Float) {
      val disc = Path().apply {
        fillType = Path.FillType.EVEN_ODD
        addCircle(50f, 50f, 50f, Path.Direction.CW)
        addCircle(48f, 50f, 10f, Path.Direction.CW)
      }
      val halves = Path().apply {
        moveTo(77.4f, -14.5f); lineTo(18f, 112.3f); lineTo(-60f, 112.3f); lineTo(-60f, -14.5f); close()
        moveTo(82f, -12.3f); lineTo(160f, -12.3f); lineTo(160f, 114.5f); lineTo(22.6f, 114.5f); close()
      }
      val mark = Path().apply { op(disc, halves, Path.Op.INTERSECT) }
      fill.color = INK
      canvas().run {
        save()
        translate(x, top)
        scale(size / 100f, size / 100f)
        drawPath(mark, fill)
        restore()
      }
    }

    private fun pictures(all: List<Picture>) {
      if (all.isEmpty()) return
      pictureRow(all.take(1), CONTENT, 214 * SCALE, 1400)
      val half = (CONTENT - 8f) / 2
      all.drop(1).chunked(2).forEach { pictureRow(it, half, half * 96f / 147f, 900) }
      y += 6f
    }

    private fun pictureRow(row: List<Picture>, w: Float, h: Float, maxSide: Int) {
      val captions = row.map { p -> if (p.caption.isEmpty()) null else layout(p.caption, medium, 11f, 15f, INK2, w) }
      val captionH = captions.maxOf { it?.height ?: 0 }
      keepTogether(h + if (captionH > 0) 4f + captionH else 0f)
      row.forEachIndexed { i, p -> picture(p, RectF(MARGIN + i * (w + 8f), y, MARGIN + i * (w + 8f) + w, y + h), maxSide) }
      y += h
      if (captionH > 0) {
        y += 4f
        columns(captions.mapIndexedNotNull { i, l -> l?.let { MARGIN + i * (w + 8f) to it } })
      }
      y += 8f
    }

    private fun picture(p: Picture, box: RectF, maxSide: Int) {
      val c = canvas()
      val bitmap = decode(p.uri, maxSide)
      c.save()
      c.clipPath(Path().apply { addRoundRect(box, 20f, 20f, Path.Direction.CW) })
      fill.color = PICTURE_BACK
      c.drawRect(box, fill)
      if (bitmap == null) {
        // Never leave a photo out without saying so.
        val note = layout("This picture could not be opened.", medium, 13f, 18f, ON_PICTURE, box.width() - 24f, align = Layout.Alignment.ALIGN_CENTER)
        lines(note, 0, note.lineCount, box.left + 12f, box.centerY() - note.height / 2f)
      } else {
        val sx = box.width() / bitmap.width
        val sy = box.height() / bitmap.height
        val k = if (p.cover) max(sx, sy) else minOf(sx, sy)
        val w = bitmap.width * k
        val h = bitmap.height * k
        val at = RectF(box.centerX() - w / 2, box.centerY() - h / 2, box.centerX() + w / 2, box.centerY() + h / 2)
        c.drawBitmap(bitmap, Rect(0, 0, bitmap.width, bitmap.height), at, bitmapPaint)
        if (p.markX in 0.0..1.0 && p.markY in 0.0..1.0) {
          val x = at.left + w * p.markX.toFloat()
          val my = at.top + h * p.markY.toFloat()
          fill.color = PAPER
          c.drawCircle(x, my, 11f, fill)
          fill.color = ORANGE
          c.drawCircle(x, my, 9f, fill)
        }
      }
      c.restore()
    }

    private fun decode(uri: String, maxSide: Int): Bitmap? {
      val bytes = ImageData.parse(uri)?.bytes ?: return null
      val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
      var sample = 1
      while (max(o.outWidth, o.outHeight) / (sample * 2) >= maxSide) sample *= 2
      val b = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
      val side = max(b.width, b.height)
      if (side <= maxSide) return b
      val k = maxSide.toFloat() / side
      return Bitmap.createScaledBitmap(b, max(1, (b.width * k).toInt()), max(1, (b.height * k).toInt()), true)
    }

    private fun table(rows: List<Pair<String, String>>) {
      rows.forEach { (label, value) ->
        val l = layout(label, medium, 14f, 19f, INK2, LABEL_W)
        val v = layout(value, medium, 14f, 19f, INK, CONTENT - VALUE_X)
        keepTogether(17f + max(l.height, v.height))
        fill.color = HAIRLINE
        canvas().drawRect(MARGIN, y, W - MARGIN, y + 0.75f, fill)
        y += 8.5f
        columns(listOf(MARGIN to l, MARGIN + VALUE_X to v))
        y += 8.5f
      }
    }

    private fun hashes(all: List<Pair<String, String>>) {
      if (all.isEmpty()) return
      val head = layout("Fingerprints of the original photos (SHA-256)", medium, 11f, 15f, INK2, CONTENT)
      y += 16f
      keepTogether(head.height + 20f)
      block(head)
      y += 4f
      all.forEach { (label, hash) ->
        if (label.isEmpty()) block(layout(hash, regular, 8.5f, 12f, INK2, CONTENT))
        else columns(listOf(
          MARGIN to layout(label, regular, 8.5f, 12f, INK2, LABEL_W),
          MARGIN + VALUE_X to layout(hash, regular, 8.5f, 12f, INK2, CONTENT - VALUE_X),
        ))
        y += 2f
      }
    }

    private fun block(l: StaticLayout) = columns(listOf(MARGIN to l))

    /** Draws texts side by side from [startY], carrying on over as many pages as they need, and leaves y below the longest. */
    private fun columns(cols: List<Pair<Float, StaticLayout>>, startY: Float = y) {
      y = startY
      val next = IntArray(cols.size)
      while (true) {
        var used = 0
        cols.forEachIndexed { i, (x, l) ->
          val from = next[i]
          if (from < l.lineCount) {
            val top = l.getLineTop(from)
            var to = from
            while (to < l.lineCount && y + (l.getLineBottom(to) - top) <= BOTTOM) to++
            // An empty page always takes a line, so this can't loop for ever.
            if (to == from && y <= MARGIN) to = from + 1
            if (to > from) {
              lines(l, from, to, x, y)
              used = max(used, l.getLineBottom(to - 1) - top)
              next[i] = to
            }
          }
        }
        y += used
        if (cols.indices.all { next[it] >= cols[it].second.lineCount }) return
        newPage()
      }
    }

    private fun lines(l: StaticLayout, from: Int, to: Int, x: Float, top: Float) {
      val first = l.getLineTop(from)
      canvas().run {
        save()
        translate(x, top - first)
        if (from > 0 || to < l.lineCount) clipRect(0f, first.toFloat(), l.width.toFloat(), l.getLineBottom(to - 1).toFloat())
        l.draw(this)
        restore()
      }
    }

    private fun layout(
      text: String, face: Typeface, size: Float, line: Float, color: Int, width: Float,
      spacing: Float = 0f, align: Layout.Alignment = Layout.Alignment.ALIGN_NORMAL,
    ): StaticLayout {
      val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply {
        typeface = face
        textSize = size
        this.color = color
        letterSpacing = spacing
      }
      val m = paint.fontMetrics
      return StaticLayout.Builder.obtain(text, 0, text.length, paint, width.toInt())
        .setAlignment(align)
        .setIncludePad(false)
        .setLineSpacing(line - (m.descent - m.ascent), 1f)
        .setUseLineSpacingFromFallbacks(true) // taller scripts (Hindi, Thai, Arabic) get the room they need
        .setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY)
        .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
        .build()
    }

    /** Red Hat first, then the phone's own fonts for every script it lacks. */
    private fun face(ctx: Context, font: Int, weight: Int): Typeface = try {
      val family = FontFamily.Builder(Font.Builder(ctx.resources, font).setWeight(weight).build()).build()
      Typeface.CustomFallbackBuilder(family)
        .setStyle(FontStyle(weight, FontStyle.FONT_SLANT_UPRIGHT))
        .setSystemFallback("sans-serif")
        .build()
    } catch (e: Exception) {
      Log.w(TAG, "font: ${e.javaClass.simpleName}")
      Typeface.create(Typeface.SANS_SERIF, weight, false)
    }
  }
}
