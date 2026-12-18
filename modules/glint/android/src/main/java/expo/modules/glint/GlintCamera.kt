package expo.modules.glint

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.hardware.camera2.*
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.util.Range
import android.util.Size
import android.view.Surface
import org.json.JSONObject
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
  }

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
  private val exportExecutor = Executors.newSingleThreadExecutor()
  private val motion = MotionTracker(context)
  private val orientation = OrientationTracker(context)
  private var room: RoomProcessor? = null
  private var roomViews = 0
  /** Orientation when the chosen torch-on frame of this cycle arrived (glint pixels live in that frame). */
  private var bestLitMatrix: FloatArray? = null
  /** Camera bearing of the last room view: steps are measured as the real turn, not gyro yaw. */
  private var lastViewBearing: Double? = null
  /** Focal length in px for the 1280-wide sensor stream (same for the upright frame). */
  @Volatile private var focalPx = 1000.0

  private var chars: CameraCharacteristics? = null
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

  @Volatile private var lastResult: TotalCaptureResult? = null
  private var lastLockedResult: TotalCaptureResult? = null

  // ---- scan state
  private var mode = "idle"
  private var opts = ScanOptions()
  private var scan: Scan? = null
  private var scanStartNs = 0L
  private var frameIdx = 0
  private var lag = -1
  private var lastPh = -1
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
  /** Find it: the saved crop of a room spot, matched against the preview. */
  @Volatile private var lock: TargetLock? = null
  private var lastLockMs = 0L
  /** Zoom ratio for the preview (scans take theirs from ScanOptions). */
  @Volatile private var previewZoom = 1f
  @Volatile var hasFlash = false; private set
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
      if (device != null || pendingOpen) return@post
      val myGen = ++gen
      try {
        val id = pickCamera() ?: run { listener.camError("No back camera with a torch"); return@post }
        val ch = cm.getCameraCharacteristics(id)
        chars = ch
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
          override fun onOpened(d: CameraDevice) {
            pendingOpen = false
            if (myGen != gen || released || reader == null || previewSurface == null) {
              d.close(); if (released) quitSoon(); return
            }
            device = d
            createSession(myGen)
          }
          override fun onDisconnected(d: CameraDevice) {
            pendingOpen = false
            d.close()
            if (device === d) teardown("Camera disconnected (another app may be using it)")
            if (released) quitSoon()
          }
          override fun onError(d: CameraDevice, error: Int) {
            pendingOpen = false
            d.close()
            if (device === d || myGen == gen) teardown("Camera error $error")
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
    orientation.stop()
    room?.cancel()
    room = null
    gen++
    scanGen++ // stale metering/timeout timers become no-ops (don't clear the queue: a pending open() may be in it)
    motion.stop()
    runCatching { session?.close() }
    session = null
    runCatching { device?.close() }
    device = null
    val busy = mode == "metering" || mode == "scanning"
    mode = "idle"
    scan = null
    if (reason != null) listener.camError(reason)
    else if (busy) listener.camState("cancelled", "Scan stopped")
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
      lock?.release()
      lock = dataUri?.let { TargetLock(it, gx, gy) }?.takeIf { it.valid }
      if (mode == "preview") startPreview()
    }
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
      val b = baseRequest(withReader = irDetect || lock != null) ?: return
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
    val v = o.validated()
    handler.post {
      if (session == null || device == null) { listener.camError("Camera not ready"); return@post }
      if (mode == "metering" || mode == "scanning") return@post
      opts = v
      scanGen++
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
      }
    }
  }

  fun cancelScan() {
    handler.post {
      if (mode == "metering" || mode == "scanning") {
        scanGen++
        motion.stop()
        orientation.stop()
        room?.cancel()
        room = null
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
      sc.info.put("exposureNs", lockedExposureNs)
      sc.info.put("iso", lockedIso)
      sc.info.put("evBias", opts.evBias)
      sc.info.put("focusDiopters", lockedFocus.toDouble())
      sc.info.put("runLength", R)
      sc.info.put("dropFirst", opts.dropFirst)
      sc.info.put("zoomRatio", opts.zoomRatio.toDouble())
      sc.info.put("sensorOrientation", sensorOrientation)
    }
    frameIdx = 0; lag = -1; lastPh = -1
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
      RoomProcessor(focalPx * opts.zoomRatio, params.copy(persistenceInFrame = true)) { look ->
        listener.camProgress(mapOf("roomLook" to look))
      }
    } else null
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
      if (opts.diagnostic) {
        val ts = result.get(CaptureResult.SENSOR_TIMESTAMP) ?: return
        flashStates[ts] = result.get(CaptureResult.FLASH_STATE) ?: -1
        if (flashStates.size > 256) flashStates.clear()
      }
    }
  }

  private fun onImage(r: ImageReader) {
    val img = r.acquireLatestImage() ?: return
    try {
      if (mode == "preview" && lock != null) { onLockFrame(img); return }
      if (mode == "preview" && irDetect) { onIrFrame(img); return }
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

  /** Find it: ~5 matches a second; reports where the saved spot is in the preview, or a low score. */
  private fun onLockFrame(img: Image) {
    val now = android.os.SystemClock.elapsedRealtime()
    if (now - lastLockMs < 180) return
    lastLockMs = now
    val l = lock ?: return
    val w = img.width; val h = img.height
    YuvUtil.copyY(img, scratch)
    val hit = runCatching { l.process(scratch, w, h, sensorOrientation) }.getOrNull()
    listener.camProgress(mapOf(
      "lock" to hit?.let { mapOf("x" to it.x, "y" to it.y, "score" to it.score, "margin" to it.margin, "scale" to it.scale) },
      "lockMs" to (android.os.SystemClock.elapsedRealtime() - now),
      "frameW" to (if (sensorOrientation % 180 != 0) h else w),
      "frameH" to (if (sensorOrientation % 180 != 0) w else h),
    ))
  }

  /** ~10 analyses a second are plenty for a person panning; the rest of the frames are skipped. */
  private fun onIrFrame(img: Image) {
    val now = android.os.SystemClock.elapsedRealtime()
    if (now - lastIrMs < 90) return
    lastIrMs = now
    val w = img.width; val h = img.height
    YuvUtil.copyY(img, scratch)
    val marks = ir.process(scratch, w, h, img, sensorOrientation, mirror = facing == "front")
    listener.camProgress(mapOf(
      "ir" to marks.map { mapOf("id" to it.id, "n" to it.n, "x" to it.x, "y" to it.y, "r" to it.r,
        "strength" to it.strength, "tint" to it.tint, "cluster" to it.cluster, "misses" to it.misses) },
      "irMean" to ir.sceneMean,
      "frameW" to (if (sensorOrientation % 180 != 0) h else w),
      "frameH" to (if (sensorOrientation % 180 != 0) w else h),
    ))
  }

  /** Keep frames clear of both torch switches (start: mid-switch; end: next state's light at the bottom rows). */
  private fun keep(inRun: Int): Boolean =
    inRun >= opts.dropFirst && (opts.runLength - inRun > 1 || opts.runLength <= opts.dropFirst + 1)

  private fun handleFrame(img: Image, phase: Int, flashState: Int, luma: Float, ts: Long, w: Int, h: Int) {
    frameIdx++
    val R = opts.runLength
    val period = 2 * R

    // 1) torch lag: 0 on per-frame-control devices, otherwise estimated over the first 3 cycles
    if (lag < 0) {
      calib.add(phase to luma)
      if (opts.diagnostic) diag.add(mapOf("i" to frameIdx, "phase" to phase, "flash" to flashState, "luma" to luma, "lit" to null))
      if (calib.size < 3 * period) return
      var bestLag = 0; var bestContrast = -1e9f
      for (L in (if (perFrameControl) 0..0 else 0 until period)) {
        var on = 0f; var nOn = 0; var off = 0f; var nOff = 0
        for ((p, l) in calib) {
          val ph = ((p - L) % period + period) % period
          if (!keep(ph % R)) continue
          if (ph < R) { on += l; nOn++ } else { off += l; nOff++ }
        }
        val c = if (nOn > 0 && nOff > 0) on / nOn - off / nOff else -1e9f
        if (c > bestContrast) { bestContrast = c; bestLag = L }
      }
      lag = bestLag
      scan?.info?.put("torchLagFrames", lag)
      scan?.info?.put("torchContrast", bestContrast.toDouble())
      Log.i(tag, "torch lag=$lag contrast=$bestContrast perFrame=$perFrameControl")
      if (bestContrast < 1.0f) {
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
        motion.mark()
        val bearing = m?.let { OrientationTracker.forward(it).first }
        lastViewBearing = bearing ?: lastViewBearing
        val rel = if (bearing != null && rp.startBearing != null) OrientationTracker.angleDiff(bearing, rp.startBearing!!) else 0.0
        listener.camView(mapOf("index" to roomViews - 1, "count" to roomViews, "target" to 0,
          "coveredDeg" to rp.coveredBins() * 10, "relBearing" to rel, "bin" to bin))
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

  private fun finishScan(reason: String) {
    if (mode != "scanning") return
    scanGen++ // cancels the timeout
    motion.stop()
    startPreview()
    val s = scan ?: return
    scan = null
    val rp = room
    room = null
    if (rp != null) {
      orientation.stop()
      val base = mapOf<String, Any?>("scanId" to s.id, "views" to roomViews, "reason" to reason, "room" to true, "frames" to frameIdx)
      listener.camState("analysing", "Finishing the room map…")
      // windows still queued are analysed off the camera thread
      runCatching {
        exportExecutor.execute {
          val result = runCatching { rp.finish() }.getOrElse {
            mapOf("spots" to emptyList<Any>(), "flaggedCount" to 0, "uncertainCount" to 0, "views" to 0, "windows" to 0,
              "coveredDeg" to 0, "coverage" to List(36) { false }, "startBearing" to 0.0, "error" to (it.message ?: "failed"))
          }
          listener.camComplete(base + ("roomResult" to (result + mapOf(
            "absoluteBearing" to orientation.absolute,
            // what Find it needs to project a spot onto the live preview
            "epoch" to orientation.epoch,
            "focalPx" to focalPx, // at 1x, as the Find it preview runs
            "frameW" to frameSize.height, "frameH" to frameSize.width,
          ))))
        }
      }.onFailure { listener.camComplete(base) }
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
}
