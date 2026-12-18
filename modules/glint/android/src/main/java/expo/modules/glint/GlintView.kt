package expo.modules.glint

import android.content.Context
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.Looper
import android.view.TextureView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/** Camera preview + scan controller, exposed to React as <GlintCameraView/>. */
class GlintView(context: Context, appContext: AppContext) : ExpoView(context, appContext), GlintCamera.Listener {
  private val onState by EventDispatcher()
  private val onProgress by EventDispatcher()
  private val onViewCaptured by EventDispatcher()
  private val onScanComplete by EventDispatcher()
  private val onCameraError by EventDispatcher()

  private val main = Handler(Looper.getMainLooper())
  private val texture = TextureView(context)
  private var camera: GlintCamera? = null
  private var active = true
  private var surfaceReady = false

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
    if (active) maybeOpen() else camera?.close()
  }

  private fun maybeOpen() {
    if (!active || !surfaceReady) return
    val cam = camera ?: GlintCamera(context, this).also { camera = it }
    cam.facing = facing
    cam.setPreviewTorch(previewTorch)
    cam.setIrDetect(irDetect)
    if (findTarget != null) cam.setFindTarget(findTarget, findPos?.getOrNull(0)?.toInt() ?: 120, findPos?.getOrNull(1)?.toInt() ?: 120)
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

  fun destroy() {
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
  override fun camError(message: String) = main.post { onCameraError(mapOf("message" to message)) }.let {}
}
