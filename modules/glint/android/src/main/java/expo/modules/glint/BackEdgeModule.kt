package expo.modules.glint

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.Choreographer
import android.view.ViewGroup
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.abs
import kotlin.math.min

/**
 * The liquid edge of the back gesture (design screen 100): it follows Android's own predictive back progress and goes back when
 * the swipe is given up. It decides nothing. Back itself is handed on to whoever had it before (React Native, so BackHandler).
 *
 * Only from Android 16 on, with gesture navigation. Before that predictive back stays switched off (plugins/withBackEdge.js),
 * because React Native has no callback of its own there to hand back on to. Then nothing is drawn, and back works as it did.
 */
class BackEdgeModule : Module() {
  private var callback: EdgeCallback? = null
  @Volatile private var wanted = false

  override fun definition() = ModuleDefinition {
    Name("GlintBackEdge")

    Function("watch") { on: Boolean ->
      wanted = on
      update()
    }

    // React Native's callback leaves the dispatcher when the app is hidden, and comes back as the last one, which gets the whole
    // gesture. So this one goes behind it again. The activity may be a new one, too.
    OnActivityEntersForeground { update() }

    OnActivityDestroys { detach() }

    OnDestroy {
      wanted = false
      val c = callback
      callback = null
      c?.activity?.runOnUiThread { c.stop() }
    }
  }

  private fun update() {
    val activity = appContext.currentActivity as? ComponentActivity ?: return
    activity.runOnUiThread {
      detach()
      if (wanted && handsOn(activity)) callback = EdgeCallback(activity).also { activity.onBackPressedDispatcher.addCallback(it) }
    }
  }

  /** The same question ReactActivity asks before it adds its callback. Without that one, handing back on would close the app. */
  private fun handsOn(activity: ComponentActivity) =
    Build.VERSION.SDK_INT >= 36 && activity.applicationInfo.targetSdkVersion >= 36

  private fun detach() {
    callback?.stop()
    callback = null
  }
}

private class EdgeCallback(val activity: ComponentActivity) : OnBackPressedCallback(true) {
  private val edge = LiquidEdge(activity.resources.displayMetrics.density)
  private val overlay = (activity.window.decorView as? ViewGroup)?.overlay

  override fun handleOnBackStarted(backEvent: BackEventCompat) = follow(backEvent)

  override fun handleOnBackProgressed(backEvent: BackEventCompat) = follow(backEvent)

  override fun handleOnBackCancelled() = edge.to(0f)

  override fun handleOnBackPressed() {
    edge.to(0f)
    // Hand it on: with this one switched off, the dispatcher gives it to the next in line
    isEnabled = false
    try {
      activity.onBackPressedDispatcher.onBackPressed()
    } finally {
      isEnabled = true
    }
  }

  fun stop() {
    remove()
    edge.drop()
  }

  private fun follow(e: BackEventCompat) {
    val side = e.swipeEdge
    if (side != BackEventCompat.EDGE_LEFT && side != BackEventCompat.EDGE_RIGHT) return
    if (!ValueAnimator.areAnimatorsEnabled()) return // "Remove animations"
    if (edge.shown.not()) {
      val decor = activity.window.decorView
      edge.setBounds(0, 0, decor.width, decor.height)
      overlay?.add(edge)
      edge.begin(e.touchY, side == BackEventCompat.EDGE_RIGHT) { overlay?.remove(edge) }
    }
    edge.to(min(1.1f, e.progress))
  }
}

/** The design's shape and springs: up to 52 dp wide and 192 high, 420/36 behind the finger and 260/24 on the way back. */
private class LiquidEdge(private val dp: Float) : Drawable(), Choreographer.FrameCallback {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF2EE592.toInt() }
  private val path = Path()
  private var x = 0f
  private var v = 0f
  private var target = 0f
  private var y = 0f
  private var right = false
  private var last = 0L
  private var gone: (() -> Unit)? = null
  var shown = false
    private set

  fun begin(touchY: Float, fromRight: Boolean, onGone: () -> Unit) {
    val half = 96 * dp
    y = touchY.coerceIn(half, maxOf(half, bounds.height() - half))
    right = fromRight
    x = 0f
    v = 0f
    gone = onGone
    shown = true
    last = 0L
    Choreographer.getInstance().postFrameCallback(this)
  }

  fun to(amount: Float) {
    target = amount
  }

  fun drop() {
    Choreographer.getInstance().removeFrameCallback(this)
    if (!shown) return
    shown = false
    gone?.invoke()
    gone = null
  }

  override fun doFrame(now: Long) {
    if (!shown) return
    var left = if (last == 0L) 0.016f else min(0.05f, (now - last) / 1e9f)
    last = now
    val (stiffness, damping) = if (target > 0f) 420f to 36f else 260f to 24f
    while (left > 0f) {
      val dt = min(left, 0.004f)
      v += (stiffness * (target - x) - damping * v) * dt
      x += v * dt
      left -= dt
    }
    if (target == 0f && abs(x) < 0.01f && abs(v) < 0.05f) return drop()
    invalidateSelf()
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun draw(canvas: Canvas) {
    val amount = x.coerceIn(0f, 1.15f)
    if (amount <= 0.01f) return
    val from = if (right) bounds.width().toFloat() else 0f
    val w = (8 + 44 * amount) * dp * if (right) -1 else 1
    path.rewind()
    path.moveTo(from, y - 96 * dp)
    path.cubicTo(from, y - 44 * dp, from + w, y - 36 * dp, from + w, y)
    path.cubicTo(from + w, y + 36 * dp, from, y + 44 * dp, from, y + 96 * dp)
    path.close()
    paint.alpha = (255 * min(1f, amount * 3)).toInt()
    canvas.drawPath(path, paint)
  }

  override fun setAlpha(alpha: Int) = Unit

  override fun setColorFilter(filter: ColorFilter?) = Unit

  @Deprecated("Deprecated in Java")
  override fun getOpacity() = PixelFormat.TRANSLUCENT
}
