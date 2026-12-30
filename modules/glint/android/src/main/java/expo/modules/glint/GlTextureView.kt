package expo.modules.glint

import android.content.Context
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES30
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.util.Log
import android.view.Choreographer
import android.view.Display
import android.view.TextureView
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A see-through TextureView with its own OpenGL ES 3 thread, for the liquid and the 3D room.
 *
 * Draws only when asked ([requestFrame], or while [Renderer.onGlFrame] returns true) and only while it is on screen.
 * Everything GL is thrown away with the surface and made again with the next one, so leaving a screen, the app switcher
 * and a lost context all take the same path. A failure never reaches the app: the view stays empty and says so.
 */
class GlTextureView(
  context: Context,
  name: String,
  /** Sharpness: buffer pixels for each dp, never more than the screen has. */
  @Volatile private var pxPerDp: Float,
  /** Shortest time between two frames. */
  @Volatile private var minFrameNs: Long,
  private val renderer: Renderer,
) : TextureView(context), TextureView.SurfaceTextureListener {

  /** Every call comes on the GL thread. */
  interface Renderer {
    /** A new context is current: make programs, textures and buffers. May throw. */
    fun onGlCreated()
    /** Draw one frame of [w] x [h] px. True = something still moves, so call again. May throw. */
    fun onGlFrame(w: Int, h: Int, nowNs: Long): Boolean
    /** The context is about to go, with everything made in it. */
    fun onGlGone()
    /** This phone can't draw it. No more calls follow. */
    fun onGlFailed(message: String)
  }

  private val thread = HandlerThread("glint-gl-$name", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
  private val gl = Handler(thread.looper)
  private val density = context.resources.displayMetrics.density
  private val tag = "GLINT_GL_$name"
  @Volatile private var shown = false
  /** the screen we are on, for [paceMs] */
  @Volatile private var screen: Display? = null

  // ---- GL thread only
  private var eglDisplay: EGLDisplay? = EGL14.EGL_NO_DISPLAY
  private var eglContext: EGLContext? = EGL14.EGL_NO_CONTEXT
  private var eglSurface: EGLSurface? = EGL14.EGL_NO_SURFACE
  private var eglConfig: EGLConfig? = null
  private var target: SurfaceTexture? = null
  private var viewW = 0
  private var viewH = 0
  private var bufW = 0
  private var bufH = 0
  private var scheduled = false
  private var lastFrameNs = 0L
  private var failures = 0
  private var broken = false
  /** Smoothed time between frames while moving without a break; 0 = not known yet. */
  var frameMs = 0.0; private set
  private var framesInRow = 0
  /** Mean time between frames over the last [MEAN_FRAMES] that moved; 0 = not known yet. GL thread. */
  var meanMs = 0.0; private set
  private var timedMs = 0.0
  private var timed = 0

  private val tick = Choreographer.FrameCallback { t -> onTick(t) }

  init {
    setOpaque(false)
    surfaceTextureListener = this
  }

  /** Runs [block] on the GL thread, then draws. Ignored after [release]. */
  fun queue(block: () -> Unit) {
    gl.post { block(); schedule() }
  }

  fun requestFrame() {
    gl.post { schedule() }
  }

  /** Runs [block] on the GL thread later, without drawing. */
  fun later(ms: Long, block: () -> Unit) {
    gl.postDelayed({ block() }, ms)
  }

  /** The view is gone for good. */
  fun release() {
    gl.post { close() }
    thread.quitSafely()
  }

  /** Fewer pixels when the phone can't keep up. GL thread. */
  fun lowerQuality(px: Float) {
    if (px >= pxPerDp) return
    pxPerDp = px
    forgetTiming()
    gl.post { target?.let { attach(it, viewW, viewH) } }
  }

  /** Buffer pixels for each dp, up or down; more than the screen has = all it has. Any thread. */
  fun setQuality(pxPerDp: Float) {
    gl.post {
      if (pxPerDp.isNaN() || pxPerDp <= 0f || pxPerDp == this.pxPerDp) return@post
      val same = bufferSize(viewW) to bufferSize(viewH)
      this.pxPerDp = pxPerDp
      forgetTiming()
      if (same != bufferSize(viewW) to bufferSize(viewH)) target?.let { attach(it, viewW, viewH) }
    }
  }

  /** Shortest time between two frames, up or down. Any thread. */
  fun setMinFrame(ns: Long) {
    minFrameNs = max(0L, ns)
    gl.post { forgetTiming() }
  }

  /** What we really draw with now. */
  fun quality(): Float = min(pxPerDp, density)

  /** Starts measuring [frameMs] and [meanMs] afresh, for example after work that was not drawing. GL thread. */
  fun forgetTiming() {
    frameMs = 0.0
    meanMs = 0.0
    framesInRow = 0
    timedMs = 0.0
    timed = 0
  }

  /** Time between two frames when nothing is late: what this screen's refresh rate and [setMinFrame] allow. */
  fun paceMs(): Double {
    val hz = runCatching { screen?.refreshRate }.getOrNull()?.takeIf { it >= 20f } ?: 60f
    val refresh = 1000.0 / hz
    return refresh * max(1.0, ceil(minFrameNs / 1e6 / refresh - 0.03))
  }

  // ---- main thread

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    shown = isVisible
    if (isVisible) requestFrame()
  }

  private fun bufferSize(px: Int): Int = max(1, (px * min(1f, pxPerDp / density)).roundToInt())

  override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
    screen = display
    st.setDefaultBufferSize(bufferSize(w), bufferSize(h))
    gl.post { attach(st, w, h) }
  }

  override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) = onSurfaceTextureAvailable(st, w, h)

  /** EGL has to let go first. False = we release the texture ourselves, on the GL thread, so the main thread never waits. */
  override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean = !gl.post {
    close()
    st.release()
  }

  override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}

  // ---- GL thread

  private fun attach(st: SurfaceTexture, w: Int, h: Int) {
    target = st
    viewW = w
    viewH = h
    open()
  }

  private fun open() {
    val st = target ?: return
    if (broken) return
    try {
      if (eglContext == EGL14.EGL_NO_CONTEXT) createContext()
      dropSurface()
      bufW = bufferSize(viewW)
      bufH = bufferSize(viewH)
      st.setDefaultBufferSize(bufW, bufH)
      val s = EGL14.eglCreateWindowSurface(eglDisplay, eglConfig, st, intArrayOf(EGL14.EGL_NONE), 0)
      if (s == null || s == EGL14.EGL_NO_SURFACE) error("no surface (${EGL14.eglGetError()})")
      eglSurface = s
      if (!EGL14.eglMakeCurrent(eglDisplay, s, s, eglContext)) error("make current (${EGL14.eglGetError()})")
      if (!created) {
        renderer.onGlCreated()
        created = true
      }
      schedule()
    } catch (e: Throwable) {
      fail(e)
    }
  }

  private var created = false

  private fun createContext() {
    val d = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    if (d == null || d == EGL14.EGL_NO_DISPLAY) error("no display")
    val version = IntArray(2)
    if (!EGL14.eglInitialize(d, version, 0, version, 1)) error("initialise (${EGL14.eglGetError()})")
    eglDisplay = d
    val want = intArrayOf(
      EGL14.EGL_RENDERABLE_TYPE, EGLExt.EGL_OPENGL_ES3_BIT_KHR,
      EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
      EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
      EGL14.EGL_NONE,
    )
    val found = arrayOfNulls<EGLConfig>(1)
    val n = IntArray(1)
    if (!EGL14.eglChooseConfig(d, want, 0, found, 0, 1, n, 0) || n[0] == 0) error("no OpenGL ES 3")
    eglConfig = found[0]
    val c = EGL14.eglCreateContext(
      d, eglConfig, EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE), 0,
    )
    if (c == null || c == EGL14.EGL_NO_CONTEXT) error("no context (${EGL14.eglGetError()})")
    eglContext = c
  }

  private fun dropSurface() {
    if (eglSurface == EGL14.EGL_NO_SURFACE) return
    EGL14.eglMakeCurrent(eglDisplay, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
    EGL14.eglDestroySurface(eglDisplay, eglSurface)
    eglSurface = EGL14.EGL_NO_SURFACE
  }

  private fun close() {
    target = null
    closeEgl()
  }

  private fun closeEgl() {
    if (created) runCatching { renderer.onGlGone() }
    created = false
    lastFrameNs = 0L
    if (eglDisplay == EGL14.EGL_NO_DISPLAY) return
    dropSurface()
    if (eglContext != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(eglDisplay, eglContext)
    eglContext = EGL14.EGL_NO_CONTEXT
    EGL14.eglReleaseThread()
    // Android counts eglInitialize calls, so this doesn't touch the display other views draw with.
    EGL14.eglTerminate(eglDisplay)
    eglDisplay = EGL14.EGL_NO_DISPLAY
    eglConfig = null
  }

  private fun fail(e: Throwable) {
    Log.e(tag, "can't draw", e)
    broken = true
    closeEgl()
    runCatching { renderer.onGlFailed(e.message ?: e.javaClass.simpleName) }
  }

  private fun schedule() {
    if (scheduled || broken || !shown || !created || eglSurface == EGL14.EGL_NO_SURFACE) return
    scheduled = true
    Choreographer.getInstance().postFrameCallback(tick)
  }

  private fun onTick(t: Long) {
    scheduled = false
    if (broken || !created || eglSurface == EGL14.EGL_NO_SURFACE) return
    val gap = t - lastFrameNs
    if (gap < minFrameNs) { schedule(); return }
    if (framesInRow > 2 && gap < 500_000_000L) {
      val ms = gap / 1e6
      frameMs = if (frameMs == 0.0) ms else frameMs + 0.08 * (ms - frameMs)
      timedMs += ms
      if (++timed == MEAN_FRAMES) { meanMs = timedMs / timed; timedMs = 0.0; timed = 0 }
    }
    lastFrameNs = t
    try {
      val more = renderer.onGlFrame(bufW, bufH, t)
      if (EGL14.eglSwapBuffers(eglDisplay, eglSurface)) failures = 0 else swapFailed(EGL14.eglGetError())
      if (more) { framesInRow++; schedule() } else { framesInRow = 0; frameMs = 0.0 }
    } catch (e: Throwable) {
      fail(e)
    }
  }

  /** A lost context or window: make everything again, but not for ever. */
  private fun swapFailed(code: Int) {
    Log.w(tag, "swap failed ($code)")
    if (++failures > 3) error("swap failed ($code)")
    closeEgl()
    open()
  }

  private companion object {
    const val MEAN_FRAMES = 30
  }
}

/** A shader program with its uniforms by name. GL thread, with a current context. */
class GlProgram(vertex: String, fragment: String) {
  val id: Int = GLES30.glCreateProgram()
  private val places = HashMap<String, Int>()

  init {
    val vs = shader(GLES30.GL_VERTEX_SHADER, vertex)
    val fs = shader(GLES30.GL_FRAGMENT_SHADER, fragment)
    GLES30.glAttachShader(id, vs)
    GLES30.glAttachShader(id, fs)
    GLES30.glLinkProgram(id)
    val ok = IntArray(1)
    GLES30.glGetProgramiv(id, GLES30.GL_LINK_STATUS, ok, 0)
    if (ok[0] == 0) error("link: ${GLES30.glGetProgramInfoLog(id)}")
    GLES30.glDeleteShader(vs)
    GLES30.glDeleteShader(fs)
  }

  private fun shader(type: Int, source: String): Int {
    val s = GLES30.glCreateShader(type)
    GLES30.glShaderSource(s, source)
    GLES30.glCompileShader(s)
    val ok = IntArray(1)
    GLES30.glGetShaderiv(s, GLES30.GL_COMPILE_STATUS, ok, 0)
    if (ok[0] == 0) error("shader: ${GLES30.glGetShaderInfoLog(s)}")
    return s
  }

  fun use() = GLES30.glUseProgram(id)

  /** -1 (ignored by OpenGL) when the compiler dropped the uniform. */
  fun at(name: String): Int = places.getOrPut(name) { GLES30.glGetUniformLocation(id, name) }

  fun set(name: String, x: Double) = GLES30.glUniform1f(at(name), x.toFloat())
  fun set(name: String, x: Double, y: Double) = GLES30.glUniform2f(at(name), x.toFloat(), y.toFloat())
  fun set(name: String, x: Double, y: Double, z: Double) = GLES30.glUniform3f(at(name), x.toFloat(), y.toFloat(), z.toFloat())
  fun set(name: String, x: Double, y: Double, z: Double, w: Double) = GLES30.glUniform4f(at(name), x.toFloat(), y.toFloat(), z.toFloat(), w.toFloat())
  fun set(name: String, v: FloatArray) = GLES30.glUniform1fv(at(name), v.size, v, 0)
}

/** One value on a spring (mass 1): the same closed form as src/r3/springMath.ts, so native and JS move alike. */
class GlSpring(private val stiffness: Double, private val damping: Double, start: Double = 0.0, private val eps: Double = 1e-3) {
  var x = start; private set
  var target = start; private set
  private var v = 0.0
  private var k = stiffness
  private var c = damping

  val moving get() = x != target || v != 0.0

  fun to(value: Double) {
    target = value
    k = stiffness
    c = damping
  }

  /** Lets go with speed [speed] towards [value]; a finger's own spring until the next [to]. */
  fun fling(value: Double, speed: Double, stiffness: Double, damping: Double) {
    target = value
    v = speed
    k = stiffness
    c = damping
  }

  fun jump(value: Double) {
    x = value
    target = value
    v = 0.0
  }

  /** Moves everything by [by] without a stop: something else (the phone in the hand) carries the value along. */
  fun shift(by: Double) {
    x += by
    target += by
  }

  /** Starts at [from] at rest, towards [value]. */
  fun start(from: Double, value: Double) {
    x = from
    v = 0.0
    to(value)
  }

  fun step(dt: Double) {
    if (!moving || dt <= 0) return
    val w0 = sqrt(k)
    val zeta = c / (2 * w0)
    val d0 = x - target
    if (zeta < 1) {
      val w1 = w0 * sqrt(1 - zeta * zeta)
      val e = exp(-zeta * w0 * dt)
      val b = (v + zeta * w0 * d0) / w1
      val s = sin(w1 * dt)
      val q = cos(w1 * dt)
      x = target + e * (d0 * q + b * s)
      v = e * ((b * w1 - zeta * w0 * d0) * q - (d0 * w1 + zeta * w0 * b) * s)
    } else {
      val e = exp(-w0 * dt)
      val b = v + w0 * d0
      x = target + e * (d0 + b * dt)
      v = e * (b - w0 * (d0 + b * dt))
    }
    if (abs(x - target) < eps && abs(v) < eps * 10) jump(target)
  }
}

/** 72 directions of 5 degrees from the native 36 bins or from 72 numbers. Missing or empty = [fallback]. */
internal fun coverage72(values: List<Double>?, fallback: Float): FloatArray {
  val n = values?.size ?: 0
  return FloatArray(72) { i ->
    if (values == null || n == 0) fallback
    else values[i * n / 72].let { if (it.isNaN()) 0f else it.toFloat().coerceIn(0f, 1f) }
  }
}
