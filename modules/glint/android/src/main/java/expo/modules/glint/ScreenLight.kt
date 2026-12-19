package expo.modules.glint

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.util.concurrent.ConcurrentLinkedQueue

/** What the screen shows. FULL = the whole panel white (Lights-off test screen mode, docs/DARK_TRIGGER.md §4.1). */
enum class TlLight { BLACK, NEAR, FAR, FULL }

/** Band geometry in screen px (docs/TWO_LIGHT.md §4). */
data class TlGeometry(val w: Int, val h: Int, val camX: Float, val camY: Float, val pxPerMm: Float,
                      val halfWidthPx: Float, val depthPx: Float, val keepOutPx: Float, val fromCutout: Boolean) {
  /** [l, t, r, b] of the near band's white rect (before the keep-out disc). */
  val nearRect get() = floatArrayOf(camX - halfWidthPx, 0f, camX + halfWidthPx, camY + depthPx)
  /** The near mask flipped vertically (y -> h - y). */
  val farRect get() = floatArrayOf(camX - halfWidthPx, h - (camY + depthPx), camX + halfWidthPx, h.toFloat())
  fun toMap() = mapOf(
    "camX" to camX.toDouble(), "camY" to camY.toDouble(), "pxPerMm" to pxPerMm.toDouble(), "fromCutout" to fromCutout,
    "nearRect" to nearRect.map { it.toDouble() }, "farRect" to farRect.map { it.toDouble() }, "keepOutPx" to keepOutPx.toDouble(),
  )
}

/** tNs is in the camera timebase (elapsedRealtimeNanos). step -1 = a hold (countdown, metering), not a planned step. */
data class TlChange(val step: Int, val light: TlLight, val tNs: Long)

/** A pointer-down on the light panel: screen px plus the elapsedRealtime time (covered-band check, review 2). */
data class TlTouch(val x: Float, val y: Float, val tNs: Long)

/**
 * Window brightness, keep-on, system bars, cutout mode and the display mode, saved once and restored once
 * (docs/TWO_LIGHT.md review 13). ScreenLight and the Lights-off test's torch-mode `darkWindow` both go
 * through here, so neither can restore the other's values. Main thread only.
 */
object WindowLight {
  data class Want(val brightness: Float?, val keepOn: Boolean, val fullScreen: Boolean)

  private class Saved(val brightness: Float, val cutout: Int, val keepOn: Boolean, val modeId: Int,
                      val barsVisible: Boolean, val barsBehavior: Int)

  private var saved: Saved? = null
  private var savedFor: Activity? = null
  /** owner -> what it wants; the newest owner wins while several hold it. */
  private val owners = LinkedHashMap<String, Want>()
  /** Pinned display mode and its refresh rate (logged by the two-light test). */
  var pinnedHz = 0f; private set

  fun acquire(activity: Activity, owner: String, want: Want) {
    val win = activity.window ?: return
    if (saved == null || savedFor !== activity) {
      val a = win.attributes
      val insets = win.decorView.rootWindowInsets?.let { WindowInsetsCompat.toWindowInsetsCompat(it, win.decorView) }
      saved = Saved(
        a.screenBrightness,
        if (Build.VERSION.SDK_INT >= 28) a.layoutInDisplayCutoutMode else 0,
        (a.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0,
        a.preferredDisplayModeId,
        insets?.isVisible(WindowInsetsCompat.Type.statusBars()) ?: true,
        WindowCompat.getInsetsController(win, win.decorView).systemBarsBehavior,
      )
      savedFor = activity
    }
    owners.remove(owner)
    owners[owner] = want
    apply(activity, want)
  }

  fun release(activity: Activity?, owner: String) {
    if (owners.remove(owner) == null) return
    val act = savedFor ?: activity ?: return
    val next = owners.values.lastOrNull()
    if (next != null) { apply(act, next, restoreFirst = true); return }
    restore(act)
  }

  fun holds(owner: String) = owners.containsKey(owner)

  private fun apply(activity: Activity, want: Want, restoreFirst: Boolean = false) {
    val win = activity.window ?: return
    val s = saved ?: return
    val a = win.attributes
    a.screenBrightness = want.brightness ?: s.brightness
    if (want.keepOn || s.keepOn) a.flags = a.flags or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    else a.flags = a.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON.inv()
    val ctl = WindowCompat.getInsetsController(win, win.decorView)
    if (want.fullScreen) {
      if (Build.VERSION.SDK_INT >= 30) a.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
      else if (Build.VERSION.SDK_INT >= 28) a.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      // review 15: pin the highest refresh rate at the current resolution, so vsync jitter stays ~8 ms
      @Suppress("DEPRECATION") val d = win.windowManager.defaultDisplay
      val cur = d.mode
      val best = d.supportedModes.filter { it.physicalWidth == cur.physicalWidth && it.physicalHeight == cur.physicalHeight }
        .maxByOrNull { it.refreshRate }
      if (best != null) { a.preferredDisplayModeId = best.modeId; pinnedHz = best.refreshRate }
      ctl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      ctl.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      if (Build.VERSION.SDK_INT >= 28) a.layoutInDisplayCutoutMode = s.cutout
      a.preferredDisplayModeId = s.modeId
      if (restoreFirst) restoreBars(win, s)
    }
    win.attributes = a
  }

  private fun restoreBars(win: android.view.Window, s: Saved) {
    val ctl = WindowCompat.getInsetsController(win, win.decorView)
    if (s.barsVisible) ctl.show(WindowInsetsCompat.Type.systemBars())
    ctl.systemBarsBehavior = s.barsBehavior
  }

  private fun restore(activity: Activity) {
    val s = saved ?: return
    saved = null; savedFor = null; pinnedHz = 0f
    val win = activity.window ?: return
    runCatching {
      val a = win.attributes
      a.screenBrightness = s.brightness
      if (Build.VERSION.SDK_INT >= 28) a.layoutInDisplayCutoutMode = s.cutout
      a.flags = if (s.keepOn) a.flags or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        else a.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON.inv()
      a.preferredDisplayModeId = s.modeId
      win.attributes = a
      restoreBars(win, s)
    }.onFailure { Log.e("GLINT_2L", "window restore failed", it) }
  }
}

/**
 * The screen as a light source (docs/TWO_LIGHT.md §4, docs/DARK_TRIGGER.md §4.1). A native panel on the decor view,
 * driven by Choreographer, so every content change is stamped with the vsync it was drawn in (camera timebase).
 * Brightness is set to 1.0 once in show() and held until hide(): only the pixels change, which is instant on OLED.
 * Main thread only. Every callback carries the generation it was started in; hide() bumps it, so nothing runs
 * (and onFinished never fires) after a cancel.
 */
class ScreenLight(private val activity: Activity) {
  val changes = ConcurrentLinkedQueue<TlChange>() // polled by the camera thread
  val touches = ConcurrentLinkedQueue<TlTouch>()  // polled by the camera thread
  @Volatile var gen = 0; private set
  @Volatile var geometry: TlGeometry? = null; private set
  private var panel: LightPanel? = null
  private val chor = Choreographer.getInstance()
  private var cb: Choreographer.FrameCallback? = null
  val shown get() = panel != null

  /** Adds the panel (BLACK), saves + sets the window attributes. Returns the band geometry in screen px. */
  fun show(halfWidthMm: Double = 25.0, depthMm: Double = 12.0, keepOutMm: Double = 4.0): TlGeometry {
    hide()
    gen++
    changes.clear(); touches.clear()
    WindowLight.acquire(activity, OWNER, WindowLight.Want(1f, keepOn = true, fullScreen = true))
    val g = measure(halfWidthMm, depthMm, keepOutMm)
    geometry = g
    val p = LightPanel(activity, g, touches)
    p.elevation = 10_000f
    (activity.window.decorView as ViewGroup).addView(p, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    panel = p
    return g
  }

  /** Open-ended light (countdown BLACK, metering NEAR, or a Lights-off FULL/BLACK). The change time is queued
   *  (step -1) and passed to [onChange] at the vsync it is drawn in. */
  fun hold(light: TlLight, myGen: Int, onChange: ((TlChange) -> Unit)? = null) {
    if (myGen != gen) return
    stopCallback()
    val f = object : Choreographer.FrameCallback {
      override fun doFrame(frameTimeNanos: Long) {
        if (myGen != gen || cb !== this) return
        val p = panel ?: return
        p.light = light; p.invalidate()
        val ch = TlChange(-1, light, toRealtime(frameTimeNanos))
        changes.add(ch)
        cb = null
        onChange?.invoke(ch)
      }
    }
    cb = f
    chor.postFrameCallback(f)
  }

  /** Runs the planned steps (SYNC + cycles), each switched at the first vsync at or after its due time. */
  fun run(steps: List<TlStep>, myGen: Int, onFinished: () -> Unit) {
    if (myGen != gen || steps.isEmpty()) return
    stopCallback()
    var i = -1
    var dueNs = 0L
    val f = object : Choreographer.FrameCallback {
      override fun doFrame(frameTimeNanos: Long) {
        if (myGen != gen || cb !== this) return
        val p = panel ?: return
        if (i < 0 || frameTimeNanos >= dueNs - 2_000_000L) {
          i++
          if (i >= steps.size) {
            // natural end: BLACK, then onFinished
            p.light = TlLight.BLACK; p.invalidate()
            changes.add(TlChange(-1, TlLight.BLACK, toRealtime(frameTimeNanos)))
            cb = null
            finishCb = null
            onFinished()
            return
          }
          val s = steps[i]
          p.light = s.light; p.invalidate()
          changes.add(TlChange(i, s.light, toRealtime(frameTimeNanos)))
          dueNs = frameTimeNanos + s.holdMs * 1_000_000L
        }
        chor.postFrameCallback(this)
      }
    }
    cb = f
    finishCb = onFinished
    chor.postFrameCallback(f)
  }

  private var finishCb: (() -> Unit)? = null

  /** Ends the sequence early: BLACK at the next vsync, then onFinished (never after hide). */
  fun finishSequence(myGen: Int) {
    if (myGen != gen) return
    val done = finishCb ?: return
    finishCb = null
    stopCallback()
    val f = object : Choreographer.FrameCallback {
      override fun doFrame(frameTimeNanos: Long) {
        if (myGen != gen || cb !== this) return
        val p = panel ?: return
        p.light = TlLight.BLACK; p.invalidate()
        changes.add(TlChange(-1, TlLight.BLACK, toRealtime(frameTimeNanos)))
        cb = null
        done()
      }
    }
    cb = f
    chor.postFrameCallback(f)
  }

  /** hide() only if [ifGen] is still the current run: a late hide from an earlier run must not end a newer one. */
  fun hide(ifGen: Int) {
    if (ifGen != gen) return
    hide()
  }

  /** Idempotent: removes the panel, restores the window attributes, bumps gen. Safe from any trigger (main thread). */
  fun hide() {
    gen++
    stopCallback()
    finishCb = null
    panel?.let { p -> runCatching { (p.parent as? ViewGroup)?.removeView(p) } }
    val had = panel != null
    panel = null
    WindowLight.release(activity, OWNER)
    if (had) Log.i("GLINT_2L", "light {\"hidden\":true}")
  }

  private fun stopCallback() {
    cb?.let { chor.removeFrameCallback(it) }
    cb = null
  }

  /** Choreographer time is System.nanoTime(); the camera stamps REALTIME. The offset is sampled every callback. */
  private fun toRealtime(frameTimeNanos: Long) = frameTimeNanos + (SystemClock.elapsedRealtimeNanos() - System.nanoTime())

  private fun measure(halfWidthMm: Double, depthMm: Double, keepOutMm: Double): TlGeometry {
    val win = activity.window
    val dm = activity.resources.displayMetrics
    val (w, h) = if (Build.VERSION.SDK_INT >= 30) {
      val b = activity.windowManager.maximumWindowMetrics.bounds
      b.width() to b.height()
    } else dm.widthPixels to dm.heightPixels
    val pxPerMm = (if (dm.ydpi in 200f..700f) dm.ydpi else dm.densityDpi.toFloat()) / 25.4f
    // the cutout in display coordinates: the rect with the smallest top is the punch-hole
    @Suppress("DEPRECATION") val rects = (if (Build.VERSION.SDK_INT >= 29) win.windowManager.defaultDisplay.cutout?.boundingRects else null)
      ?: win.decorView.rootWindowInsets?.displayCutout?.boundingRects
    val top = rects?.filter { !it.isEmpty }?.minByOrNull { it.top }
    val camX: Float; val camY: Float
    if (top != null) {
      camX = top.exactCenterX()
      camY = top.bottom - top.width() / 2f
    } else {
      camX = w / 2f
      camY = 3.5f * pxPerMm
    }
    return TlGeometry(w, h, camX, camY, pxPerMm, (halfWidthMm * pxPerMm).toFloat(), (depthMm * pxPerMm).toFloat(),
      (keepOutMm * pxPerMm).toFloat(), top != null)
  }

  companion object { const val OWNER = "screenLight" }
}

/** Black, then the white band mask (or all white for FULL). Touches are recorded and consumed: the user's fingers
 *  are on the phone, so touching never cancels; Back does. */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
private class LightPanel(ctx: Context, val g: TlGeometry, touches: ConcurrentLinkedQueue<TlTouch>) : View(ctx) {
  var light = TlLight.BLACK
  private val white = Paint().apply { color = Color.WHITE; isAntiAlias = false }
  private val black = Paint().apply { color = Color.BLACK; isAntiAlias = false }
  private val loc = IntArray(2)

  init {
    setOnTouchListener { v, e ->
      if (e.actionMasked == MotionEvent.ACTION_DOWN || e.actionMasked == MotionEvent.ACTION_POINTER_DOWN) {
        v.getLocationOnScreen(loc)
        val i = e.actionIndex
        touches.add(TlTouch(e.getX(i) + loc[0], e.getY(i) + loc[1], SystemClock.elapsedRealtimeNanos()))
      }
      true
    }
  }

  override fun onDraw(c: Canvas) {
    c.drawColor(Color.BLACK)
    when (light) {
      TlLight.BLACK -> {}
      TlLight.FULL -> c.drawColor(Color.WHITE)
      TlLight.NEAR, TlLight.FAR -> {
        getLocationOnScreen(loc)
        val ox = -loc[0].toFloat(); val oy = -loc[1].toFloat()
        val r = if (light == TlLight.NEAR) g.nearRect else g.farRect
        val cy = if (light == TlLight.NEAR) g.camY else g.h - g.camY
        c.drawRect(r[0] + ox, r[1] + oy, r[2] + ox, r[3] + oy, white)
        c.drawCircle(g.camX + ox, cy + oy, g.keepOutPx, black)
      }
    }
  }
}
