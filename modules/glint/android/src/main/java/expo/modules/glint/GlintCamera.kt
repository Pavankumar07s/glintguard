package expo.modules.glint

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.Context
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.hardware.camera2.*
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.Range
import android.util.Size
import android.view.Surface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * Owns the Camera2 pipeline for GlintGuard. All state is touched on the camera thread only.
 *
 * PREVIEW  : auto-exposure preview, torch off (YUV reader not attached: saves CPU/battery).
 * METERING : AF trigger, wait for AF locked + AE converged (fallback timeout), torch off.
 * SCANNING : exposure / white balance / focus frozen; repeating burst [ON x R, OFF x R].
 *            Frames are labelled by request phase (lag 0 on per-frame-control devices, else
 *            estimated from brightness). Frames near a torch switch are dropped on both sides
 *            (rolling shutter bleed). Per cycle the sharpest lit + unlit frames form a pair; a pair
 *            becomes a view when the phone is steady and has turned >= stepDeg (yaw) since the last.
 *
 * FLOOR    : after a room scan, only with `floor` in its options (FloorLap.kt): torch steadily on, the turn's focus and white
 *            balance, for one more turn with the phone tilted down. [endFloor] is the only way out of it, back to PREVIEW.
 *
 * DARK     : Lights-off test (docs/DARK_TRIGGER.md): exposure fixed while arming, every frame through IrDetector,
 *            samples batched to JS; the rear torch is switched by the request and acked at onCaptureStarted.
 * TL_*     : two-light lens test (docs/TWO_LIGHT.md): front camera, exposure locked under the near band, the screen
 *            (ScreenLight) steps BLACK / NEAR / FAR; frames are labelled by the recorded vsync times and averaged per cycle.
 *
 * Every async callback carries the generation it was started in; anything stale is ignored, so
 * close / reopen / cancel / restart in any order cannot crash or leak the device.
 */
class GlintCamera(
  private val context: Context,
  private val listener: Listener,
) {
  interface Listener {
    fun camState(state: String, message: String)
    fun camProgress(data: Map<String, Any?>)
    fun camView(data: Map<String, Any?>)
    fun camComplete(data: Map<String, Any?>)
    fun camError(message: String)
    /** The window the preview is in, to measure how smoothly it is drawn. Null = not known. */
    fun camWindow(): android.view.Window?
    /** Lights-off test events (docs/DARK_TRIGGER.md §5 DarkEvent) */
    fun camDark(data: Map<String, Any?>)
    /** two-light test result (docs/TWO_LIGHT.md §5 TwoLightCompleteEvent); [gen] = the run's ScreenLight generation */
    fun camTwoLight(gen: Int, data: Map<String, Any?>)
  }

  /** docs/TWO_LIGHT.md §4. Lit / dark step lengths are planned upper bounds (Choreographer is only ever late). */
  data class TwoLightOptions(
    val targetCycles: Int = 4,
    val maxCycles: Int = 6,
    val countdownMs: Int = 3000,
    val litMs: Int = 300,
    val darkMs: Int = 233,
    val evBias: Double = -1.0,
    val halfWidthMm: Double = 25.0,
    val depthMm: Double = 12.0,
    val keepOutMm: Double = 4.0,
    val export: Boolean = false,
    val diagnostic: Boolean = false,
  ) {
    fun validated(): TwoLightOptions {
      val t = targetCycles.coerceIn(1, 12)
      return copy(
        targetCycles = t, maxCycles = maxCycles.coerceIn(t, 16), countdownMs = countdownMs.coerceIn(0, 10_000),
        litMs = litMs.coerceIn(100, 1000), darkMs = darkMs.coerceIn(100, 1000), evBias = evBias.coerceIn(-3.0, 1.0),
        halfWidthMm = halfWidthMm.coerceIn(5.0, 40.0), depthMm = depthMm.coerceIn(3.0, 40.0), keepOutMm = keepOutMm.coerceIn(1.0, 15.0),
      )
    }
  }

  /** docs/DARK_TRIGGER.md §4.2. stimulus "torch" (rear) or "screen" (front + ScreenLight). listen: mic, Later. */
  data class DarkOptions(
    val stimulus: String = "torch",
    val exposureNs: Long = 20_000_000L,
    val iso: Int = 800,
    val afLock: Boolean = true,
    val listen: Boolean = false,
  )

  data class ScanOptions(
    val views: Int = 5,
    val stepDeg: Double = 4.0,
    val runLength: Int = 4,          // frames per torch state in the burst
    val dropFirst: Int = 1,          // frames dropped after each torch switch (the last one is dropped too)
    val evBias: Double = -1.0,       // exposure relative to metered (torch off)
    val maxSeconds: Double = 20.0,
    val stableRadPerSec: Double = 0.15,
    val export: Boolean = true,
    val diagnostic: Boolean = false, // also return per-frame records
    val zoomRatio: Float = 1f,
    val room: Boolean = false,       // room scan: turn in place, views stream into RoomProcessor
    val sensitivity: String = "standard",
    val picture: Boolean = false,    // room scan: also paint a picture of the room (RoomPicture) and keep it in the vault
    val floor: Boolean = false,      // room scan, Developer: offer a lap with the phone tilted down after the turn (FloorLap)
  ) {
    fun validated() = copy(
      views = if (room) 1000 else views.coerceIn(1, 12),
      stepDeg = stepDeg.coerceIn(0.0, 30.0),
      runLength = runLength.coerceIn(2, 15),
      dropFirst = dropFirst.coerceIn(0, runLength.coerceIn(2, 15) - 1),
      evBias = evBias.coerceIn(-4.0, 2.0),
      maxSeconds = maxSeconds.coerceIn(2.0, 240.0),
      stableRadPerSec = stableRadPerSec.coerceIn(0.01, 5.0),
      zoomRatio = zoomRatio.coerceIn(1f, 10f),
    )
  }

  private val tag = "GlintCamera"
  private val cm = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
  private val thread = HandlerThread("glint-camera").apply { start() }
  private val handler = Handler(thread.looper)
  /** ScreenLight lives on the main thread (docs/TWO_LIGHT.md review 7). */
  private val main = Handler(Looper.getMainLooper())
  private val exportExecutor = Executors.newSingleThreadExecutor()
  private val motion = MotionTracker(context)
  private val orientation = OrientationTracker(context)
  private var room: RoomProcessor? = null
  private var roomViews = 0
  /** Picture of the room, painted beside the analysis from the same views. Null = not asked for. */
  private var picture: RoomPicture? = null
  /** The sharp one (docs/ROOMVIEW.md), from the same frames. Null = not asked for, or `room.sharp` is off. */
  private var pano: RoomPano? = null
  /** Dev, "Save scans on this phone": the raw views of a room sweep. Null = off, the normal case. */
  private var recorder: RoomRecorder? = null
  /** The floor lap that has the camera now (mode "floor"). Null = none, the normal case. Changed on the camera thread only. */
  @Volatile private var lap: FloorLap? = null
  private var laps = 0
  /** Why the last turn got no lap, in the words of FloorWhy (Glint.types.ts). Camera thread only. */
  private var noLap: String? = null
  /** Rolling shutter: from the first to the last row's exposure, as the scan's first frame reports it. */
  private var skewNs = 0L
  /** Orientation when the chosen torch-on frame of this cycle arrived (glint pixels live in that frame). */
  private var bestLitMatrix: FloatArray? = null
  /** Camera bearing of the last room view: steps are measured as the real turn, not gyro yaw. */
  private var lastViewBearing: Double? = null
  /** Focal length in px for the 1280-wide sensor stream (same for the upright frame). */
  @Volatile private var focalPx = 1000.0
  /** False = this phone didn't say what focalPx is made of, so it is a guess: a close-up then stores none. */
  private var focalKnown = false

  private var chars: CameraCharacteristics? = null
  private var cameraId: String? = null
  private var caps: CamCaps? = null
  private var device: CameraDevice? = null
  private var session: CameraCaptureSession? = null
  private var reader: ImageReader? = null
  private var previewSurface: Surface? = null
  @Volatile var frameSize = Size(1280, 960); private set
  @Volatile var sensorOrientation = 90; private set

  /** Bumped by every open/close/teardown; stale device/session callbacks compare against it. */
  private var gen = 0
  /** Bumped by every scan start/cancel/finish/teardown; stale timers compare against it. */
  private var scanGen = 0
  private var released = false
  private var pendingOpen = false
  /** open() was called while an earlier open had not answered yet: open again on this texture when it has. Null = no. */
  private var wanted: SurfaceTexture? = null

  @Volatile private var lastResult: TotalCaptureResult? = null
  private var lastLockedResult: TotalCaptureResult? = null

  // ---- scan state
  @Volatile private var mode = "idle"
  private var opts = ScanOptions()
  private var scan: Scan? = null
  private var scanStartNs = 0L
  private var frameIdx = 0
  private var lag = -1
  private var lastPh = -1
  private var captureNoted = false
  private var activeLens: String? = null
  private var lensSwitches = 0
  private val calib = ArrayList<Pair<Int, Float>>()
  private val pendingPhase = HashMap<Long, Int>()
  private val flashStates = HashMap<Long, Int>()
  private val diag = ArrayList<Map<String, Any?>>()
  private var scratch = ByteArray(0)
  private var bestLit = ByteArray(0); private var bestLitScore = -1f; private var bestLitMeta: JSONObject? = null
  /** Second torch-on frame of the cycle (luma only, chroma kept neutral): lets the pipeline tell a reflection
   *  (same in both torch-on frames) from a screen / flickering light (changes on its own). */
  private var litAlt = ByteArray(0); private var haveLitAlt = false
  private var bestUnlit = ByteArray(0); private var bestUnlitScore = -1f; private var bestUnlitMeta: JSONObject? = null
  private var cycleMaxSpeed = 0.0
  private var lockedExposureNs = 0L
  private var lockedIso = 0
  private var lockedFocus = 0f
  /** "back" (torch scan) or "front" (infrared check). Set before open(). */
  @Volatile var facing = "back"
  /** Torch while framing (preview only; scans pulse it themselves). */
  @Volatile private var previewTorch = false
  /** Infrared screen: analyse preview frames for IR LEDs and report marks live. */
  @Volatile private var irDetect = false
  private val ir = IrDetector()
  private var lastIrMs = 0L
  private var irLogMs = 0L
  private var irLooks = 0
  private var irWorkMs = 0.0
  /** Find it: recognises the surroundings of a find, or its own photo, in the preview. Null = nothing to find. */
  private var finder: SceneLock? = null
  private var findThing: SceneLock.Thing? = null
  private var findScene: SceneLock.Scene? = null
  private var lastLockMs = 0L
  /** Zoom ratio for the preview (scans take theirs from ScanOptions). */
  @Volatile private var previewZoom = 1f
  @Volatile var hasFlash = false; private set
  /** False once the device is gone (closed, taken by another app, failed): it has to be opened again. */
  @Volatile var isOpen = false; private set
  private var manual = false
  private var canManualFocus = false
  private var perFrameControl = false

  // ------------------------------------------------------------------ helpers

  /** Runs a Camera2 call; any failure tears down cleanly instead of killing the process. */
  private inline fun guard(what: String, block: () -> Unit) {
    try {
      block()
    } catch (e: Exception) {
      Log.e(tag, "$what failed", e)
      teardown("$what failed: ${e.message}")
    }
  }

  // ------------------------------------------------------------------ lifecycle

  @SuppressLint("MissingPermission")
  fun open(texture: SurfaceTexture) {
    handler.post {
      if (released) return@post
      if (device != null) return@post
      if (pendingOpen) { wanted = texture; return@post }
      val myGen = ++gen
      try {
        val id = pickCamera() ?: run {
          listener.camError(if (facing == "front") "No front camera" else "No back camera with a torch"); return@post
        }
        val ch = cm.getCameraCharacteristics(id)
        cameraId = id
        chars = ch
        caps = CamCaps(ch)
        sensorOrientation = ch.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
        manual = ch.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES)
          ?.contains(CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR) == true
        canManualFocus = (ch.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f) > 0f
        hasFlash = ch.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        perFrameControl = ch.get(CameraCharacteristics.SYNC_MAX_LATENCY) == CameraMetadata.SYNC_MAX_LATENCY_PER_FRAME_CONTROL
        frameSize = pickSize(ch)
        run {
          val fmm = ch.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.firstOrNull()
          val phys = ch.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE)
          focalKnown = fmm != null && phys != null && phys.width > 0
          if (fmm != null && phys != null && phys.width > 0) focalPx = (fmm / phys.width * frameSize.width).toDouble()
        }
        texture.setDefaultBufferSize(frameSize.width, frameSize.height)
        previewSurface?.release()
        previewSurface = Surface(texture)
        val nv = frameSize.width * frameSize.height * 3 / 2
        scratch = ByteArray(nv); bestLit = ByteArray(nv); bestUnlit = ByteArray(nv)
        litAlt = ByteArray(nv) { 128.toByte() }
        reader?.close()
        reader = ImageReader.newInstance(frameSize.width, frameSize.height, ImageFormat.YUV_420_888, 4).also {
          it.setOnImageAvailableListener({ r -> onImage(r) }, handler)
        }
        pendingOpen = true
        cm.openCamera(id, object : CameraDevice.StateCallback() {
          private var answered = false

          /** The first answer ends the wait. True = the camera was closed meanwhile and wanted again: it is being opened. */
          private fun answer(): Boolean {
            if (answered) return false // a late word about a device we had: another open may be pending by now
            answered = true
            pendingOpen = false
            val again = wanted
            wanted = null
            if (myGen == gen || again == null || released) return false
            this@GlintCamera.open(again)
            return true
          }
          override fun onOpened(d: CameraDevice) {
            val again = answer() // only posts the next open: this device is closed first
            if (again || myGen != gen || released || reader == null || previewSurface == null) {
              d.close(); if (released) quitSoon(); return
            }
            device = d
            isOpen = true
            inUse = this@GlintCamera
            createSession(myGen)
          }
          override fun onDisconnected(d: CameraDevice) {
            val again = answer()
            d.close()
            // myGen == gen: also when it went before it was open, or nobody would hear of it
            if (!again && (device === d || myGen == gen)) teardown("Camera disconnected (another app may be using it)")
            if (released) quitSoon()
          }
          override fun onError(d: CameraDevice, error: Int) {
            val again = answer()
            d.close()
            if (!again && (device === d || myGen == gen)) teardown("Camera error $error")
            if (released) quitSoon()
          }
        }, handler)
      } catch (e: Exception) {
        pendingOpen = false
        Log.e(tag, "open failed", e)
        listener.camError("Camera open failed: ${e.message}")
      }
    }
  }

  /** Stops the camera but keeps the thread so open() can be called again. */
  fun close() {
    handler.post {
      wanted = null
      teardown(null)
      runCatching { reader?.close() }
      reader = null
      previewSurface?.release()
      previewSurface = null
    }
  }

  fun release() {
    handler.post {
      released = true
      wanted = null
      finder?.release()
      finder = null
      teardown(null)
      runCatching { reader?.close() }
      reader = null
      previewSurface?.release()
      previewSurface = null
      exportExecutor.shutdown()
      if (!pendingOpen) quitSoon() // else the pending onOpened/onError closes the device and quits
    }
  }

  private fun quitSoon() = handler.postDelayed({ thread.quitSafely() }, 300)

  /** Single teardown path for close, disconnect, errors. Camera thread only. */
  private fun teardown(reason: String?) {
    lap?.let { endFloorNow(it.number, "camera", preview = false) }
    orientation.stop()
    room?.cancel()
    room = null
    picture?.cancel()
    picture = null
    pano?.cancel()
    pano = null
    recorder?.cancel()
    recorder = null
    gen++
    scanGen++ // stale metering/timeout timers become no-ops (don't clear the queue: a pending open() may be in it)
    motion.stop()
    runCatching { session?.close() }
    session = null
    runCatching { device?.close() }
    device = null
    isOpen = false
    if (inUse === this) inUse = null
    // review 13 / dark review 12: the test modes count as busy too
    val busy = mode == "metering" || mode == "scanning" || mode.startsWith("tl_") || mode.startsWith("dark")
    val wasScan = mode == "metering" || mode == "scanning"
    mode = "idle"
    scan = null
    dark?.let { d ->
      dark = null
      aeCbHook = null
      listener.camDark(mapOf("kind" to "stopped", "reason" to if (reason != null) "error" else "closed", "message" to reason))
      Log.i(DARK_TAG, "stopped {\"reason\":\"${if (reason != null) "error" else "closed"}\",\"frames\":${d.frames}}")
    }
    tl?.let { t -> endTwoLightNow(t, if (reason != null) "camera" else "cancelled", reason ?: "Camera closed", previewAfter = false) }
    if (reason != null) listener.camError(reason)
    else if (busy && wasScan) listener.camState("cancelled", "Scan stopped")
  }

  private fun pickCamera(): String? = if (facing == "front") {
    cm.cameraIdList.firstOrNull { id ->
      cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == CameraMetadata.LENS_FACING_FRONT
    }
  } else {
    cm.cameraIdList.firstOrNull { id ->
      val c = cm.getCameraCharacteristics(id)
      c.get(CameraCharacteristics.LENS_FACING) == CameraMetadata.LENS_FACING_BACK &&
        c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
    }
  }

  fun setPreviewTorch(on: Boolean) {
    handler.post { previewTorch = on; if (mode == "preview") startPreview() }
  }

  fun setFindTarget(dataUri: String?, gx: Int, gy: Int) {
    handler.post {
      findThing = dataUri?.let { SceneLock.Thing(it, gx, gy) }
      aimFinder()
    }
  }

  /** The find in the directions of a stored room picture. Null = don't look for its surroundings. */
  internal fun setFindScene(scene: SceneLock.Scene?) {
    handler.post {
      findScene = scene
      aimFinder()
    }
  }

  /** Camera thread. The learning and the looking are on the finder's own thread. */
  private fun aimFinder() {
    val wanted = !released && (findThing != null || findScene != null)
    val had = finder != null
    if (wanted) {
      val f = finder ?: SceneLock(context) { listener.camProgress(it) }.also { finder = it }
      f.setThing(findThing)
      f.setScene(findScene)
    } else {
      finder?.release()
      finder = null
    }
    if (had != wanted && mode == "preview") startPreview() // frames are only read when somebody wants them
  }

  fun setIrDetect(on: Boolean) {
    handler.post {
      if (irDetect == on) return@post
      irDetect = on
      ir.reset()
      if (mode == "preview") startPreview()
    }
  }

  fun setZoom(z: Float) {
    handler.post { previewZoom = z.coerceIn(1f, 10f); if (mode == "preview") startPreview() }
  }

  /** 4:3 YUV size closest to 1280x960 (full sensor field of view, cheap to process). */
  private fun pickSize(ch: CameraCharacteristics): Size {
    val sizes = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)!!
      .getOutputSizes(ImageFormat.YUV_420_888)
    val fourThree = sizes.filter { abs(it.width * 3 - it.height * 4) < 8 && it.width <= 1600 }
    return (fourThree.ifEmpty { sizes.toList() })
      .minBy { abs(it.width - 1280) + abs(it.height - 960) }
  }

  private fun createSession(myGen: Int) {
    val d = device ?: return
    val p = previewSurface ?: return
    val rd = reader ?: return
    guard("createCaptureSession") {
      @Suppress("DEPRECATION")
      d.createCaptureSession(listOf(p, rd.surface), object : CameraCaptureSession.StateCallback() {
        override fun onConfigured(s: CameraCaptureSession) {
          if (myGen != gen || device == null) { runCatching { s.close() }; return }
          session = s
          startPreview()
          listener.camState("ready", "Camera ready")
        }
        override fun onConfigureFailed(s: CameraCaptureSession) {
          runCatching { s.close() }
          if (myGen == gen) teardown("Camera session configuration failed")
        }
      }, handler)
    }
  }

  // ------------------------------------------------------------------ requests

  private fun baseRequest(withReader: Boolean): CaptureRequest.Builder? {
    val d = device ?: return null
    val p = previewSurface ?: return null
    val b = d.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
    b.addTarget(p)
    if (withReader) reader?.surface?.let { b.addTarget(it) }
    b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
    b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(30, 30))
    b.set(CaptureRequest.CONTROL_AE_ANTIBANDING_MODE, CameraMetadata.CONTROL_AE_ANTIBANDING_MODE_AUTO)
    val z = if (mode == "metering" || mode == "scanning") opts.zoomRatio else previewZoom
    if (android.os.Build.VERSION.SDK_INT >= 30 && z > 1f) {
      val maxZ = chars?.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)?.upper ?: 1f
      b.set(CaptureRequest.CONTROL_ZOOM_RATIO, z.coerceAtMost(maxZ))
    }
    return b
  }

  private val previewCallback = object : CameraCaptureSession.CaptureCallback() {
    override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
      if (mode == "metering" && r.tag == meterTag) onMeteringResult(result)
    }
  }

  private fun startPreview() {
    val s = session ?: return
    guard("startPreview") {
      val b = baseRequest(withReader = irDetect || finder != null) ?: return
      b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
      b.set(CaptureRequest.FLASH_MODE,
        if (previewTorch && hasFlash) CameraMetadata.FLASH_MODE_TORCH else CameraMetadata.FLASH_MODE_OFF)
      s.setRepeatingRequest(b.build(), previewCallback, handler)
      mode = "preview"
    }
  }

  // ------------------------------------------------------------------ scan

  /** Returns false (synchronously) when the camera can't scan right now. */
  fun startScan(o: ScanOptions): Boolean {
    if (released || facing != "back") return false // scans need the rear torch
    if (mode.startsWith("dark") || mode.startsWith("tl_")) return false
    val v = o.validated()
    handler.post {
      if (session == null || device == null) { listener.camError("Camera not ready"); return@post }
      if (mode == "metering" || mode == "scanning") return@post
      lap?.let { endFloorNow(it.number, "other") }
      opts = v
      scanGen++
      joining?.skipBand() // that room gets the discs, and still its plan
      ScanStore.dropAll() // only the newest scan is kept in RAM
      meterThenScan()
    }
    return true
  }

  /** Ends a running scan now and returns what it has (room scan: builds the map so far). */
  fun finishNow() {
    handler.post {
      when (mode) {
        "scanning" -> finishScan("user")
        "metering" -> cancelScan()
        // Before the lap was begun this is a late word about the turn, which had ended by itself: the lap goes on
        "floor" -> lap?.let { if (it.begun) endFloorNow(it.number, "other") }
      }
    }
  }

  fun cancelScan() {
    handler.post {
      tl?.let { endTwoLightNow(it, "cancelled", null) }
      lap?.let { endFloorNow(it.number, "other") }
      if (mode == "metering" || mode == "scanning") {
        scanGen++
        motion.stop()
        orientation.stop()
        room?.cancel()
        room = null
        picture?.cancel()
        picture = null
        pano?.cancel()
        pano = null
        recorder?.cancel()
        recorder = null
        scan = null
        startPreview()
        listener.camState("cancelled", "Scan cancelled")
      }
    }
  }

  private val meterTag = "meter"
  private var meterStartNs = 0L

  /** Torch on: trigger AF and let AE settle; lock as soon as both report settled (or 2.5 s). */
  private fun meterThenScan() {
    val s = session ?: return
    mode = "metering"
    meterStartNs = System.nanoTime()
    lastLockedResult = null
    listener.camState("metering", "Hold still: locking focus and exposure")
    // room: how directions land on the preview, for what is drawn over it during the sweep
    if (opts.room) listener.camProgress(mapOf(
      "focalPx" to focalPx * opts.zoomRatio, "frameW" to frameSize.height, "frameH" to frameSize.width))
    guard("metering") {
      val b = baseRequest(withReader = false) ?: return
      b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO)
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
      // Meter WITH the torch on: the lit frames carry the signal, so expose for them (then evBias
      // darkens a bit so diffuse surfaces sit mid-low and true retroreflections stand out).
      b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_TORCH)
      if (!manual) applyAeCompensation(b)
      b.setTag(meterTag)
      s.setRepeatingRequest(b.build(), previewCallback, handler)
      b.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
      s.capture(b.build(), previewCallback, handler)
    }
    val g = scanGen
    handler.postDelayed({ if (g == scanGen && mode == "metering") lockAndPulse() }, 2500)
  }

  private fun onMeteringResult(r: TotalCaptureResult) {
    if ((System.nanoTime() - meterStartNs) < 250_000_000L) return // let the trigger land first
    val af = r.get(CaptureResult.CONTROL_AF_STATE)
    val ae = r.get(CaptureResult.CONTROL_AE_STATE)
    val afOk = af == null || !canManualFocus && af == CaptureResult.CONTROL_AF_STATE_INACTIVE ||
      af == CaptureResult.CONTROL_AF_STATE_FOCUSED_LOCKED || af == CaptureResult.CONTROL_AF_STATE_NOT_FOCUSED_LOCKED
    val aeOk = ae == null || ae == CaptureResult.CONTROL_AE_STATE_CONVERGED ||
      ae == CaptureResult.CONTROL_AE_STATE_FLASH_REQUIRED || ae == CaptureResult.CONTROL_AE_STATE_LOCKED
    if (afOk && aeOk) {
      lastLockedResult = r
      lockAndPulse() // switches mode to "scanning", so later metering results are ignored
    }
  }

  private fun applyAeCompensation(b: CaptureRequest.Builder) {
    val ch = chars ?: return
    val step = ch.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP) ?: return
    val rng = ch.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE) ?: return
    val stepD = step.toDouble()
    if (stepD <= 0) return
    val comp = (opts.evBias / stepD).roundToInt().coerceIn(rng.lower, rng.upper)
    b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, comp)
  }

  private fun lockAndPulse() {
    val s = session ?: return
    val r = lastLockedResult ?: lastResult
    val meteredExp = r?.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 20_000_000L
    val meteredIso = r?.get(CaptureResult.SENSOR_SENSITIVITY) ?: 400
    lockedFocus = r?.get(CaptureResult.LENS_FOCUS_DISTANCE) ?: 0f

    // Flicker-safe exposure: a multiple of 10 ms (100 Hz mains flicker in India) when the scene
    // allows it, keeping total exposure = metered * 2^evBias.
    val target = meteredExp.toDouble() * meteredIso * Math.pow(2.0, opts.evBias)
    val isoRange = chars?.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE) ?: Range(100, 3200)
    val expRange = chars?.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE) ?: Range(100_000L, 100_000_000L)
    var exp = if (meteredExp >= 10_000_000L) 10_000_000L else meteredExp
    var iso = (target / exp).toInt()
    if (iso > isoRange.upper && exp < 20_000_000L) { exp = 20_000_000L; iso = (target / exp).toInt() }
    if (iso < isoRange.lower) { exp = max(expRange.lower, (target / isoRange.lower).roundToLong()); iso = isoRange.lower }
    iso = iso.coerceIn(isoRange.lower, isoRange.upper)
    exp = exp.coerceIn(expRange.lower, min(expRange.upper, 30_000_000L))
    lockedExposureNs = if (manual) exp else meteredExp
    lockedIso = if (manual) iso else meteredIso

    val R = opts.runLength
    val period = 2 * R
    val burst = ArrayList<CaptureRequest>()
    for (phase in 0 until period) {
      val b = baseRequest(withReader = true) ?: return
      b.set(CaptureRequest.CONTROL_AWB_LOCK, true)
      if (manual) {
        b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
        b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, exp)
        b.set(CaptureRequest.SENSOR_SENSITIVITY, iso)
        b.set(CaptureRequest.SENSOR_FRAME_DURATION, 33_333_333L)
      } else {
        b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
        b.set(CaptureRequest.CONTROL_AE_LOCK, true)
        applyAeCompensation(b)
      }
      if (manual && canManualFocus) {
        b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
        b.set(CaptureRequest.LENS_FOCUS_DISTANCE, lockedFocus)
      } else {
        b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO) // stays locked after trigger
      }
      b.set(CaptureRequest.FLASH_MODE, if (phase < R) CameraMetadata.FLASH_MODE_TORCH else CameraMetadata.FLASH_MODE_OFF)
      b.setTag(phase)
      burst.add(b.build())
    }

    val id = "scan_" + java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US).format(java.util.Date())
    scan = Scan(id, System.currentTimeMillis()).also { sc ->
      sc.info.put("device", android.os.Build.MODEL)
      sc.info.put("manualSensor", manual)
      sc.info.put("manualFocus", manual && canManualFocus)
      sc.info.put("perFrameControl", perFrameControl)
      sc.info.put("meteredExposureNs", meteredExp)
      sc.info.put("meteredIso", meteredIso)
      // Boost above 100 while metering means the locked frames come out darker than metered. Recorded, not corrected:
      // the thresholds were tuned this way (FINAL_PLAN F3).
      sc.info.put("meteredBoost", r?.get(CaptureResult.CONTROL_POST_RAW_SENSITIVITY_BOOST) ?: -1)
      sc.info.put("exposureNs", lockedExposureNs)
      sc.info.put("iso", lockedIso)
      sc.info.put("evBias", opts.evBias)
      sc.info.put("focusDiopters", lockedFocus.toDouble())
      sc.info.put("runLength", R)
      sc.info.put("dropFirst", opts.dropFirst)
      sc.info.put("zoomRatio", opts.zoomRatio.toDouble())
      if (focalKnown) sc.info.put("focalPx", focalPx * opts.zoomRatio) // zoom included, as in recordRoom(); tools/lens_memory.py cuts by it
      sc.info.put("sensorOrientation", sensorOrientation)
    }
    frameIdx = 0; lag = -1; lastPh = -1
    captureNoted = false; activeLens = null; lensSwitches = 0
    calib.clear(); pendingPhase.clear(); flashStates.clear(); diag.clear()
    resetCycle()
    scanStartNs = System.nanoTime()
    motion.start(); motion.mark()
    roomViews = 0
    lastViewBearing = null
    bestLitMatrix = null
    room = if (opts.room) {
      if (!orientation.available) {
        listener.camError("Room scan needs a rotation sensor, which this phone doesn't have. Use the object scan.")
        motion.stop()
        startPreview()
        return
      }
      orientation.start()
      val params = when (opts.sensitivity) {
        "low" -> GlintPipeline.Params(bandLook = 0.78, minPeakLook = 110.0)
        "high" -> GlintPipeline.Params(bandLook = 0.62, minPeakLook = 70.0)
        else -> GlintPipeline.Params()
      }
      RoomProcessor.readSwitch(context)
      RoomProcessor(focalPx * opts.zoomRatio, params.copy(persistenceInFrame = true)) { live ->
        listener.camProgress(mapOf(
          "roomLook" to live.look, "roomSpots" to live.spots, "roomWindows" to listOf(live.done, live.total)))
      }
    } else null
    picture?.cancel()
    picture = if (opts.room && opts.picture) RoomPicture(focalPx * opts.zoomRatio) else null
    pano?.cancel()
    pano = if (picture != null && sharpOn()) runCatching { RoomPano(memory().let { it.first || it.second.lowMemory }) }.getOrNull() else null
    skewNs = 0L
    recorder?.cancel()
    recorder = if (opts.room && opts.export) recordRoom() else null
    mode = "scanning"
    guard("setRepeatingBurst") { s.setRepeatingBurst(burst, scanCallback, handler) }
    if (mode != "scanning") return
    val g = scanGen
    handler.postDelayed({ if (g == scanGen && mode == "scanning") finishScan("timeout") }, (opts.maxSeconds * 1000).toLong())
    listener.camState(
      "scanning",
      if (motion.available) "Step slowly to the right, keeping the object in the frame. Pause briefly at each step." else "Hold steady",
    )
  }

  private val scanCallback = object : CameraCaptureSession.CaptureCallback() {
    // Fires at exposure start, before the image is available: the safe place to learn the phase.
    override fun onCaptureStarted(s: CameraCaptureSession, req: CaptureRequest, timestamp: Long, frameNumber: Long) {
      val phase = (req.tag as? Int) ?: return
      pendingPhase[timestamp] = phase
    }
    override fun onCaptureCompleted(s: CameraCaptureSession, req: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
      noteCapture(result)
      if (opts.diagnostic) {
        val ts = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
        flashStates[ts] = result.get(CaptureResult.FLASH_STATE) ?: -1
        if (flashStates.size > 256) flashStates.clear()
      }
    }
  }

  /** What the phone really did with the burst: saved with the scan, and a lens switch spoils the current cycle. */
  private fun noteCapture(r: TotalCaptureResult) {
    val lens = r.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID)
    val info = scan?.info ?: return
    if (!captureNoted) {
      captureNoted = true
      if (pano != null || recorder != null) skewNs = r.get(CaptureResult.SENSOR_ROLLING_SHUTTER_SKEW) ?: 0L
      info.put("processing", JSONObject()
        .put("noiseReduction", r.get(CaptureResult.NOISE_REDUCTION_MODE) ?: -1)
        .put("edge", r.get(CaptureResult.EDGE_MODE) ?: -1)
        .put("tonemap", r.get(CaptureResult.TONEMAP_MODE) ?: -1)
        .put("stabilisation", r.get(CaptureResult.CONTROL_VIDEO_STABILIZATION_MODE) ?: -1))
      info.put("usedBoost", r.get(CaptureResult.CONTROL_POST_RAW_SENSITIVITY_BOOST) ?: -1)
      info.put("activeLens", lens ?: "unknown")
      r.get(CaptureResult.LENS_FOCAL_LENGTH)?.let { info.put("lensFocalMm", it.toDouble()) }
    }
    if (lens != null && activeLens != null && lens != activeLens) {
      lensSwitches++
      info.put("lensSwitches", lensSwitches)
      cycleMaxSpeed = Double.MAX_VALUE // lit and unlit would come from different lenses: never a view
      Log.w(tag, "lens changed during the scan: $activeLens -> $lens")
    }
    if (lens != null) activeLens = lens
  }

  private fun onImage(r: ImageReader) {
    // the two-light test wants every frame (each is a sample of a timed step); everything else wants the newest
    val img = (if (mode.startsWith("tl_")) r.acquireNextImage() else r.acquireLatestImage()) ?: return
    try {
      if (mode.startsWith("tl_")) { onTwoLightFrame(img); return }
      if (mode == "dark") { onDarkFrame(img); return }
      if (mode == "dark-arming") { onDarkProbeFrame(img); return }
      if (mode == "preview" && finder != null) { onLockFrame(img); return }
      if (mode == "preview" && irDetect) { onIrFrame(img); return }
      if (mode == "floor") { lap?.frame(img); return }
      if (mode != "scanning") return
      val ts = img.timestamp
      val phase = pendingPhase.remove(ts) ?: return
      pendingPhase.keys.removeAll { it < ts } // frames the reader skipped
      val w = img.width; val h = img.height
      YuvUtil.copyY(img, scratch)
      val luma = YuvUtil.centralMean(scratch, w, h)
      handleFrame(img, phase, flashStates[ts] ?: -1, luma, ts, w, h)
    } catch (e: Exception) {
      Log.e(tag, "frame failed", e)
    } finally {
      img.close()
    }
  }

  /** Find it: at most ~8 looks a second, each reported as progress with `lock` and `facing`; the finder skips what it can't keep up with. */
  private fun onLockFrame(img: Image) {
    val now = android.os.SystemClock.elapsedRealtime()
    if (now - lastLockMs < LOCK_EVERY_MS) return
    lastLockMs = now
    finder?.onFrame(img, sensorOrientation, focalPx, previewZoom.toDouble())
  }

  /** ~10 analyses a second are plenty for a person panning; the rest of the frames are skipped. */
  private fun onIrFrame(img: Image) {
    val now = android.os.SystemClock.elapsedRealtime()
    if (now - lastIrMs < 90) return
    lastIrMs = now
    val w = img.width; val h = img.height
    YuvUtil.copyY(img, scratch)
    val marks = ir.process(scratch, w, h, img, sensorOrientation, mirror = facing == "front")
    logIr(now)
    listener.camProgress(mapOf(
      "ir" to marks.map { mapOf("id" to it.id, "n" to it.n, "x" to it.x, "y" to it.y, "r" to it.r,
        "strength" to it.strength, "tint" to it.tint, "cluster" to it.cluster, "misses" to it.misses) },
      "irMean" to ir.sceneMean,
      "frameW" to (if (sensorOrientation % 180 != 0) h else w),
      "frameH" to (if (sensorOrientation % 180 != 0) w else h),
    ))
  }

  /**
   * One line a second under GLINT_IR, to read a test on the phone afterwards: what the detector sees and with which exposure. Numbers
   * only, no picture. The exposure is the automatic one: in the dark it is at its limit, where a compensation changes nothing, and
   * a fixed shorter one would lose the faint lights far away. A near light blooms there, which the detector allows for.
   */
  private fun logIr(startMs: Long) {
    val now = android.os.SystemClock.elapsedRealtime()
    irLooks++
    irWorkMs += now - startMs
    if (now - irLogMs < 1000) return
    val r = lastResult
    val expMs = (r?.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L) / 100_000L / 10.0
    Log.i("GLINT_IR", "{\"cam\":\"$facing\",\"looks\":$irLooks,\"ms\":${(irWorkMs / irLooks).roundToInt()},\"expMs\":$expMs," +
      "\"iso\":${r?.get(CaptureResult.SENSOR_SENSITIVITY) ?: 0},${ir.note()}}")
    irLogMs = now; irLooks = 0; irWorkMs = 0.0
  }

  /** Keep frames clear of both torch switches (start: mid-switch; end: next state's light at the bottom rows). */
  private fun keep(inRun: Int): Boolean =
    inRun >= opts.dropFirst && (opts.runLength - inRun > 1 || opts.runLength <= opts.dropFirst + 1)

  private fun handleFrame(img: Image, phase: Int, flashState: Int, luma: Float, ts: Long, w: Int, h: Int) {
    frameIdx++
    val R = opts.runLength
    val period = 2 * R

    // 1) torch lag, measured over the first 3 cycles on every phone (see TorchLag)
    if (lag < 0) {
      calib.add(phase to luma)
      if (opts.diagnostic) diag.add(mapOf("i" to frameIdx, "phase" to phase, "flash" to flashState, "luma" to luma, "lit" to null))
      if (calib.size < 3 * period) return
      val t = TorchLag.estimate(calib, R, ::keep)
      lag = t.lag
      scan?.info?.put("torchLagFrames", lag)
      scan?.info?.put("torchContrast", t.contrast.toDouble())
      scan?.info?.put("torchContrastAtZero", t.contrastAtZero.toDouble())
      scan?.info?.put("torchContrastBest", t.best.toDouble())
      Log.i(tag, "torch lag=$lag contrast=${t.contrast} atZero=${t.contrastAtZero} best=${t.best} perFrame=$perFrameControl")
      if (!t.usable) {
        listener.camProgress(mapOf("warning" to "The torch barely changes the picture. Move closer to the object."))
      }
      return
    }

    // 2) label the frame
    val ph = ((phase - lag) % period + period) % period
    val lit = ph < R
    val inRun = ph % R
    if (opts.diagnostic && diag.size < 400) {
      diag.add(mapOf("i" to frameIdx, "phase" to phase, "flash" to flashState, "luma" to luma, "lit" to if (!keep(inRun)) null else lit))
    }

    // A new cycle starts when the phase wraps (robust to dropped frames, incl. the ph==0 one).
    if (lastPh >= 0 && ph < lastPh) closeCycle(w, h)
    lastPh = ph
    if (mode != "scanning") return // closeCycle may have finished the scan
    cycleMaxSpeed = max(cycleMaxSpeed, motion.speed)
    if (!keep(inRun)) return

    val sharp = YuvUtil.sharpness(scratch, w, h)
    val ySize = w * h
    if (lit && sharp > bestLitScore) {
      if (bestLitScore >= 0) { System.arraycopy(bestLit, 0, litAlt, 0, ySize); haveLitAlt = true }
      YuvUtil.toNv21(img, bestLit); bestLitScore = sharp
      bestLitMeta = frameMeta(ts, luma, sharp, flashState)
      if (room != null) bestLitMatrix = orientation.matrix?.copyOf()
    } else if (lit) {
      System.arraycopy(scratch, 0, litAlt, 0, ySize); haveLitAlt = true
    } else if (!lit && sharp > bestUnlitScore) {
      YuvUtil.toNv21(img, bestUnlit); bestUnlitScore = sharp
      bestUnlitMeta = frameMeta(ts, luma, sharp, flashState)
    }
  }

  private fun frameMeta(ts: Long, luma: Float, sharp: Float, flashState: Int) = JSONObject()
    .put("ts", ts).put("luma", luma.toDouble()).put("sharpness", sharp.toDouble())
    .put("flashState", flashState).put("gyroSpeed", motion.speed)

  private fun resetCycle() {
    bestLitScore = -1f; bestUnlitScore = -1f; bestLitMeta = null; bestUnlitMeta = null; cycleMaxSpeed = 0.0
    haveLitAlt = false
    bestLitMatrix = null
  }

  private fun closeCycle(w: Int, h: Int) {
    val s = scan ?: return
    val haveBoth = bestLitScore >= 0 && bestUnlitScore >= 0
    val steady = cycleMaxSpeed < opts.stableRadPerSec
    val nowBearing = if (opts.room) orientation.matrix?.let { OrientationTracker.forward(it).first } else null
    val turned = if (nowBearing != null && lastViewBearing != null) kotlin.math.abs(OrientationTracker.angleDiff(nowBearing, lastViewBearing!!))
      else motion.yawDegreesSinceMark()
    val nViews = if (opts.room) roomViews else s.views.size
    val needView = nViews == 0 || turned >= opts.stepDeg || !motion.available

    val behind = room?.let { it.pending() > RoomProcessor.MAX_PENDING } ?: false
    if (haveBoth && steady && needView && behind) {
      listener.camProgress(mapOf("steady" to false, "hint" to "Hold on, catching up"))
      resetCycle()
      return
    }
    if (haveBoth && steady && needView) {
      val (litUp, uw, uh) = YuvUtil.rotateNv21(bestLit, w, h, sensorOrientation)
      val (unlitUp, _, _) = YuvUtil.rotateNv21(bestUnlit, w, h, sensorOrientation)
      val vMeta = JSONObject()
        .put("degreesFromPrev", turned)
        .put("gyroMaxSpeed", cycleMaxSpeed)
        .put("lit", bestLitMeta)
        .put("unlit", bestUnlitMeta)
      // room views skip the second torch-on frame: it would add 1.8 MB per view while turning
      val lit2Up = if (haveLitAlt && room == null) YuvUtil.rotateNv21(litAlt, w, h, sensorOrientation).first else null
      val rp = room
      if (rp != null) {
        // room scan: stream the view (with where the camera pointed) into the processor
        val m = bestLitMatrix ?: orientation.matrix?.copyOf()
        val bin = rp.add(ViewPair(roomViews, uw, uh, litUp, unlitUp, vMeta, lit2Up), m)
        roomViews++
        val start = rp.startBearing
        if (m != null && start != null) {
          picture?.offer(litUp, uw, uh, m, start)
          pano?.let { offerSharp(it, litUp, uw, uh, m, start) }
        }
        recorder?.add(roomViews - 1, uw, uh, litUp, unlitUp, JSONObject()
          .put("matrix", RoomRecorder.matrix(middle()?.let { OrientationHub.matrixAt(it) })).put("late", RoomRecorder.matrix(m))
          .put("startBearing", start ?: JSONObject.NULL).put("about", vMeta))
        motion.mark()
        val bearing = m?.let { OrientationTracker.forward(it).first }
        lastViewBearing = bearing ?: lastViewBearing
        val rel = if (bearing != null && rp.startBearing != null) OrientationTracker.angleDiff(bearing, rp.startBearing!!) else 0.0
        listener.camView(mapOf("index" to roomViews - 1, "count" to roomViews, "target" to 0,
          "coveredDeg" to rp.coveredBins() * 10, "relBearing" to rel, "bin" to bin, "startBearing" to start))
        if (rp.coveredBins() >= 36) { finishScan("done"); return }
      } else {
        val v = ViewPair(s.views.size, uw, uh, litUp, unlitUp, vMeta, lit2Up)
        s.views.add(v)
        motion.mark()
        listener.camView(mapOf("index" to v.index, "count" to s.views.size, "target" to opts.views))
        if (s.views.size >= opts.views) { finishScan("done"); return }
      }
    } else {
      listener.camProgress(mapOf(
        "views" to s.views.size,
        "target" to opts.views,
        "degrees" to turned,
        "stepDeg" to opts.stepDeg,
        "steady" to steady,
        "hint" to when {
          !steady -> "Too fast. Pause for a moment."
          opts.room -> "Keep turning slowly"
          s.views.isNotEmpty() && turned < opts.stepDeg -> "Keep stepping right, keep the object in the frame"
          else -> "Hold still"
        },
      ))
    }
    resetCycle()
  }

  private fun recordRoom(): RoomRecorder? {
    val id = "room_" + java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US).format(java.util.Date())
    return RoomRecorder.open(context, id, JSONObject()
      .put("id", id).put("device", android.os.Build.MODEL).put("focalPx", focalPx * opts.zoomRatio)
      .put("exposureNs", lockedExposureNs).put("iso", lockedIso).put("realtime", caps?.tsRealtime == true).put("stepDeg", opts.stepDeg)
      .put("sensitivity", opts.sensitivity).put("epoch", orientation.epoch).put("absolute", orientation.absolute))
  }

  /** When the exposure of the chosen torch-on frame was half done, on the sensors' clock. Null = not known on this phone. */
  private fun middle(): Long? {
    val ts = bestLitMeta?.optLong("ts") ?: return null
    return if (ts > 0 && caps?.tsRealtime == true) ts + (lockedExposureNs + skewNs) / 2 else null
  }

  /** The same frame for the sharp picture, with the time its exposure was half done. It reads the frame, never writes it. */
  private fun offerSharp(p: RoomPano, nv21: ByteArray, w: Int, h: Int, late: FloatArray, start: Double) {
    val meta = bestLitMeta ?: return
    p.offer(
      RoomPano.Shot(
        roomViews - 1, nv21, w, h, focalPx * opts.zoomRatio, middle(), lockedExposureNs,
        meta.optDouble("gyroSpeed", 0.0), meta.optDouble("sharpness", 0.0), late,
      ),
      start,
    )
  }

  /** The switch of docs/ROOMVIEW.md 5.8. */
  private fun sharpOn() = context.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString("room.sharp", null) != "off"

  /** Whether this is a phone with little memory, and how much is free now. */
  private fun memory(): Pair<Boolean, ActivityManager.MemoryInfo> {
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    return am.isLowRamDevice to ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
  }

  /** What JS knows as a reason for a room without distances (RoomResult.depthWhy). Everything else is "failed". */
  private val DEPTH_WHY = setOf("hot", "memory", "failed", "slow", "absent", "unsupported")

  // ------------------------------------------------------------------ the floor lap (FloorLap.kt, docs/ROOMVIEW.md 5.11)

  private val floorCallback = object : CameraCaptureSession.CaptureCallback() {
    override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
      lap?.result(result)
    }
  }

  /**
   * Instead of the preview after a turn, while everything of the turn is still there. Null = there is no lap, and the caller goes on
   * exactly as without one; [noLap] says why. Whether it is really offered is known a second later, with the finds and the depth
   * model's answer.
   */
  private fun beginFloor(): FloorLap? {
    noLap = "other"
    val dir = recorder?.hold()
    val l = try {
      newLap(dir)
    } catch (e: Throwable) { // whatever it is: the finds of the turn are still to be handed on
      Log.w(FloorLap.TAG, "no lap: ${e.javaClass.simpleName}")
      lap?.let { it.end("other") } ?: dir?.let { RoomRecorder.release(it.name) }
      lap = null
      mode = "scanning" // finishScan goes on with the preview
      return null
    }
    if (l == null) dir?.let { RoomRecorder.release(it.name) }
    return l
  }

  private fun newLap(dir: File?): FloorLap? {
    val rp = room
    val start = rp?.startBearing
    val bins = rp?.coveredBins() ?: 0
    val heat = DeviceState.thermal(context.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager)
    val why = when {
      start == null || bins < FloorLap.WHOLE_BINS -> "turn"
      picture == null || pano == null || !sharpOn() -> "picture"
      !manual || !hasFlash || caps?.tsRealtime != true -> "camera"
      heat > FloorLap.OFFER_HEAT -> "heat"
      memory().second.lowMemory -> "memory"
      else -> null
    }
    Log.i(FloorLap.TAG, "turn {\"bins\":$bins,\"heat\":$heat,\"why\":${why?.let { "\"$it\"" }}}")
    if (why != null || start == null) {
      noLap = why
      return null
    }
    val s = session ?: return null
    val q = floorRequest() ?: return null
    val l = FloorLap(
      context, ++laps, dir, start, orientation.epoch, focalPx * opts.zoomRatio, sensorOrientation, activeLens,
      { memory().second.let { it.lowMemory to it.availMem } }, listener::camWindow, listener::camProgress,
    )
    lap = l
    s.setRepeatingRequest(q, floorCallback, handler)
    mode = "floor"
    l.open()
    floorTick(l)
    return l
  }

  /** The light, focus and colours of the turn, but the torch stays on, and 10 ms at most: they turn faster now. */
  private fun floorRequest(): CaptureRequest? {
    val b = baseRequest(withReader = true) ?: return null
    val exp = min(lockedExposureNs, 10_000_000L)
    val isos = chars?.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE) ?: Range(100, 3200)
    b.set(CaptureRequest.CONTROL_AWB_LOCK, true)
    b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
    b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, exp)
    b.set(CaptureRequest.SENSOR_SENSITIVITY, (lockedIso * (lockedExposureNs.toDouble() / exp)).roundToInt().coerceIn(isos.lower, isos.upper))
    b.set(CaptureRequest.SENSOR_FRAME_DURATION, 33_333_333L)
    if (canManualFocus) {
      b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
      b.set(CaptureRequest.LENS_FOCUS_DISTANCE, lockedFocus)
    } else {
      b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO)
    }
    b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_TORCH)
    return b.build()
  }

  private fun floorTick(l: FloorLap) {
    if (lap !== l) return
    val why = l.due()
    if (why != null) endFloorNow(l.number, why) else handler.postDelayed({ floorTick(l) }, FloorLap.TICK_MS)
  }

  /** The one way out of a lap, from any thread. Of a lap that is over it does nothing. */
  private fun endFloor(number: Int, why: String) {
    handler.post { endFloorNow(number, why) }
  }

  /** Camera thread. The preview first, then the result may go. [preview] = false: the camera is being closed. */
  private fun endFloorNow(number: Int, why: String, preview: Boolean = true) {
    val l = lap ?: return
    if (l.number != number) return
    lap = null // first: a preview that fails comes back here through teardown
    if (mode == "floor") {
      mode = "idle"
      if (preview) startPreview()
    }
    l.end(why)
  }

  /** The finds are stored, and they were told to tilt the phone. [whole]: JS too says that the turn went all the way round. */
  fun startFloor(whole: Boolean) {
    handler.post {
      val l = lap ?: return@post
      if (whole) l.begin(frameSize.width * frameSize.height * 3 / 2) else endFloorNow(l.number, "other")
    }
  }

  fun skipFloor() {
    lap?.let { endFloor(it.number, "skip") }
  }

  private fun finishScan(reason: String) {
    if (mode != "scanning") return
    scanGen++ // cancels the timeout
    motion.stop()
    val floor = if (opts.floor) beginFloor() else null
    if (floor == null) startPreview()
    val s = scan ?: return
    val refused = if (opts.floor && floor == null) noLap else null
    scan = null
    val rp = room
    room = null
    val pic = picture
    picture = null
    val sharp = pano
    pano = null
    val raw = recorder
    recorder = null
    if (sharp != null) joining = sharp
    if (pic != null) making = pic
    if (rp != null) {
      orientation.stop()
      val epoch = orientation.epoch // the same in the plan and in the result
      val base = mapOf<String, Any?>("scanId" to s.id, "views" to roomViews, "reason" to reason, "room" to true, "frames" to frameIdx)
      listener.camState("analysing", "Finishing the room map…")
      // windows still queued are analysed off the camera thread
      runCatching {
        exportExecutor.execute {
          val result = runCatching { rp.finish() }.getOrElse {
            mapOf("spots" to emptyList<Any>(), "flaggedCount" to 0, "uncertainCount" to 0, "views" to 0, "windows" to 0,
              "coveredDeg" to 0, "coverage" to List(36) { false }, "startBearing" to 0.0, "error" to (it.message ?: "failed"))
          }
          val own = mapOf<String, Any?>(
            "absoluteBearing" to orientation.absolute,
            // what Find it needs to project a spot onto the live preview
            "epoch" to epoch,
            "focalPx" to focalPx, // at 1x, as the Find it preview runs
            "frameW" to frameSize.height, "frameH" to frameSize.width,
          )
          // The finds first, and on their own: whatever happens to the picture or the depth model, they are kept.
          val good = result["error"] == null
          val whyNot by lazy { if (!good) "failed" else runCatching { DepthModel.whyNot(context) }.getOrDefault("failed") }
          val offers = floor != null && floor.running && whyNot == null
          val aboutFloor = when {
            offers -> mapOf("floor" to true)
            floor != null -> mapOf("floorWhy" to when (whyNot) { null -> "other"; "hot" -> "heat"; "memory" -> "memory"; else -> "depth" })
            refused != null -> mapOf("floorWhy" to refused)
            else -> emptyMap()
          }
          if (good) listener.camProgress(mapOf("roomFinds" to (result + own + mapOf("pictureSharp" to false) + aboutFloor)))
          if (offers) handler.post { floor.offer() } else if (floor != null) {
            Log.i(FloorLap.TAG, "not offered {\"lap\":${floor.number},\"good\":$good,\"depth\":\"$whyNot\"}")
            endFloor(floor.number, "other")
          }
          raw?.finish(JSONObject().put("skewNs", skewNs).put("reason", reason).put("room", RoomRecorder.plain(result)).put("spots", rp.everySpot()))
          // While they turn for the floor the phone is for the camera and the screen alone. The depth model works on the chip that also draws
          // the screen: beside it the screen stood still for up to a second, and photos of the lap were lost (30 December, A52s). The band needs its
          // distances anyway, so all of it waits, and then goes on as it does without a lap: every time limit below begins after the lap
          if (offers) floor.await()
          val whyNow = if (offers) runCatching { DepthModel.whyNot(context) }.getOrDefault("failed") else whyNot // half a minute later
          // The depth model starts only now: a graphics driver that crashes takes the whole app with it.
          // Distances are only for the sharp picture: when that is off or not asked for, there is no reason to give.
          val wanted = pic != null && sharpOn()
          if (whyNow == null && sharp != null) sharp.startDepth(DepthModel.Job(context)) else Log.i("GlintDepth", "not used: $whyNow")
          if (whyNow == "hot") sharp?.keepForLater = true // it is measured when the phone has cooled (RoomLater)
          if (offers) floor.modelBegins(whyNow)
          // Where to go next, as soon as it is known: before the picture, which takes a few seconds more. Once, and the result says the same.
          var told = !good
          var layout: Map<String, Any?>? = null
          val plan = Any()
          fun tell(l: Map<String, Any?>?) {
            synchronized(plan) {
              if (told) return
              told = true
              layout = l
            }
            listener.camProgress(mapOf("roomPlan" to mapOf(
              "coverage" to result["coverage"], "startBearing" to result["startBearing"], "epoch" to epoch, "views" to result["views"], "layout" to l)))
          }
          if (sharp?.deep != true) tell(null)
          val whole = withPicture(result, pic, sharp, floor, ::tell)
          tell(null) // no band, so nothing was told yet
          val id = whole["pictureId"] as? String
          val late = if (layout == null && id != null && whole["pictureSharp"] == true) sharp?.later else null
          if (late != null && id != null) RoomLater.hold(context, late, id, mapOf(
            "coverage" to result["coverage"], "startBearing" to result["startBearing"], "epoch" to epoch, "views" to result["views"]),
            (whole["spots"] as? List<*>).orEmpty().filterIsInstance<Map<*, *>>())
          floor?.await() // long over if it was offered; else it ends in this moment
          listener.camComplete(base + ("roomResult" to (whole + own + mapOf(
            "layout" to layout, "depthWhy" to if (layout != null || !wanted) null else if (late != null) "later" else (whyNow ?: sharp?.depthWhy).takeIf { it != null && it in DEPTH_WHY } ?: "failed",
          ))))
          // The real floor, for a room that has its distances or still gets them, and what lies below the band, which needs none
          val level = sharp?.level
          if (floor != null && id != null && whole["pictureSharp"] == true && (layout != null || late != null || level != null)) RoomFloor.hold(context, id, level, marksOf(whole)) { floor.whole() }
        }
      }.onFailure {
        pic?.cancel()
        sharp?.cancel()
        raw?.cancel()
        made(pic, sharp)
        floor?.let { endFloorNow(it.number, "other") }
        listener.camComplete(base)
      }
      return
    }
    s.info.put("endReason", reason)
    s.info.put("frames", frameIdx)
    if (s.views.isNotEmpty()) ScanStore.put(s)
    val doExport = opts.export && s.views.isNotEmpty()
    val payload = mutableMapOf<String, Any?>(
      "scanId" to s.id,
      "views" to s.views.size,
      "reason" to reason,
      "torchLag" to lag,
      "exposureNs" to lockedExposureNs,
      "iso" to lockedIso,
      "manualSensor" to manual,
      "frames" to frameIdx,
      "diagnostics" to if (opts.diagnostic) ArrayList(diag) else null,
    )
    if (!doExport) { listener.camComplete(payload); return }
    // Disk writes + JPEG encodes off the camera thread so the preview never stalls.
    runCatching {
      exportExecutor.execute {
        payload["exportedTo"] = runCatching { ScanStore.export(context, s).absolutePath }.getOrNull()
        listener.camComplete(payload)
      }
    }.onFailure { listener.camComplete(payload) }
  }

  /** The finds that have a place on the sharp picture. */
  private fun marksOf(result: Map<String, Any?>): List<SphereMark> = (result["spots"] as? List<*>).orEmpty().mapNotNull { s ->
    val m = s as? Map<*, *>
    val rel = (m?.get("picRel") as? Number)?.toDouble() ?: return@mapNotNull null
    SphereMark((m["id"] as? Number)?.toInt() ?: return@mapNotNull null, rel, (m["picElevation"] as? Number)?.toDouble() ?: return@mapNotNull null,
      RoomRecorder.mark(m)?.sights ?: emptyMap())
  }

  /** Nothing is being made of these two any more. */
  private fun made(pic: RoomPicture?, sharp: RoomPano?) {
    if (joining === sharp) joining = null
    if (making === pic) making = null
  }

  /**
   * The picture of the last sweep is not wanted, or ([all] = false) only its sharp part: the result then comes at once, or in a few
   * seconds while the depth model is at work, for where to go next still counts. Any thread.
   */
  fun skipPicture(all: Boolean) {
    lap?.let { endFloor(it.number, "other") }
    joining?.skipBand()
    if (all) making?.cancel()
  }

  /** The last sweep itself is thrown away: nothing more is made of it, and no plan either. Any thread. */
  fun dropPicture() {
    lap?.let { endFloor(it.number, "other") }
    joining?.cancel()
    making?.cancel()
  }

  /** Adds the room picture and each spot's place in it. The finds are the same with or without it. Export thread. */
  private fun withPicture(
    result: Map<String, Any?>, pic: RoomPicture?, sharp: RoomPano?, floor: FloorLap?, onPlan: (Map<String, Any?>?) -> Unit,
  ): Map<String, Any?> {
    val without = result + mapOf("pictureSharp" to false)
    if (pic == null || result["error"] != null) {
      pic?.cancel()
      sharp?.cancel()
      made(pic, sharp)
      return without
    }
    val began = SystemClock.elapsedRealtime()
    val before = sharp?.steps ?: 0
    fun told(done: Int) = listener.camProgress(mapOf("roomBuild" to listOf(done, before + RoomPicture.STEPS)))
    val band = sharp?.let { s ->
      s.marks = (result["spots"] as? List<*>).orEmpty().mapNotNull { RoomRecorder.mark(it as? Map<*, *>) }
      s.keepLevel = floor != null && RoomFloor.sphere(context)
      s.freeBytes = { runCatching { memory().second.availMem }.getOrDefault(Long.MAX_VALUE) }
      // After a lap the phone is warmer, and a warm one is slower: it may take the longer time, and gets its sharp picture for it.
      // Without that picture the lap was for nothing
      s.finish({ if (floor?.begun == true) 2 * RoomPicture.BAND_MS else RoomPicture.BAND_MS }, { told(it) }, onPlan)
    }
    // A band that took long must not cost the room its picture: storing it always gets its own time
    val now = SystemClock.elapsedRealtime()
    // For the dots of a report: where each find will be on the picture, as below. Nobody has judged them yet: they decide in the order
    // of the result, the strongest first. An older find of this room that counts for more makes JS ask again (records.ts, smallDone)
    val marks = (result["spots"] as? List<*>).orEmpty().mapNotNull { s ->
      val m = s as Map<*, *>
      (if (band != null) RoomRecorder.mark(m)?.let { sharp.place(it) } else null)
        ?: doubleArrayOf((m["relBearing"] as Number).toDouble(), (m["elevation"] as Number).toDouble())
    }
    val p = pic.finish(context, band, max(began + RoomPicture.ALL_MS, now + RoomPicture.STORE_MS), marks, marks.size) { told(before + it) }
    made(pic, sharp)
    if (p == null) return without
    val spots = (result["spots"] as? List<*>).orEmpty().map { s ->
      val m = s as Map<*, *>
      // On a sharp picture a mark belongs where the picture shows the thing; the bearing is seen from the phone.
      val on = if (p.sharp) RoomRecorder.mark(m)?.let { sharp?.place(it) } else null
      val rel = on?.get(0) ?: (m["relBearing"] as Number).toDouble()
      val up = on?.get(1) ?: (m["elevation"] as Number).toDouble()
      // How far it is, where the map of distances knows. For its place in the picture that always does; as a number only when the
      // size is known from the floor.
      val metres = band?.source?.let { it.depth?.metres(rel, up, it.topDeg.toDouble(), it.heightDeg.toDouble()) }
      val at = if (p.sharp && metres != null) RoomPicture.place(rel, up, metres) else RoomPicture.place(rel, up)
      m + mapOf("x" to at[0], "y" to at[1], "z" to at[2]) +
        (if (metres != null && band?.source?.depth?.by == "floor") mapOf("metres" to Math.round(metres * 10) / 10.0) else emptyMap()) +
        (if (on != null) mapOf("picRel" to on[0], "picElevation" to on[1]) else emptyMap())
    }
    return result + mapOf(
      "spots" to spots, "pictureId" to p.id, "thumb" to p.small?.thumb, "thumbLook" to p.small?.look, "pictureViews" to p.views, "pictureSharp" to p.sharp)
  }

  // ------------------------------------------------------------------ Lights-off test (docs/DARK_TRIGGER.md §4)

  private var dark: DarkSession? = null
  private var darkGen = 0

  private fun clockMs() = SystemClock.elapsedRealtimeNanos() / 1e6

  /** Returns false (synchronously) when this camera can't give the requested stimulus. */
  fun startDark(o: DarkOptions): Boolean {
    if (released) return false
    if (o.stimulus == "torch" && (facing != "back" || !hasFlash)) return false
    if (o.stimulus == "screen" && facing != "front") return false
    if (o.stimulus != "torch" && o.stimulus != "screen") return false
    handler.post {
      val c = caps
      // review 12: never fail silently on the handler, JS would wait for `ready` forever
      if (session == null || device == null || mode != "preview" || c == null) {
        listener.camDark(mapOf("kind" to "stopped", "reason" to "error", "message" to "Camera not ready"))
        return@post
      }
      ir.reset()
      val d = DarkSession(o, c.tsRealtime)
      dark = d
      motion.start()
      mode = "dark-arming"
      darkGen = ++scanGen
      if (facing == "back" && canManualFocus && o.afLock) darkFocus(d) else darkExposure(d)
    }
    return true
  }

  /** Rear: AF once, then focus stays locked (stored for the manual request). */
  private fun darkFocus(d: DarkSession) {
    val s = session ?: return
    val g = darkGen
    val t0 = clockMs()
    var done = false
    val cb = object : CameraCaptureSession.CaptureCallback() {
      override fun onCaptureCompleted(s2: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
        lastResult = result
        if (done || g != darkGen || dark !== d || r.tag != "dark-af" || clockMs() - t0 < 250) return
        val af = result.get(CaptureResult.CONTROL_AF_STATE)
        if (af == CaptureResult.CONTROL_AF_STATE_FOCUSED_LOCKED || af == CaptureResult.CONTROL_AF_STATE_NOT_FOCUSED_LOCKED) {
          done = true
          d.lockedFocus = result.get(CaptureResult.LENS_FOCUS_DISTANCE) ?: 0f
          darkExposure(d)
        }
      }
    }
    guard("darkFocus") {
      val b = baseRequest(withReader = false) ?: return
      b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO)
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
      b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_OFF)
      b.setTag("dark-af")
      s.setRepeatingRequest(b.build(), cb, handler)
      b.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
      s.capture(b.build(), cb, handler)
    }
    handler.postDelayed({
      if (!done && g == darkGen && dark === d) {
        done = true
        d.lockedFocus = lastResult?.get(CaptureResult.LENS_FOCUS_DISTANCE) ?: 0f
        darkExposure(d)
      }
    }, AF_LOCK_TIMEOUT_MS)
  }

  /** The shared exposure strategy (ExposureLock.kt): manual, image probe, or AE lock with the lights still on. */
  private fun darkExposure(d: DarkSession) {
    val c = caps ?: return
    when (c.darkMode()) {
      "manual" -> darkManual(d)
      "probe" -> darkProbe(d)
      else -> darkAeLock(d)
    }
  }

  private fun darkManual(d: DarkSession) {
    d.exposureMode = "manual"
    d.lockedExpNs = d.opts.exposureNs
    d.lockedIso = d.opts.iso
    d.check = ExposureCheck(d.lockedExpNs, d.lockedIso, null)
    darkGo(d)
  }

  /** review 8: 20 ms / ISO 800 alternating with 2.5 ms / ISO 100, as a repeating burst so a dropped reader frame
   *  doesn't matter (each frame is matched to its request by timestamp). */
  private fun darkProbe(d: DarkSession) {
    val s = session ?: return
    val p = ExposureProbe()
    d.probe = p
    val g = darkGen
    val cb = object : CameraCaptureSession.CaptureCallback() {
      override fun onCaptureStarted(s2: CameraCaptureSession, r: CaptureRequest, timestamp: Long, frameNumber: Long) {
        val tag = r.tag as? DarkProbeTag ?: return
        d.probeTs[timestamp] = tag.bright
        if (d.probeTs.size > 64) d.probeTs.remove(d.probeTs.keys.min())
      }
      override fun onCaptureCompleted(s2: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
        lastResult = result
        if (g != darkGen || dark !== d) return
        val ts = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
        d.putResult(ts, result.get(CaptureResult.SENSOR_EXPOSURE_TIME), result.get(CaptureResult.SENSOR_SENSITIVITY))
        probeJoin(d, ts)
      }
    }
    guard("darkProbe") {
      val burst = listOf(true, false).map { bright ->
        val b = baseRequest(withReader = true) ?: return
        b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
        b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, if (bright) p.brightExp else p.dimExp)
        b.set(CaptureRequest.SENSOR_SENSITIVITY, if (bright) p.brightIso else p.dimIso)
        b.set(CaptureRequest.SENSOR_FRAME_DURATION, 33_333_333L)
        darkFocusKeys(b, manualExp = true)
        b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_OFF)
        b.setTag(DarkProbeTag(bright))
        b.build()
      }
      s.setRepeatingBurst(burst, cb, handler)
    }
    handler.postDelayed({ if (g == darkGen && dark === d && d.probe === p) probeDecide(d) }, PROBE_TIMEOUT_MS)
  }

  /** Probe frames: central mean, matched to the request (onCaptureStarted) and the result (exposure echo). */
  private fun onDarkProbeFrame(img: Image) {
    val d = dark ?: return
    if (d.probe == null) return
    YuvUtil.copyY(img, scratch)
    d.probeMeans[img.timestamp] = YuvUtil.centralMean(scratch, img.width, img.height)
    probeJoin(d, img.timestamp)
  }

  private fun probeJoin(d: DarkSession, ts: Long) {
    val p = d.probe ?: return
    val mean = d.probeMeans[ts] ?: return
    val r = d.results[ts] ?: return
    val bright = d.probeTs.remove(ts) ?: return
    d.probeMeans.remove(ts); d.results.remove(ts)
    p.add(bright, mean, r[0].takeIf { it >= 0 }, r[1].toInt().takeIf { it >= 0 })
    if (p.done) probeDecide(d)
  }

  private fun probeDecide(d: DarkSession) {
    val p = d.probe ?: return
    d.probe = null
    d.probeLog = p.toMap()
    d.probeTs.clear(); d.probeMeans.clear(); d.results.clear()
    if (p.manualOk()) darkManual(d) else darkAeLock(d)
  }

  /** ae-lock: AE converges at maximum compensation WITH THE LIGHTS ON, then locks before waitDark (review 8). */
  private fun darkAeLock(d: DarkSession) {
    val s = session ?: return
    val c = caps ?: return
    d.exposureMode = "ae-lock"
    val g = darkGen
    val t0 = clockMs()
    var phase = 0 // 0 converging, 1 locking, 2 done
    fun lockNow() {
      if (phase != 0) return
      phase = 1
      guard("darkAeLock") {
        val b = darkArmRequest(lock = true) ?: return
        s.setRepeatingRequest(b.build(), aeCb, handler)
      }
      handler.postDelayed({ if (phase == 1 && g == darkGen && dark === d) { phase = 2; aeLocked(d, lastResult) } }, 500)
    }
    aeCbHook = { r, result ->
      if (g == darkGen && dark === d) {
        val ae = result.get(CaptureResult.CONTROL_AE_STATE)
        if (phase == 0 && r.tag == "dark-ae" && clockMs() - t0 > 250 && ae == CaptureResult.CONTROL_AE_STATE_CONVERGED) lockNow()
        else if (phase == 1 && r.tag == "dark-ae-lock" && ae == CaptureResult.CONTROL_AE_STATE_LOCKED) { phase = 2; aeLocked(d, result) }
      }
    }
    guard("darkAeConverge") {
      val b = darkArmRequest(lock = false) ?: return
      s.setRepeatingRequest(b.build(), aeCb, handler)
    }
    handler.postDelayed({ if (phase == 0 && g == darkGen && dark === d) lockNow() }, AE_CONVERGE_TIMEOUT_MS)
    if (c.compMax() == 0) Log.i(DARK_TAG, "note {\"aeComp\":\"unsupported\"}")
  }

  private var aeCbHook: ((CaptureRequest, TotalCaptureResult) -> Unit)? = null
  private val aeCb = object : CameraCaptureSession.CaptureCallback() {
    override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
      aeCbHook?.invoke(r, result)
    }
  }

  private fun darkArmRequest(lock: Boolean): CaptureRequest.Builder? {
    val c = caps ?: return null
    val b = baseRequest(withReader = false) ?: return null
    b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
    b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, c.compMax())
    b.set(CaptureRequest.CONTROL_AE_LOCK, lock)
    if (lock && c.awbLock) b.set(CaptureRequest.CONTROL_AWB_LOCK, true)
    darkFocusKeys(b, manualExp = false)
    b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_OFF)
    b.setTag(if (lock) "dark-ae-lock" else "dark-ae")
    return b
  }

  private fun aeLocked(d: DarkSession, r: TotalCaptureResult?) {
    aeCbHook = null
    d.lockedExpNs = r?.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L
    d.lockedIso = r?.get(CaptureResult.SENSOR_SENSITIVITY) ?: 0
    d.check = ExposureCheck(d.lockedExpNs, d.lockedIso, null)
    darkGo(d)
  }

  /** Focus per §4.2: manual focus distance on the rear, AF OFF on fixed-focus cameras (A52s front), else AUTO. */
  private fun darkFocusKeys(b: CaptureRequest.Builder, manualExp: Boolean) {
    val c = caps
    val d = dark
    when {
      manualExp && canManualFocus && d != null && d.lockedFocus > 0f -> {
        b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
        b.set(CaptureRequest.LENS_FOCUS_DISTANCE, d.lockedFocus)
      }
      c == null || c.afOffOnly -> b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
      else -> b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO) // stays locked after the trigger
    }
  }

  private fun darkRequest(stim: Boolean): CaptureRequest? {
    val d = dark ?: return null
    val c = caps ?: return null
    val b = baseRequest(withReader = true) ?: return null
    if (c.awbLock) b.set(CaptureRequest.CONTROL_AWB_LOCK, true) // locked with the lights on, so tint stays stable
    if (d.exposureMode == "manual") {
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
      b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, d.lockedExpNs)
      b.set(CaptureRequest.SENSOR_SENSITIVITY, d.lockedIso)
      b.set(CaptureRequest.SENSOR_FRAME_DURATION, 33_333_333L)
    } else {
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
      b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, c.compMax())
      b.set(CaptureRequest.CONTROL_AE_LOCK, true)
    }
    darkFocusKeys(b, manualExp = d.exposureMode == "manual")
    b.set(CaptureRequest.FLASH_MODE,
      if (stim && facing == "back") CameraMetadata.FLASH_MODE_TORCH else CameraMetadata.FLASH_MODE_OFF)
    b.setTag(DarkTag(d.seq, stim))
    return b.build()
  }

  /** Exposure fixed: start the run request and tell JS. */
  private fun darkGo(d: DarkSession) {
    val s = session ?: return
    if (dark !== d) return
    guard("darkRequest") {
      val r = darkRequest(false) ?: return
      s.setRepeatingRequest(r, darkCallback, handler)
      mode = "dark"
    }
    if (mode != "dark") return
    val c = caps
    val tsSource = if (c?.tsRealtime == true) "realtime" else "estimated"
    val torch = facing == "back" && hasFlash
    listener.camDark(mapOf(
      "kind" to "ready", "t" to clockMs(), "facing" to facing, "exposure" to d.exposureMode,
      "exposureNs" to d.lockedExpNs.toDouble(), "iso" to d.lockedIso, "tsSource" to tsSource,
      "perFrame" to perFrameControl, "torch" to torch, "als" to false,
    ))
    val o = JSONObject().put("facing", facing).put("exp", d.exposureMode).put("expNs", d.lockedExpNs).put("iso", d.lockedIso)
      .put("tsSrc", tsSource).put("perFrame", perFrameControl).put("torch", torch).put("als", false)
      .put("frame", "${frameSize.width}x${frameSize.height}").put("stimulus", d.opts.stimulus)
    d.probeLog?.let { o.put("probe", JSONObject(it)) }
    Log.i(DARK_TAG, "ready $o")
  }

  private val darkCallback = object : CameraCaptureSession.CaptureCallback() {
    override fun onCaptureStarted(s: CameraCaptureSession, r: CaptureRequest, timestamp: Long, frameNumber: Long) {
      val d = dark ?: return
      val tag = r.tag as? DarkTag ?: return
      if (tag.seq > d.ackedSeq) {
        // the first frame exposed with the new torch state: its start is the switch time
        d.ackedSeq = tag.seq
        d.ackFrame = frameNumber
        d.ackT = d.timestampMs(timestamp)
        d.noteStim(tag.stim, d.ackT, "torch")
        listener.camDark(mapOf("kind" to "torch", "on" to tag.stim, "t" to d.ackT, "flashState" to -1))
      }
    }
    override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
      val d = dark ?: return
      val ts = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
      d.putResult(ts, result.get(CaptureResult.SENSOR_EXPOSURE_TIME), result.get(CaptureResult.SENSOR_SENSITIVITY))
      if (result.frameNumber == d.ackFrame) {
        d.ackFrame = -1
        val tag = r.tag as? DarkTag
        Log.i(DARK_TAG, "torchAck {\"on\":${tag?.stim},\"ack\":${d.ackT},\"flashState\":${result.get(CaptureResult.FLASH_STATE) ?: -1}}")
      }
    }
  }

  /** Torch mode only: the exact switch time comes back as {kind:'torch'} from onCaptureStarted. */
  fun setDarkStimulus(on: Boolean) {
    handler.post {
      val d = dark ?: return@post
      val s = session ?: return@post
      if (mode != "dark" || facing != "back") return@post
      d.seq++
      d.stimOn = on
      guard("darkStimulus") { s.setRepeatingRequest(darkRequest(on) ?: return@post, darkCallback, handler) }
    }
  }

  /** Screen mode: ScreenLight's vsync time of a FULL/BLACK switch, for the stimMeasured log line. */
  fun noteDarkScreen(on: Boolean, tMs: Double) {
    handler.post { dark?.noteStim(on, tMs, "screen") }
  }

  private fun onDarkFrame(img: Image) {
    val d = dark ?: return
    d.frames++
    d.observeOffset(img.timestamp)
    if (d.stride > 1 && d.frames % d.stride != 0) { d.results.remove(img.timestamp); return }
    val t0 = SystemClock.elapsedRealtimeNanos()
    val t = d.timestampMs(img.timestamp)
    val w = img.width; val h = img.height
    YuvUtil.copyY(img, scratch)
    ir.process(scratch, w, h, img, sensorOrientation, mirror = facing == "front")
    d.add(img.timestamp, t, ir.sceneMean, motion.speed, ir.lastDets)
    d.noteProc((SystemClock.elapsedRealtimeNanos() - t0) / 1e6f)
    val now = clockMs()
    d.flushIfDue(now)?.let { listener.camDark(it) }
    d.statIfDue(now)?.let { Log.i(DARK_TAG, it) }
    d.stimLog?.let { Log.i(DARK_TAG, it); d.stimLog = null }
  }

  /** Idempotent. Final flush, `stopped`, then the normal preview (AE on, torch off unless previewTorch). */
  fun stopDark(reason: String) {
    handler.post { stopDarkNow(reason, null) }
  }

  private fun stopDarkNow(reason: String, message: String?) {
    val d = dark ?: return
    dark = null
    aeCbHook = null
    scanGen++
    darkGen = scanGen
    motion.stop()
    d.flushIfDue(clockMs(), force = true)?.let { listener.camDark(it) }
    listener.camDark(mapOf("kind" to "stopped", "reason" to reason, "message" to message))
    Log.i(DARK_TAG, "stopped {\"reason\":\"$reason\",\"frames\":${d.frames},\"stride\":${d.stride}}")
    if (session != null) startPreview()
  }

  // ------------------------------------------------------------------ two-light lens test (docs/TWO_LIGHT.md §4)

  /** Camera-thread state of one two-light run. */
  private class Tl(val id: String, val o: TwoLightOptions, val light: ScreenLight, val lightGen: Int, val geom: TlGeometry,
                   val c: CamCaps, val expMode: String, val w: Int, val h: Int) {
    val startMs = SystemClock.elapsedRealtime()
    var gen = 0
    val steps = TwoLightPlan.steps(o)
    val changes = ArrayList<TlChange>()
    val touches = ArrayList<TlTouch>()
    var nearAtNs = 0L
    var meterResult: TotalCaptureResult? = null
    var meterStartMs = 0L
    var check: ExposureCheck? = null
    var held = false
    var tonemap = "lut22"
    val results = LinkedHashMap<Long, LongArray>() // ts -> exp, iso, boost, skew (-1 = not reported)
    val frames = ArrayList<TlFrame>()
    val work = ShortArray((w / 2) * (h / 2))
    /** Frames waiting for their capture result (Camera2 delivers the image and the result in either order). */
    val pending = ArrayDeque<TlPending>()
    val freeBufs = ArrayDeque<ShortArray>()
    var flushed = false
    var marginNs = 12_000_000L
    var latencyNs = 0L
    var latencySource = "sync"
    var fit: LatencyFit? = null
    var syncLog: JSONObject? = null
    var lumaCheck = true
    var dn = 0f; var ln = 0f
    var ambientRatio = 0f
    var tail = false
    var refreshHz = 0f
    // the open cycle
    var cur = -1
    var curLastPos = -1
    val sums = Array(4) { IntArray((w / 2) * (h / 2)) } // N, F, D1, D2
    val counts = IntArray(4)
    val lumaSums = DoubleArray(4)
    val axes = Array(2) { DoubleArray(3) } // N, F: sum of angleX, angleY, angleZ
    var lumaRej = 0; var lumaRejF = 0; var expMoved = 0; var shaky = 0; var gyroMax = 0.0
    val stepClean = HashMap<Int, Int>()
    // closed cycles
    var closed = 0
    val valid = ArrayList<TlCycle>()
    val lifts = ArrayList<DoubleArray>() // per valid cycle: N-D, F-D (meanLin)
    val why = ArrayList<String>()
    val exportCycles = ArrayList<Pair<TlCycle, JSONObject>>()
    var finishAsked = false
    var finishing = false
    var lastChangeNs = 0L
  }

  /** One frame's work-buffer copy and gyro reading, kept until its TotalCaptureResult is known. */
  private class TlPending(val ts: Long, val buf: ShortArray, val meanLin: Float, val speed: Double,
                          val ax: Double, val ay: Double, val az: Double)

  @Volatile private var tl: Tl? = null

  /** Returns false (synchronously) unless the front camera's session is open. [light] is already shown (BLACK). */
  fun startTwoLight(o: TwoLightOptions, light: ScreenLight, geom: TlGeometry, lightGen: Int): Boolean {
    if (released || facing != "front" || session == null) return false
    if (mode.startsWith("dark") || mode.startsWith("tl_") || mode == "metering" || mode == "scanning") return false
    val v = o.validated()
    handler.post {
      val c = caps
      val ch = chars
      if (session == null || device == null || c == null || ch == null || mode != "preview") {
        listener.camTwoLight(lightGen, tlFail(null, "camera", "Camera not ready"))
        main.post { light.hide(lightGen) }
        return@post
      }
      if (ch.get(CameraCharacteristics.LENS_FACING) != CameraMetadata.LENS_FACING_FRONT) {
        listener.camTwoLight(lightGen, tlFail(null, "no_front_camera", null))
        main.post { light.hide(lightGen) }
        return@post
      }
      val expMode = c.twoLightMode()
      if (expMode == null) {
        listener.camTwoLight(lightGen, tlFail(null, "exposure", "No exposure lock on this camera"))
        main.post { light.hide(lightGen) }
        return@post
      }
      val id = "tl_" + java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US).format(java.util.Date())
      val t = Tl(id, v, light, lightGen, geom, c, expMode, frameSize.width, frameSize.height)
      t.gen = ++scanGen
      t.refreshHz = WindowLight.pinnedHz.takeIf { it > 0f } ?: displayHz()
      // review 15: 12 ms only when the panel runs at >= 110 Hz, else one 60 Hz vsync plus the scan-out
      t.marginNs = if (t.refreshHz >= 110f) 12_000_000L else 20_000_000L
      tl = t
      motion.start()
      mode = "tl_count"
      if (!tlRepeating(t, lock = false)) return@post
      tlCountdown(t, v.countdownMs)
    }
    return true
  }

  fun cancelTwoLight() {
    handler.post { tl?.let { endTwoLightNow(it, "cancelled", null) } }
  }

  private fun displayHz(): Float = runCatching {
    (context.getSystemService(Context.DISPLAY_SERVICE) as android.hardware.display.DisplayManager)
      .getDisplay(android.view.Display.DEFAULT_DISPLAY).refreshRate
  }.getOrDefault(60f)

  private fun tlProgress(m: Map<String, Any?>) = listener.camProgress(mapOf("twoLight" to m))

  private fun tlCountdown(t: Tl, ms: Int) {
    if (tl !== t) return
    tlProgress(mapOf("phase" to "countdown", "remainingMs" to ms))
    if (ms <= 0) { tlMeter(t); return }
    val step = minOf(1000, ms)
    handler.postDelayed({ if (tl === t && t.gen == scanGen && mode == "tl_count") tlCountdown(t, ms - step) }, step.toLong())
  }

  /** The two-light request: ImageReader only (review 14), processing off (review 9), AE metering or locked. */
  private fun tlRequest(t: Tl, lock: Boolean, trigger: Boolean = false): CaptureRequest? {
    val d = device ?: return null
    val rd = reader ?: return null
    val b = d.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
    b.addTarget(rd.surface)
    b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
    b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(30, 30))
    b.set(CaptureRequest.CONTROL_AE_ANTIBANDING_MODE, CameraMetadata.CONTROL_AE_ANTIBANDING_MODE_AUTO)
    t.c.applyTwoLightProcessing(b)
    // review 24: fixed-focus cameras only take OFF; autofocus ones trigger once while metering, then stay locked (AUTO)
    if (t.c.afOffOnly) b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
    else {
      b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO)
      if (trigger) b.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
    }
    val chk = t.check
    if (lock && t.expMode == "manual" && chk != null) {
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
      b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, chk.exposureNs)
      b.set(CaptureRequest.SENSOR_SENSITIVITY, chk.iso)
      b.set(CaptureRequest.SENSOR_FRAME_DURATION, 33_333_333L)
      // review 8: without it the default 100 would make the run darker than metered
      if (t.c.boostReq && chk.boost != null) b.set(CaptureRequest.CONTROL_POST_RAW_SENSITIVITY_BOOST, chk.boost)
    } else {
      b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
      b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, t.c.compFor(t.o.evBias))
      b.set(CaptureRequest.CONTROL_AE_LOCK, lock)
    }
    if (t.c.awbLock) b.set(CaptureRequest.CONTROL_AWB_LOCK, lock)
    b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_OFF)
    b.setTag("tl")
    return b.build()
  }

  private fun tlRepeating(t: Tl, lock: Boolean): Boolean {
    val s = session ?: return false
    var ok = false
    guard("twoLightRequest") {
      val r = tlRequest(t, lock) ?: return@guard
      s.setRepeatingRequest(r, tlCallback, handler)
      ok = true
    }
    if (!ok && tl === t) endTwoLightNow(t, "camera", "Camera request failed")
    return ok
  }

  private val tlCallback = object : CameraCaptureSession.CaptureCallback() {
    override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
      val t = tl ?: return
      val ts = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
      t.results[ts] = longArrayOf(
        result.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: -1L,
        (result.get(CaptureResult.SENSOR_SENSITIVITY) ?: -1).toLong(),
        (result.get(CaptureResult.CONTROL_POST_RAW_SENSITIVITY_BOOST) ?: -1).toLong(),
        result.get(CaptureResult.SENSOR_ROLLING_SHUTTER_SKEW) ?: -1L,
      )
      while (t.results.size > 64) t.results.remove(t.results.keys.first())
      when (mode) {
        "tl_meter" -> onTlMeter(t, result, ts)
        "tl_lock" -> onTlLock(t, result)
        "tl_sync", "tl_run" -> { drainTl(t); tlDrainFrames(t) }
      }
    }
  }

  private fun drainTl(t: Tl) {
    while (true) {
      val ch = t.light.changes.poll() ?: break
      t.changes.add(ch)
      if (ch.step < 0 && ch.light == TlLight.NEAR && t.nearAtNs == 0L) t.nearAtNs = ch.tNs
    }
    while (true) { t.touches.add(t.light.touches.poll() ?: break) }
  }

  /** Meter under the NEAR band: lock once AE has converged >= 400 ms after the band appeared, or at 1500 ms. */
  private fun tlMeter(t: Tl) {
    mode = "tl_meter"
    t.meterStartMs = SystemClock.elapsedRealtime()
    tlProgress(mapOf("phase" to "metering"))
    main.post { t.light.hold(TlLight.NEAR, t.lightGen) }
    if (!t.c.afOffOnly) session?.let { s -> guard("twoLightAf") { s.capture(tlRequest(t, false, trigger = true) ?: return@guard, tlCallback, handler) } }
    handler.postDelayed({ if (tl === t && mode == "tl_meter") tlLock(t) }, 1600)
  }

  private fun onTlMeter(t: Tl, r: TotalCaptureResult, ts: Long) {
    drainTl(t)
    if (t.nearAtNs == 0L || ts < t.nearAtNs) return
    t.meterResult = r
    if (ts - t.nearAtNs >= 400_000_000L && r.get(CaptureResult.CONTROL_AE_STATE) == CaptureResult.CONTROL_AE_STATE_CONVERGED) tlLock(t)
  }

  private fun tlLock(t: Tl) {
    if (tl !== t || mode != "tl_meter") return
    val r = t.meterResult ?: lastResult
    val exp = r?.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: 0L
    val iso = r?.get(CaptureResult.SENSOR_SENSITIVITY) ?: 0
    val o = JSONObject().put("ms", SystemClock.elapsedRealtime() - t.meterStartMs)
      .put("aeState", r?.get(CaptureResult.CONTROL_AE_STATE) ?: -1).put("exp", exp).put("iso", iso)
      .put("evComp", t.c.compFor(t.o.evBias))
      .put("aeMaxed", iso >= t.c.isoRange.upper * 0.98 && exp >= 30_000_000L)
    tlLog("meter", o)
    t.check = ExposureCheck.from(r, exp, iso)
    mode = "tl_lock"
    tlLockSeen = 0
    if (!tlRepeating(t, lock = true)) return
    handler.postDelayed({ if (tl === t && mode == "tl_lock") tlLocked(t, lastResult) }, 500)
  }

  private var tlLockSeen = 0
  private fun onTlLock(t: Tl, r: TotalCaptureResult) {
    // skip the frames already in flight with the metering request
    if (++tlLockSeen < 3) return
    val ok = if (t.expMode == "manual") t.check?.moved(r) == false
      else r.get(CaptureResult.CONTROL_AE_STATE) == CaptureResult.CONTROL_AE_STATE_LOCKED
    if (ok) tlLocked(t, r)
  }

  private fun tlLocked(t: Tl, r: TotalCaptureResult?) {
    if (tl !== t || mode != "tl_lock") return
    tlLockSeen = 0
    val metered = t.check
    val locked = ExposureCheck.from(r, metered?.exposureNs ?: 0L, metered?.iso ?: 0)
    t.held = metered != null && !metered.moved(locked.exposureNs, locked.iso, locked.boost)
    t.check = locked
    t.tonemap = if (r?.get(CaptureResult.TONEMAP_MODE) == CameraMetadata.TONEMAP_MODE_CONTRAST_CURVE) "linear" else "lut22"
    tlLog("lock", JSONObject().put("exp", locked.exposureNs).put("iso", locked.iso).put("boost", locked.boost ?: -1)
      .put("held", t.held).put("fallback", JSONObject.NULL).put("aeState", r?.get(CaptureResult.CONTROL_AE_STATE) ?: -1))
    val g = t.geom
    tlLog("start", JSONObject().put("id", t.id).put("cam", cameraId ?: "?").put("mode", t.expMode)
      .put("tsSource", if (t.c.tsRealtime) "realtime" else "unknown").put("tonemap", t.tonemap)
      .put("refreshHz", t.refreshHz.toDouble()).put("postRawBoost", locked.boost ?: -1).put("marginMs", t.marginNs / 1_000_000)
      .put("geom", JSONObject().put("camX", g.camX.toDouble()).put("camY", g.camY.toDouble()).put("pxPerMm", g.pxPerMm.toDouble())
        .put("fromCutout", g.fromCutout).put("near", JSONArray(g.nearRect.map { it.toDouble() }))
        .put("far", JSONArray(g.farRect.map { it.toDouble() })).put("keepOut", g.keepOutPx.toDouble()))
      .put("opts", JSONObject().put("targetCycles", t.o.targetCycles).put("maxCycles", t.o.maxCycles).put("litMs", t.o.litMs)
        .put("darkMs", t.o.darkMs).put("evBias", t.o.evBias).put("halfWidthMm", t.o.halfWidthMm).put("depthMm", t.o.depthMm)
        .put("keepOutMm", t.o.keepOutMm).put("export", t.o.export))
      .put("darkMsPlanned", JSONArray(t.steps.filter { it.role == 'D' && it.cycle >= 0 }.map { it.holdMs })))
    mode = "tl_sync"
    tlProgress(mapOf("phase" to "sync"))
    main.post { t.light.run(t.steps, t.lightGen) { handler.post { tlOnFinished(t) } } }
  }

  private fun onTwoLightFrame(img: Image) {
    val t = tl ?: return
    drainTl(t)
    if (mode != "tl_sync" && mode != "tl_run") return
    if (t.check == null) return
    val buf = t.freeBufs.removeFirstOrNull() ?: ShortArray(t.work.size)
    val meanLin = YuvUtil.halfLin16(img, buf, t.tonemap == "linear")
    t.pending.addLast(TlPending(img.timestamp, buf, meanLin, motion.speed, motion.angleX, motion.angleY, motion.angleZ))
    tlDrainFrames(t)
  }

  /**
   * Hands the waiting frames on in order, each once its capture result is in. A result still missing after
   * TL_RESULT_WAIT later frames (or at the end, [all]) counts as moved: the every-frame exposure check (review 8)
   * can't pass a frame it never saw.
   */
  private fun tlDrainFrames(t: Tl, all: Boolean = false) {
    while (tl === t) {
      val p = t.pending.firstOrNull() ?: return
      val r = t.results[p.ts]
      if (r == null && !all && t.pending.size <= TL_RESULT_WAIT) return
      t.pending.removeFirst()
      tlFrame(t, p, r)
      t.freeBufs.addLast(p.buf)
    }
  }

  private fun tlFrame(t: Tl, p: TlPending, r: LongArray?) {
    val chk = t.check ?: return
    val ts = p.ts
    val e = r?.get(0)?.takeIf { it > 0 } ?: chk.exposureNs
    val skew = r?.get(3)?.takeIf { it > 0 } ?: 30_000_000L
    val f = TlFrame(ts, skew + e, p.meanLin, p.speed, p.ax, p.ay, p.az)
    t.frames.add(f)
    val moved = r == null || chk.moved(r[0].takeIf { it >= 0 }, r[1].toInt().takeIf { it >= 0 }, r[2].toInt().takeIf { it >= 0 })
    if (mode == "tl_sync") {
      if (t.changes.none { it.step >= TwoLightPlan.SYNC_STEPS } && !t.finishing) return
      if (!fitSync(t)) return
      mode = "tl_run"
      tlProgress(mapOf("phase" to "cycles", "cycle" to 0, "validCycles" to 0, "targetCycles" to t.o.targetCycles, "steady" to true))
    }
    accumulate(t, f, p.buf, moved)
    if (t.finishing && ts > t.lastChangeNs + t.latencyNs + t.marginNs) finishTwoLight(t)
  }

  /** Latency fit on the SYNC frames (BLACK 300, NEAR 300, BLACK 500), then the early stops. false = run ended. */
  private fun fitSync(t: Tl): Boolean {
    val syncSteps = t.steps.subList(0, TwoLightPlan.SYNC_STEPS)
    val (from, to) = if (t.c.tsRealtime) -60 to 200 else -100 to 250
    val plain = TwoLightLabel.fitLatency(t.frames, t.changes, syncSteps, t.marginNs, from, to)
    // the plateau middle alone is off by up to half a frame interval; refine it as tools/twolight.py does
    val fit = TwoLightLabel.refineLatency(plain, t.frames, t.changes, syncSteps, t.check?.exposureNs ?: 0L)
    t.fit = fit
    var nN = 0; var nD = 0
    val dAfter = ArrayList<Float>()
    for (f in t.frames) {
      val s = TwoLightLabel.label(f.ts, f.spanNs, t.changes, syncSteps, fit.latencyNs, t.marginNs)
      if (s < 0) continue
      if (syncSteps[s].role == 'N') nN++ else nD++
      if (s == 2) dAfter.add(f.meanLin)
    }
    t.ambientRatio = if (fit.litMean > 0f) fit.darkMean / fit.litMean else 1f
    var verdict = "ok"
    val prefKey = "tl_L_${android.os.Build.MODEL}_${t.refreshHz.roundToInt()}"
    val prefs = context.getSharedPreferences("glintguard", Context.MODE_PRIVATE)
    if (fit.contrast >= 1.5f) {
      t.latencyNs = fit.latencyNs
      t.latencySource = "sync"
      t.dn = fit.darkMean; t.ln = fit.litMean
      if (fit.contrast >= 3f) prefs.edit().putString(prefKey, (fit.latencyNs / 1_000_000L).toString()).apply()
      // review 9: residue of the near step in the first dark frame = temporal processing; drop one more frame per step
      if (dAfter.size >= 3) {
        val rest = dAfter.drop(1).average().toFloat()
        t.tail = dAfter[0] - rest > 0.05f * fit.contrast
      }
    } else {
      // review 11: a small dark object against a far background is the main target; don't stop, use the stored L
      verdict = "low_contrast"
      val def = prefs.getString(prefKey, null)?.toLongOrNull()
      if (def != null) {
        t.latencyNs = def * 1_000_000L
        t.latencySource = "default"
        t.marginNs = 20_000_000L
        t.lumaCheck = false
      }
    }
    // too bright: room light swamps the screen. Same rule as tools/twolight.py sync_verdict: only when the room is
    // clearly lit (dark-step mean >= 4 lin). A dark room seen far away or at high ISO also gives a high ratio from
    // the black level and noise, and continues (T0).
    val tooBright = t.ambientRatio > 0.5f && fit.darkMean >= TL_LIT_ROOM_LIN
    if (tooBright) verdict = "too_bright"
    val o = JSONObject().put("L_ms", t.latencyNs / 1_000_000L).put("L_plain", plain.latencyNs / 1_000_000L).put("plateau", JSONArray(fit.plateauMs.toList()))
      .put("contrast", fit.contrast.toDouble()).put("nearMean", fit.litMean.toDouble()).put("darkMean", fit.darkMean.toDouble())
      .put("ambientRatio", t.ambientRatio.toDouble()).put("nN", nN).put("nD", nD).put("verdict", verdict)
      .put("L_source", t.latencySource).put("tail", t.tail).put("marginMs", t.marginNs / 1_000_000L)
    t.syncLog = o
    tlLog("sync", o)
    if (tooBright) { endTwoLightNow(t, "too_bright", null); return false }
    if (verdict == "low_contrast" && t.latencySource != "default") { endTwoLightNow(t, "timing", null); return false }
    return true
  }

  private fun accumulate(t: Tl, f: TlFrame, buf: ShortArray, expMoved: Boolean) {
    val s = TwoLightLabel.label(f.ts, f.spanNs, t.changes, t.steps, t.latencyNs, t.marginNs)
    if (s < TwoLightPlan.SYNC_STEPS) return
    val st = t.steps[s]
    if (st.cycle != t.cur) {
      if (t.cur >= 0) closeCycle(t, complete = true)
      if (tl !== t || t.finishAsked) return // the target was reached: the cut-short next cycle is not used
      t.cur = st.cycle
    }
    val pos = TwoLightPlan.posInCycle(s)
    t.curLastPos = maxOf(t.curLastPos, pos)
    if (expMoved) { t.expMoved++; return }
    val seen = t.stepClean[s] ?: 0
    t.stepClean[s] = seen + 1
    if (t.tail && seen == 0) return
    if (t.lumaCheck) {
      val span = t.ln - t.dn
      val ok = if (st.role == 'D') f.meanLin <= t.dn + 0.25f * span else f.meanLin >= t.dn + 0.4f * span
      if (!ok) { t.lumaRej++; if (st.role == 'F') t.lumaRejF++; return }
    }
    // review 6: the scan's 0.15 rad/s gate; a 33 ms frame at 0.35 rad/s smears ~5.5 work px
    if (f.speed > TL_STEADY_RAD_S) { t.shaky++; return }
    t.gyroMax = maxOf(t.gyroMax, f.speed)
    val k = when { st.role == 'N' -> 0; st.role == 'F' -> 1; pos == 1 -> 2; else -> 3 }
    val sum = t.sums[k]
    val w = buf
    for (i in w.indices) sum[i] += w[i]
    t.counts[k]++
    t.lumaSums[k] += f.meanLin.toDouble()
    if (k < 2) { t.axes[k][0] += f.ax; t.axes[k][1] += f.ay; t.axes[k][2] += f.az }
  }

  private fun closeCycle(t: Tl, complete: Boolean) {
    val c = t.cur
    if (c < 0) return
    t.cur = -1
    val n = t.work.size
    val (nN, nF, nD1, nD2) = t.counts.toList()
    val focal = focalPx / 2 // work px
    var dAng = 0.0; var roll = 0.0
    val shift = floatArrayOf(0f, 0f)
    if (nN > 0 && nF > 0) {
      val dx = t.axes[1][0] / nF - t.axes[0][0] / nN
      val dy = t.axes[1][1] / nF - t.axes[0][1] / nN
      dAng = Math.toDegrees(kotlin.math.hypot(dx, dy))
      roll = Math.toDegrees(abs(t.axes[1][2] / nF - t.axes[0][2] / nN))
      // front camera, true (un-mirrored) upright view: u = +ωy·f, v = -ωx·f; then into sensor axes (see TlCycle)
      val du = dy * focal; val dv = -dx * focal
      val (sx, sy) = when ((sensorOrientation % 360 + 360) % 360) {
        90 -> dv to -du
        180 -> -du to -dv
        270 -> -dv to du
        else -> du to dv
      }
      // tools/twolight.py convention: the shift that moves F onto N (position in N minus position in F)
      shift[0] = (-sx).toFloat(); shift[1] = (-sy).toFloat()
    }
    // review 2: a touch on either band (dilated 5 mm) during the cycle means it may have been covered
    val cs = t.changes.filter { it.step >= 0 && it.step < t.steps.size && t.steps[it.step].cycle == c }
    val c0 = cs.firstOrNull()?.tNs ?: 0L
    val c1 = cs.lastOrNull()?.let { it.tNs + t.steps[it.step].holdMs * 1_000_000L } ?: 0L
    val dil = 5f * t.geom.pxPerMm
    fun inRect(x: Float, y: Float, r: FloatArray) = x >= r[0] - dil && x <= r[2] + dil && y >= r[1] - dil && y <= r[3] + dil
    val touched = t.touches.count { it.tNs in c0..c1 && (inRect(it.x, it.y, t.geom.nearRect) || inRect(it.x, it.y, t.geom.farRect)) }
    val enough = nN >= 2 && nF >= 2 && nD1 >= 1 && nD2 >= 1 && nD1 + nD2 >= 2
    val why: String? = when {
      !complete -> "incomplete"
      t.expMoved > 0 -> "exposure"
      touched > 0 -> "covered"
      dAng > TL_MAX_ANGLE_DEG || roll > TL_MAX_ROLL_DEG -> "moved"
      // review 2: far frames too dark to pass the luma check = the bottom band was likely covered
      nF < 2 && t.lumaRejF >= 2 && nN >= 2 -> "covered"
      !enough -> if (t.shaky > 0 && t.shaky >= t.lumaRej) "moved" else "timing"
      else -> null
    }
    fun mean(k: Int) = ShortArray(n).also { out ->
      val cnt = t.counts[k]
      if (cnt > 0) { val s = t.sums[k]; for (i in 0 until n) out[i] = ((s[i] / cnt + 2) / 4).toShort() }
    }
    val cyc = TlCycle(c, mean(0), mean(1), mean(2), mean(3), nN, nF, nD1 + nD2, dAng, shift)
    val ok = why == null
    if (complete) t.closed++
    if (ok) {
      t.valid.add(cyc)
      val dl = (t.lumaSums[2] + t.lumaSums[3]) / (nD1 + nD2)
      t.lifts.add(doubleArrayOf(t.lumaSums[0] / nN - dl, t.lumaSums[1] / nF - dl))
    } else if (why != "incomplete") t.why.add(why)
    val log = JSONObject().put("c", c).put("order", if (c % 2 == 0) "NDFD" else "FDND")
      .put("clean", JSONObject().put("N", nN).put("F", nF).put("D", nD1 + nD2).put("D1", nD1).put("D2", nD2))
      .put("lumaRej", t.lumaRej).put("expMoved", t.expMoved).put("shaky", t.shaky).put("gyroMax", t.gyroMax)
      .put("dAngDeg", dAng).put("rollDeg", roll).put("gyroShift", JSONArray(shift.map { it.toDouble() }))
      .put("touches", touched).put("valid", ok).put("why", why ?: JSONObject.NULL)
    tlLog("cycle", log)
    if (t.o.export && complete) t.exportCycles.add(cyc to log)
    // reset the sums for the next cycle (arrays reused)
    for (k in 0 until 4) { t.sums[k].fill(0); t.counts[k] = 0; t.lumaSums[k] = 0.0 }
    for (a in t.axes) a.fill(0.0)
    t.lumaRej = 0; t.lumaRejF = 0; t.expMoved = 0; t.shaky = 0; t.gyroMax = 0.0; t.curLastPos = -1
    if (complete) {
      val steady = why != "moved"
      tlProgress(mapOf("phase" to "cycles", "cycle" to t.closed, "validCycles" to t.valid.size,
        "targetCycles" to t.o.targetCycles, "steady" to steady))
      if (t.valid.size >= t.o.targetCycles && !t.finishAsked) {
        t.finishAsked = true
        main.post { t.light.finishSequence(t.lightGen) }
      }
    }
  }

  /** review 7: after the last change, wait for a frame past lastChange + L + M (frames are ~100 ms in flight), or 500 ms. */
  private fun tlOnFinished(t: Tl) {
    if (tl !== t || t.finishing) return
    drainTl(t)
    t.finishing = true
    t.lastChangeNs = t.changes.lastOrNull()?.tNs ?: 0L
    handler.postDelayed({ if (tl === t) finishTwoLight(t) }, 500)
  }

  private fun finishTwoLight(t: Tl) {
    if (tl !== t) return
    // the frames still waiting for a result go in first (this may finish the run from inside)
    if (!t.flushed) { t.flushed = true; tlDrainFrames(t, all = true); if (tl !== t) return }
    if (mode == "tl_sync" && !fitSync(t)) return
    // the open cycle counts only if all four of its steps ran and the target wasn't reached yet
    if (t.cur >= 0) closeCycle(t, complete = !t.finishAsked && t.curLastPos >= 3)
    mode = "tl_analysing"
    tlProgress(mapOf("phase" to "analysing"))
    tl = null
    scanGen++
    motion.stop()
    startPreview()
    main.post { t.light.hide(t.lightGen) }
    if (t.o.diagnostic) tlLog("light", JSONObject().put("changes", JSONArray(t.changes.map {
      JSONArray(listOf(it.step, it.light.name, it.tNs / 1e6))
    })))

    val base = tlBase(t)
    var reason: String? = null
    if (t.valid.size < 3) {
      reason = t.why.groupingBy { it }.eachCount().maxByOrNull { it.value }?.key ?: "timing"
    }
    // review 16: refit L on the cycle frames; labels can't be trusted if it disagrees by more than M
    if (reason == null) {
      val firstCycle = t.changes.firstOrNull { it.step >= TwoLightPlan.SYNC_STEPS }?.tNs ?: Long.MAX_VALUE
      val cycFrames = t.frames.filter { it.ts > firstCycle - 300_000_000L }
      val (from, to) = if (t.c.tsRealtime) -60 to 200 else -100 to 250
      val refit = TwoLightLabel.fitLatency(cycFrames, t.changes, t.steps, t.marginNs, from, to)
      base["latencyCyclesMs"] = refit.latencyNs / 1_000_000L
      if (refit.contrast >= 1.5f && abs(refit.latencyNs - t.latencyNs) > t.marginNs) reason = "timing"
      tlLog("refit", JSONObject().put("L_cycles", refit.latencyNs / 1_000_000L).put("contrast", refit.contrast.toDouble())
        .put("L_ms", t.latencyNs / 1_000_000L).put("ok", reason == null))
    }
    // review 2: the far band didn't light the scene (palm or thumb over the bottom of the screen)
    val sceneLift = base["sceneLift"] as Double
    val farLift = base["farLift"] as Double
    if (reason == null && farLift < 0.35 * sceneLift) reason = "covered"

    val doExport = t.o.export && t.exportCycles.isNotEmpty()
    val cycles = ArrayList(t.valid)
    runCatching {
      exportExecutor.execute {
        if (doExport) base["exportedTo"] = runCatching { exportTwoLight(t, base) }.onFailure { Log.e("GLINT_2L", "export failed", it) }.getOrNull()
        val out: MutableMap<String, Any?> = if (reason != null) (base + mapOf("ok" to false, "reason" to reason)).toMutableMap()
        else {
          val a = runCatching {
            // N̄ gamma-luma >= 250 counts as clipped: 244.6 lin through the 2.2 LUT, 250 with the echoed linear curve
            val p = TwoLightAnalyzer.P(clipLin = if (t.tonemap == "linear") 250.0 else 244.6)
            TwoLightAnalyzer.analyze(cycles, t.w / 2, t.h / 2, sensorOrientation, p)
          }
            .onFailure { Log.e("GLINT_2L", "analysis failed", it) }
            .getOrElse { mapOf("ok" to false, "reason" to "camera", "message" to "Analysis failed: ${it.message}") }
          (base + mapOf("ok" to true) + a).toMutableMap()
        }
        out["durationMs"] = SystemClock.elapsedRealtime() - t.startMs
        tlDone(out)
        listener.camTwoLight(t.lightGen, out)
      }
    }.onFailure { listener.camTwoLight(t.lightGen, base + mapOf("ok" to false, "reason" to "camera", "message" to "Analysis could not start")) }
  }

  /** Every field of TwoLightCompleteEvent that the capture side knows. */
  private fun tlBase(t: Tl): MutableMap<String, Any?> {
    val sceneLift = if (t.lifts.isEmpty()) 0.0 else t.lifts.map { it[0] }.average()
    val farLift = if (t.lifts.isEmpty()) 0.0 else t.lifts.map { it[1] }.average()
    val chk = t.check
    return mutableMapOf(
      "testId" to t.id, "cycles" to t.closed, "validCycles" to t.valid.size, "frames" to t.frames.size,
      "latencyMs" to t.latencyNs / 1e6, "durationMs" to SystemClock.elapsedRealtime() - t.startMs,
      "latencySource" to t.latencySource, "refreshHz" to t.refreshHz.toDouble(), "tonemap" to t.tonemap,
      "exposureMode" to t.expMode, "exposureNs" to (chk?.exposureNs ?: 0L).toDouble(), "iso" to (chk?.iso ?: 0),
      "postRawBoost" to (chk?.boost ?: 100), "sceneLift" to sceneLift, "farLift" to farLift,
      "ambientRatio" to t.ambientRatio.toDouble(), "spots" to emptyList<Any>(), "glows" to emptyList<Any>(),
      "geometry" to t.geom.toMap(),
    )
  }

  /** Failure before a run exists (no Tl yet). */
  private fun tlFail(t: Tl?, reason: String, message: String?): Map<String, Any?> {
    val base: Map<String, Any?> = t?.let { tlBase(it) } ?: mapOf(
      "testId" to "", "cycles" to 0, "validCycles" to 0, "frames" to 0, "latencyMs" to 0.0, "durationMs" to 0,
      "latencySource" to "sync", "refreshHz" to 0.0, "tonemap" to "lut22", "exposureMode" to "aeLock", "exposureNs" to 0.0,
      "iso" to 0, "postRawBoost" to 100, "sceneLift" to 0.0, "farLift" to 0.0, "ambientRatio" to 0.0,
      "spots" to emptyList<Any>(), "glows" to emptyList<Any>(),
      "geometry" to mapOf("camX" to 0.0, "camY" to 0.0, "pxPerMm" to 0.0, "fromCutout" to false,
        "nearRect" to emptyList<Double>(), "farRect" to emptyList<Double>(), "keepOutPx" to 0.0),
    )
    val out = base + mapOf("ok" to false, "reason" to reason, "message" to message)
    tlDone(out)
    return out
  }

  /** Stops a run now (cancel, early stop, teardown): light hidden, preview back, result ok:false. */
  private fun endTwoLightNow(t: Tl, reason: String, message: String?, previewAfter: Boolean = true) {
    if (tl !== t) return
    tl = null
    tlLockSeen = 0
    scanGen++
    motion.stop()
    main.post { t.light.hide(t.lightGen) }
    if (previewAfter && session != null) startPreview()
    listener.camTwoLight(t.lightGen, tlFail(t, reason, message))
  }

  private fun tlDone(out: Map<String, Any?>) {
    tlLog("done", JSONObject().put("ok", out["ok"]).put("reason", out["reason"] ?: JSONObject.NULL)
      .put("valid", out["validCycles"]).put("cycles", out["cycles"]).put("frames", out["frames"]).put("ms", out["durationMs"])
      .put("sceneLift", out["sceneLift"]).put("farLift", out["farLift"]).put("ambientRatio", out["ambientRatio"])
      .put("spots", (out["spots"] as? List<*>)?.size ?: 0).put("glows", (out["glows"] as? List<*>)?.size ?: 0)
      .put("exportedTo", out["exportedTo"] ?: JSONObject.NULL))
  }

  /** files/twolight/<id>/: every closed cycle's N, F, D1, D2 means + meta.json, in the format tools/twolight.py --folder
   *  reads (Gate A). 16-bit PGM (maxval 1020) holding the lin×4 means as they are, so no precision is lost ("scale":4).
   *  Pictures of the user's room: deleteAllData removes the folder (review 25). */
  private fun exportTwoLight(t: Tl, base: Map<String, Any?>): String {
    val dir = java.io.File(context.getExternalFilesDir(null), "twolight/${t.id}").apply { mkdirs() }
    val ww = t.w / 2; val hh = t.h / 2
    fun pgm(name: String, a: ShortArray) {
      val hdr = "P5\n$ww $hh\n1020\n".toByteArray()
      val px = ByteArray(a.size * 2)
      for (i in a.indices) { val v = a[i].toInt().coerceIn(0, 1020); px[2 * i] = (v shr 8).toByte(); px[2 * i + 1] = v.toByte() }
      java.io.File(dir, name).outputStream().use { it.write(hdr); it.write(px) }
    }
    val cyc = JSONArray()
    for ((c, log) in t.exportCycles) {
      val p = "c${c.index}"
      pgm("${p}_N.pgm", c.near); pgm("${p}_F.pgm", c.far); pgm("${p}_D1.pgm", c.dark1); pgm("${p}_D2.pgm", c.dark2)
      val clean = log.optJSONObject("clean")
      cyc.put(JSONObject(log.toString()).put("valid", log.optBoolean("valid")).put("why", log.optString("why", "").let { if (it == "null") "" else it })
        .put("nN", c.nN).put("nF", c.nF).put("nD", c.nD).put("nD1", clean?.optInt("D1") ?: 0).put("nD2", clean?.optInt("D2") ?: 0)
        .put("gyroDeg", c.gyroDeg).put("gyroShiftPx", JSONArray(c.gyroShiftPx.map { it.toDouble() })))
    }
    val meta = JSONObject()
      .put("version", 1).put("id", t.id).put("device", android.os.Build.MODEL).put("w", ww).put("h", hh).put("scale", 4)
      .put("sensorOrientation", sensorOrientation).put("focalPx", focalPx / 2).put("tonemap", t.tonemap)
      .put("exposureMode", t.expMode).put("exposureNs", t.check?.exposureNs ?: 0).put("iso", t.check?.iso ?: 0)
      .put("postRawBoost", t.check?.boost ?: -1)
      .put("L_ms", t.latencyNs / 1e6).put("M_ms", t.marginNs / 1e6).put("L_source", t.latencySource)
      .put("tail", t.tail).put("refreshHz", t.refreshHz.toDouble()).put("sync", t.syncLog ?: JSONObject.NULL)
      .put("sceneLift", base["sceneLift"]).put("farLift", base["farLift"]).put("ambientRatio", t.ambientRatio.toDouble())
      .put("geometry", JSONObject(t.geom.toMap()))
      .put("opts", JSONObject().put("targetCycles", t.o.targetCycles).put("maxCycles", t.o.maxCycles).put("litMs", t.o.litMs)
        .put("darkMs", t.o.darkMs).put("evBias", t.o.evBias).put("halfWidthMm", t.o.halfWidthMm).put("depthMm", t.o.depthMm)
        .put("keepOutMm", t.o.keepOutMm))
      .put("steps", JSONArray(t.steps.map { JSONArray(listOf(it.light.name, it.holdMs, it.cycle, it.role.toString())) }))
      .put("changes", JSONArray(t.changes.map { JSONArray(listOf(it.step, it.light.name, it.tNs / 1e6)) }))
      .put("frames", JSONArray(t.frames.map { f ->
        JSONArray(listOf(f.ts / 1e6, f.spanNs / 1e6, f.meanLin.toDouble(), f.speed, f.ax, f.ay,
          TwoLightLabel.label(f.ts, f.spanNs, t.changes, t.steps, t.latencyNs, t.marginNs), f.az))
      }))
      .put("touches", JSONArray(t.touches.map { JSONArray(listOf(it.x.toDouble(), it.y.toDouble(), it.tNs / 1e6)) }))
      .put("cycles", cyc)
    java.io.File(dir, "meta.json").writeText(meta.toString())
    return dir.absolutePath
  }

  /** Logs one GLINT_2L line; JSON over 3.5 KB is split into numbered parts (logcat truncates at ~4 KB, review 25). */
  private fun tlLog(event: String, o: JSONObject) = twoLightLog(event, o.toString())

  companion object {
    /** The view whose camera is open: small pictures of old rooms wait until there is none. */
    @Volatile var inUse: GlintCamera? = null; private set
    /**
     * The sharp picture that is being joined after a sweep: a new scan needs the phone for itself. Shared, because the new
     * scan can come from a new camera page.
     */
    @Volatile private var joining: RoomPano? = null
    /** The room picture that is being made after a sweep, sharp or not: "Skip the picture" ends it. */
    @Volatile private var making: RoomPicture? = null
    /** The finds, the distances or the picture of the last sweep are still worked out, also when its camera is closed already: nothing else that is big should begin. */
    val finishing get() = joining != null || making != null
    /** Find it: at most one visual match every 120 ms (the GLINT_LOCK log shows what each one costs, as lockMs) */
    const val LOCK_EVERY_MS = 120L
    const val AF_LOCK_TIMEOUT_MS = 1500L
    const val AE_CONVERGE_TIMEOUT_MS = 1500L
    /** keeps arming (AF + probe + AE lock) inside the JS 4 s ready timeout */
    const val PROBE_TIMEOUT_MS = 1000L
    /** two-light: per-frame gyro gate (the scan's stableRadPerSec, review 6) */
    const val TL_STEADY_RAD_S = 0.15
    const val TL_MAX_ANGLE_DEG = 0.6
    const val TL_MAX_ROLL_DEG = 0.5
    /** dark-step mean (linear) above which the room counts as lit even when the screen barely changes the picture */
    const val TL_LIT_ROOM_LIN = 4.0f
    /** two-light: later frames to wait for a frame's capture result before it counts as exposure-moved (~100 ms) */
    const val TL_RESULT_WAIT = 3

    fun twoLightLog(event: String, json: String) {
      if (json.length <= 3500) { Log.i("GLINT_2L", "$event $json"); return }
      val parts = json.chunked(3500)
      parts.forEachIndexed { i, p -> Log.i("GLINT_2L", "$event part ${i + 1}/${parts.size} $p") }
    }
  }
}
