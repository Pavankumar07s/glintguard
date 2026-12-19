package expo.modules.glint

import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.params.TonemapCurve
import android.util.Range
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * One exposure strategy for the front camera, shared by the two-light test (docs/TWO_LIGHT.md §4 "Exposure") and
 * the Lights-off test (docs/DARK_TRIGGER.md §4.6, review 8), so the two can't drift apart:
 *  - MANUAL_SENSOR advertised: AE off with chosen exposure / ISO ("manual").
 *  - Lights-off only: AE OFF and the manual keys listed but not advertised -> an image probe decides whether the
 *    HAL really honours them (result metadata alone can echo values a LIMITED HAL ignores).
 *  - Otherwise meter, then CONTROL_AE_LOCK ("aeLock" / "ae-lock").
 * Every frame is then checked against the locked exposure, ISO and post-RAW boost (2%).
 */
class CamCaps(ch: CameraCharacteristics) {
  private val reqKeys = ch.availableCaptureRequestKeys.toSet()
  private val resKeys = ch.availableCaptureResultKeys.toSet()
  val manualSensor = ch.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES)
    ?.contains(CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR) == true
  val aeOff = ch.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_MODES)?.contains(CameraMetadata.CONTROL_AE_MODE_OFF) == true
  val manualKeys = CaptureRequest.SENSOR_EXPOSURE_TIME in reqKeys && CaptureRequest.SENSOR_SENSITIVITY in reqKeys
  val aeLock = ch.get(CameraCharacteristics.CONTROL_AE_LOCK_AVAILABLE) == true
  val awbLock = ch.get(CameraCharacteristics.CONTROL_AWB_LOCK_AVAILABLE) == true
  val compRange: Range<Int>? = ch.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE)
  val compStep: Double = ch.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP)?.toDouble() ?: 0.0
  /** review 8: up to 32x digital gain on the A52s front that exposure / ISO alone don't show */
  val boostRange: Range<Int>? = ch.get(CameraCharacteristics.CONTROL_POST_RAW_SENSITIVITY_BOOST_RANGE)
  val boostReq = CaptureRequest.CONTROL_POST_RAW_SENSITIVITY_BOOST in reqKeys
  val boostRes = CaptureResult.CONTROL_POST_RAW_SENSITIVITY_BOOST in resKeys
  val tonemapModes = ch.get(CameraCharacteristics.TONEMAP_AVAILABLE_TONE_MAP_MODES)?.toList() ?: emptyList()
  val maxCurvePoints = ch.get(CameraCharacteristics.TONEMAP_MAX_CURVE_POINTS) ?: 0
  val nrModes = ch.get(CameraCharacteristics.NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES)?.toList() ?: emptyList()
  val edgeModes = ch.get(CameraCharacteristics.EDGE_AVAILABLE_EDGE_MODES)?.toList() ?: emptyList()
  val vstabModes = ch.get(CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES)?.toList() ?: emptyList()
  val afModes = ch.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES)?.toList() ?: emptyList()
  val afOffOnly = afModes.isEmpty() || afModes == listOf(CameraMetadata.CONTROL_AF_MODE_OFF)
  val isoRange: Range<Int> = ch.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE) ?: Range(100, 3200)
  val expRange: Range<Long> = ch.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE) ?: Range(100_000L, 100_000_000L)
  val tsRealtime = ch.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE) == CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME
  val perFrame = ch.get(CameraCharacteristics.SYNC_MAX_LATENCY) == CameraMetadata.SYNC_MAX_LATENCY_PER_FRAME_CONTROL
  val skewInResults = CaptureResult.SENSOR_ROLLING_SHUTTER_SKEW in resKeys

  /** AE compensation steps for [ev], clamped to the range (0 when unsupported). */
  fun compFor(ev: Double): Int {
    val r = compRange ?: return 0
    if (compStep <= 0) return 0
    return (ev / compStep).roundToInt().coerceIn(r.lower, r.upper)
  }

  fun compMax(): Int = compRange?.upper ?: 0

  /** Two-light: which locked-exposure path this camera gets ("manual", "aeLock", or null = fail with `exposure`).
   *  The unadvertised AE-OFF fallback is cut to Later (review 12). */
  fun twoLightMode(): String? = when {
    manualSensor -> "manual"
    aeLock -> "aeLock"
    else -> null
  }

  /** Lights-off: "manual" with no probe, "probe" (then manual or ae-lock), or "ae-lock". */
  fun darkMode(): String = when {
    manualSensor -> "manual"
    aeOff && manualKeys -> "probe"
    else -> "ae-lock"
  }

  /** Two-light request settings (review 9, 14): no sharpening halos, no spatial / temporal NR carrying one light's
   *  residue into the next step, no stabilisation crop, and a linear tone curve when the camera offers one. */
  fun applyTwoLightProcessing(b: CaptureRequest.Builder) {
    if (CameraMetadata.EDGE_MODE_OFF in edgeModes) b.set(CaptureRequest.EDGE_MODE, CameraMetadata.EDGE_MODE_OFF)
    if (CameraMetadata.NOISE_REDUCTION_MODE_OFF in nrModes) b.set(CaptureRequest.NOISE_REDUCTION_MODE, CameraMetadata.NOISE_REDUCTION_MODE_OFF)
    if (CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF in vstabModes)
      b.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF)
    if (CameraMetadata.TONEMAP_MODE_CONTRAST_CURVE in tonemapModes && maxCurvePoints >= 2) {
      val lin = floatArrayOf(0f, 0f, 1f, 1f)
      b.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_CONTRAST_CURVE)
      b.set(CaptureRequest.TONEMAP_CURVE, TonemapCurve(lin, lin, lin))
    }
  }
}

/** The locked values; [moved] flags a frame whose exposure, ISO or post-RAW boost drifted more than 2%. */
class ExposureCheck(val exposureNs: Long, val iso: Int, val boost: Int?) {
  fun moved(exp: Long?, sens: Int?, bst: Int?): Boolean {
    if (exp != null && exposureNs > 0 && abs(exp - exposureNs) > 0.02 * exposureNs) return true
    if (sens != null && iso > 0 && abs(sens - iso) > 0.02 * iso) return true
    if (bst != null && boost != null && boost > 0 && abs(bst - boost) > 0.02 * boost) return true
    return false
  }

  fun moved(r: CaptureResult) = moved(r.get(CaptureResult.SENSOR_EXPOSURE_TIME), r.get(CaptureResult.SENSOR_SENSITIVITY),
    r.get(CaptureResult.CONTROL_POST_RAW_SENSITIVITY_BOOST))

  companion object {
    fun from(r: CaptureResult?, fallbackExp: Long, fallbackIso: Int) = ExposureCheck(
      r?.get(CaptureResult.SENSOR_EXPOSURE_TIME) ?: fallbackExp,
      r?.get(CaptureResult.SENSOR_SENSITIVITY) ?: fallbackIso,
      r?.get(CaptureResult.CONTROL_POST_RAW_SENSITIVITY_BOOST),
    )
  }
}

/**
 * Lights-off image probe (docs/DARK_TRIGGER.md §4.2, review 8): frames at 20 ms / ISO 800 alternate with
 * 2.5 ms / ISO 100 (about 6 EV less). Manual exposure is trusted only if the results echo the request (±25%) AND
 * the pictures really differ: median bright >= 3 × median dim, or bright >= 200 while dim <= 120.
 */
class ExposureProbe {
  val brightExp = 20_000_000L; val brightIso = 800
  val dimExp = 2_500_000L; val dimIso = 100
  private val bright = ArrayList<Float>(); private val dim = ArrayList<Float>()
  private var echoOk = true
  private var skipped = 0

  /** [mean] = central luma of a probe frame; [exp]/[iso] = what its result reported (null when not seen). */
  fun add(isBright: Boolean, mean: Float, exp: Long?, iso: Int?) {
    if (skipped < 2) { skipped++; return } // the first frames can still carry the previous request's sensor state
    val wantE = if (isBright) brightExp else dimExp
    val wantI = if (isBright) brightIso else dimIso
    if (exp == null || iso == null || abs(exp - wantE) > 0.25 * wantE || abs(iso - wantI) > 0.25 * wantI) echoOk = false
    (if (isBright) bright else dim).add(mean)
  }

  val done get() = bright.size >= 4 && dim.size >= 4

  private fun median(a: List<Float>) = if (a.isEmpty()) 0f else a.sorted()[a.size / 2]

  /** true = manual exposure is honoured. */
  fun manualOk(): Boolean {
    if (!done || !echoOk) return false
    val b = median(bright); val d = median(dim)
    return b >= 3f * d || (b >= 200f && d <= 120f)
  }

  fun toMap() = mapOf("bright" to median(bright).toDouble(), "dim" to median(dim).toDouble(), "echo" to echoOk,
    "n" to (bright.size + dim.size))
}
