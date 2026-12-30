package expo.modules.glint

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.TextureView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayOutputStream

/** Camera preview + scan controller, exposed to React as <GlintCameraView/>. */
class GlintView(context: Context, appContext: AppContext) : ExpoView(context, appContext), GlintCamera.Listener {
  private val onState by EventDispatcher()
  private val onProgress by EventDispatcher()
  private val onViewCaptured by EventDispatcher()
  private val onScanComplete by EventDispatcher()
  private val onCameraError by EventDispatcher()
  private val onDarkTrigger by EventDispatcher()
  private val onTwoLightComplete by EventDispatcher()

  private val main = Handler(Looper.getMainLooper())
  private val texture = TextureView(context)
  private var camera: GlintCamera? = null
  private var active = true
  private var surfaceReady = false
  /** The app is in the background: the camera (and torch) must be off, whatever JS last asked for. */
  private var paused = false
  /** Times of the automatic reopens after a lost camera, so a broken camera isn't retried for ever. */
  private val reopens = ArrayDeque<Long>()
  private val reopen = Runnable { maybeOpen() }
  /** The screen as a light (two-light bands, Lights-off FULL white). Created on first use; main thread only. */
  private var light: ScreenLight? = null
  /** ScreenLight generation of the running screen-mode Lights-off test (its darkScreen() calls must match it). */
  private var darkLightGen = -1
  private var tlRunning = false
  /** ScreenLight generation of the last two-light run started here: results tagged with another gen are stale. */
  private var tlGen = -1

  init {
    addView(texture, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    texture.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
        surfaceReady = true
        maybeOpen()
      }
      override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) = fitPreview()
      override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
        surfaceReady = false
        hideLight()
        camera?.close()
        return true
      }
      override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }
  }

  private var facing = "back"
  private var previewTorch = false
  private var irDetect = false
  private var zoom = 1f

  fun setIrDetect(on: Boolean) {
    irDetect = on
    camera?.setIrDetect(on)
  }

  private var findTarget: String? = null
  private var findPos: List<Double>? = null

  fun setFindTarget(uri: String?) {
    findTarget = uri
    applyFindTarget()
  }

  fun setFindTargetPos(pos: List<Double>?) {
    findPos = pos
    applyFindTarget()
  }

  private fun applyFindTarget() {
    val p = findPos
    camera?.setFindTarget(findTarget, p?.getOrNull(0)?.toInt() ?: 120, p?.getOrNull(1)?.toInt() ?: 120)
  }

  private var findScene: SceneLock.Scene? = null

  internal fun setFindScene(scene: SceneLock.Scene?) {
    findScene = scene
    camera?.setFindScene(scene)
  }

  fun setFacing(value: String) {
    val f = if (value == "front") "front" else "back"
    if (f == facing) return
    facing = f
    camera?.let { it.close(); it.facing = f }
    maybeOpen()
  }

  fun setPreviewTorch(on: Boolean) {
    previewTorch = on
    camera?.setPreviewTorch(on)
  }

  fun setZoom(z: Double) {
    zoom = z.toFloat()
    camera?.setZoom(zoom)
  }

  fun setActive(value: Boolean) {
    if (value == active) return
    active = value
    if (!active) hideLight() // screen blur: never leave the white panel or the brightness override behind
    main.removeCallbacks(reopen)
    if (active) { reopens.clear(); maybeOpen() } else camera?.close()
  }

  /** Home, screen lock, app switcher: let go of the camera and the torch, and take them back on return. Main thread. */
  fun setPaused(value: Boolean) {
    if (value == paused) return
    paused = value
    main.removeCallbacks(reopen)
    if (paused) { hideLight(); camera?.close() } else { reopens.clear(); maybeOpen() }
  }

  /** Another app took the camera, or it failed: try again twice, then leave it to the user. */
  private fun reopenSoon(): Boolean {
    val now = android.os.SystemClock.elapsedRealtime()
    while (reopens.isNotEmpty() && now - reopens.first() > REOPEN_WINDOW_MS) reopens.removeFirst()
    if (!active || paused || !surfaceReady || reopens.size >= MAX_REOPENS) return false
    reopens.addLast(now)
    main.removeCallbacks(reopen)
    main.postDelayed(reopen, REOPEN_DELAY_MS * reopens.size)
    return true
  }

  private fun maybeOpen() {
    if (!active || paused || !surfaceReady) return
    val cam = camera ?: GlintCamera(context, this).also { camera = it }
    cam.facing = facing
    cam.setPreviewTorch(previewTorch)
    cam.setIrDetect(irDetect)
    if (findTarget != null) cam.setFindTarget(findTarget, findPos?.getOrNull(0)?.toInt() ?: 120, findPos?.getOrNull(1)?.toInt() ?: 120)
    if (findScene != null) cam.setFindScene(findScene)
    cam.setZoom(zoom)
    cam.open(texture.surfaceTexture!!)
    main.post { fitPreview() }
  }

  /** Centre-crop the portrait preview so it fills the view without stretching. */
  private fun fitPreview() {
    val cam = camera ?: return
    val vw = texture.width.toFloat()
    val vh = texture.height.toFloat()
    if (vw == 0f || vh == 0f) return
    val rotated = cam.sensorOrientation % 180 != 0
    val contentAspect = if (rotated) cam.frameSize.height.toFloat() / cam.frameSize.width
    else cam.frameSize.width.toFloat() / cam.frameSize.height
    val viewAspect = vw / vh
    val (cw, ch) = if (viewAspect > contentAspect) vw to vw / contentAspect else vh * contentAspect to vh
    val m = Matrix()
    m.setScale(cw / vw, ch / vh, vw / 2, vh / 2)
    texture.setTransform(m)
  }

  fun startScan(o: GlintCamera.ScanOptions) {
    val cam = camera
    if (cam == null || !active || !surfaceReady || !cam.startScan(o)) {
      throw CodedException("E_NOT_READY", "Camera not ready", null)
    }
  }

  fun cancelScan() {
    camera?.cancelScan()
  }

  fun finishScan() {
    camera?.finishNow()
  }

  fun skipPicture(all: Boolean) {
    camera?.skipPicture(all)
  }

  fun dropPicture() {
    camera?.dropPicture()
  }

  fun startFloor(whole: Boolean) {
    camera?.startFloor(whole)
  }

  fun skipFloor() {
    camera?.skipFloor()
  }

  // ---- Lights-off test (docs/DARK_TRIGGER.md §4.2)

  fun darkStart(o: GlintCamera.DarkOptions) {
    val cam = camera
    if (cam == null || !active || !surfaceReady) throw CodedException("E_NOT_READY", "Camera not ready", null)
    if (o.stimulus == "screen") {
      // review 2: shown from arming on (black, brightness 1.0, bars hidden) so the brightness ramp ends before dark
      val l = ensureLight() ?: throw CodedException("E_NO_ACTIVITY", "No activity for the screen light", null)
      l.show()
      darkLightGen = l.gen
      l.hold(TlLight.BLACK, darkLightGen)
    }
    if (!cam.startDark(o)) {
      hideLight()
      throw CodedException("E_NOT_READY", "Camera not ready", null)
    }
  }

  fun darkStimulus(on: Boolean) {
    camera?.setDarkStimulus(on)
  }

  /** Screen mode: FULL white or BLACK at the next vsync; that vsync time is the ack {kind:'screen'}. */
  fun darkScreen(on: Boolean) {
    val l = light ?: return
    if (darkLightGen < 0 || l.gen != darkLightGen) return
    l.hold(if (on) TlLight.FULL else TlLight.BLACK, darkLightGen) { ch ->
      val t = ch.tNs / 1e6
      onDarkTrigger(mapOf("kind" to "screen", "on" to on, "t" to t))
      camera?.noteDarkScreen(on, t)
    }
  }

  fun darkStop() {
    camera?.stopDark("user")
    if (darkLightGen >= 0) hideLight()
  }

  /** Activity paused: stop the run natively too, in case JS is already suspended. */
  fun darkBackground() {
    camera?.stopDark("background")
    if (darkLightGen >= 0) hideLight()
  }

  // ---- two-light lens test (docs/TWO_LIGHT.md §4)

  fun startTwoLight(o: GlintCamera.TwoLightOptions) {
    val cam = camera
    if (cam == null || !active || !surfaceReady) throw CodedException("E_NOT_READY", "Camera not ready", null)
    if (facing != "front") throw CodedException("E_NOT_FRONT", "Two-light test needs the front camera", null)
    val l = ensureLight() ?: throw CodedException("E_NO_ACTIVITY", "No activity for the screen light", null)
    val v = o.validated()
    val g = l.show(v.halfWidthMm, v.depthMm, v.keepOutMm)
    val gen = l.gen
    l.hold(TlLight.BLACK, gen) // countdown
    tlRunning = true
    tlGen = gen
    if (!cam.startTwoLight(v, l, g, gen)) {
      tlRunning = false
      hideLight()
      throw CodedException("E_NOT_READY", "Camera not ready", null)
    }
  }

  fun cancelTwoLight() {
    camera?.cancelTwoLight()
    if (tlRunning) { tlRunning = false; hideLight() }
  }

  /**
   * What the camera shows now, round (x, y) (0..1 of the whole upright frame, as in the infrared marks): a JPEG data URI, or
   * null when there is no picture. getBitmap leaves out our own crop (setTransform), so this is the frame itself.
   */
  fun previewPhoto(x: Double, y: Double): String? {
    val cam = camera ?: return null
    if (!active || paused || !surfaceReady || !cam.isOpen) return null
    val turned = cam.sensorOrientation % 180 != 0
    val w = if (turned) cam.frameSize.height else cam.frameSize.width
    val h = if (turned) cam.frameSize.width else cam.frameSize.height
    if (w <= 0 || h <= 0) return null
    val frame = texture.getBitmap(w, h) ?: return null
    val side = minOf(w, h) / 2
    val left = (x * w - side / 2).toInt().coerceIn(0, w - side)
    val top = (y * h - side / 2).toInt().coerceIn(0, h - side)
    val crop = Bitmap.createBitmap(frame, left, top, side, side)
    val out = ByteArrayOutputStream()
    crop.compress(Bitmap.CompressFormat.JPEG, 90, out)
    if (crop !== frame) crop.recycle()
    frame.recycle()
    return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  }

  private fun ensureLight(): ScreenLight? {
    val act = appContext.currentActivity ?: return null
    return light ?: ScreenLight(act).also { light = it }
  }

  private fun hideLight() {
    light?.hide()
    darkLightGen = -1
  }

  override fun onDetachedFromWindow() {
    hideLight()
    super.onDetachedFromWindow()
  }

  fun destroy() {
    main.removeCallbacks(reopen)
    hideLight()
    camera?.release()
    camera = null
  }

  /** Event payloads can't carry null values at the top level: drop them. */
  @Suppress("UNCHECKED_CAST")
  private fun clean(m: Map<String, Any?>): Map<String, Any> = m.filterValues { it != null } as Map<String, Any>

  // ---- GlintCamera.Listener (called on the camera thread) -> JS events on the main thread
  override fun camState(state: String, message: String) =
    main.post { onState(mapOf("state" to state, "message" to message)) }.let {}
  override fun camProgress(data: Map<String, Any?>) = main.post { onProgress(clean(data)) }.let {}
  override fun camView(data: Map<String, Any?>) = main.post { onViewCaptured(clean(data)) }.let {}
  override fun camComplete(data: Map<String, Any?>) = main.post { onScanComplete(clean(data)) }.let {}
  override fun camWindow() = appContext.currentActivity?.window
  override fun camError(message: String): Unit = main.post {
    hideLight()
    val closed = camera?.isOpen != true
    val retrying = closed && reopenSoon()
    onCameraError(mapOf("message" to message, "closed" to closed, "retrying" to retrying))
  }.let {}
  override fun camDark(data: Map<String, Any?>) = main.post {
    if (data["kind"] == "stopped" && darkLightGen >= 0) hideLight()
    onDarkTrigger(clean(data))
  }.let {}
  override fun camTwoLight(gen: Int, data: Map<String, Any?>) = main.post {
    // A late result of an earlier run (Back while it was analysing, then Start again): it must neither end the new
    // run's light nor reach JS as the new run's result.
    if (gen != tlGen) return@post
    if (tlRunning) { tlRunning = false; light?.hide(gen) }
    onTwoLightComplete(clean(data))
  }.let {}

  private companion object {
    const val MAX_REOPENS = 2
    const val REOPEN_WINDOW_MS = 30_000L
    const val REOPEN_DELAY_MS = 600L
  }
}
