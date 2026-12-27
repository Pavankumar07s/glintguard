package expo.modules.glint

import android.content.Context
import android.graphics.ImageFormat
import android.hardware.Sensor
import android.hardware.SensorManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraCharacteristics.*
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.os.Build

/**
 * Dumps what this phone's camera stack lets a third-party app do.
 * GlintGuard depends on: AE/AWB lock or manual sensor, a torch, YUV streaming,
 * and (nice to have) torch strength levels and a reachable telephoto lens.
 */
object CameraProbe {

  private val hwLevels = mapOf(
    CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_LEGACY to "LEGACY",
    CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED to "LIMITED",
    CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_FULL to "FULL",
    CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_3 to "LEVEL_3",
    CameraMetadata.INFO_SUPPORTED_HARDWARE_LEVEL_EXTERNAL to "EXTERNAL",
  )

  private val capNames = mapOf(
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE to "BACKWARD_COMPATIBLE",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR to "MANUAL_SENSOR",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_POST_PROCESSING to "MANUAL_POST_PROCESSING",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_RAW to "RAW",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_READ_SENSOR_SETTINGS to "READ_SENSOR_SETTINGS",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_BURST_CAPTURE to "BURST_CAPTURE",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_DEPTH_OUTPUT to "DEPTH_OUTPUT",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA to "LOGICAL_MULTI_CAMERA",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MONOCHROME to "MONOCHROME",
    CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_ULTRA_HIGH_RESOLUTION_SENSOR to "ULTRA_HIGH_RESOLUTION_SENSOR",
  )

  fun probe(context: Context): Map<String, Any?> {
    val cm = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    val sm = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager

    val cameras = cm.cameraIdList.map { id -> describe(cm, id) }

    // Physical cameras hidden behind logical ones (where the telephoto usually lives).
    val physical = cm.cameraIdList.flatMap { id ->
      val ch = cm.getCameraCharacteristics(id)
      if (Build.VERSION.SDK_INT >= 28) ch.physicalCameraIds.map { pid ->
        runCatching { describe(cm, pid) + mapOf("parentId" to id) }
          .getOrElse { mapOf("id" to pid, "parentId" to id, "error" to it.message) }
      } else emptyList()
    }

    return mapOf(
      "device" to mapOf(
        "manufacturer" to Build.MANUFACTURER,
        "model" to Build.MODEL,
        "board" to Build.BOARD,
        "soc" to if (Build.VERSION.SDK_INT >= 31) "${Build.SOC_MANUFACTURER} ${Build.SOC_MODEL}" else Build.HARDWARE,
        "sdk" to Build.VERSION.SDK_INT,
        "release" to Build.VERSION.RELEASE,
      ),
      "sensors" to mapOf(
        "gyroscope" to (sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null),
        "rotationVector" to (sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR) != null),
        "accelerometer" to (sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) != null),
      ),
      "cameras" to cameras,
      "physicalCameras" to physical,
    )
  }

  private fun describe(cm: CameraManager, id: String): Map<String, Any?> {
    val ch: CameraCharacteristics = cm.getCameraCharacteristics(id)
    val facing = when (ch.get(LENS_FACING)) {
      CameraMetadata.LENS_FACING_BACK -> "back"
      CameraMetadata.LENS_FACING_FRONT -> "front"
      else -> "external"
    }
    val caps = ch.get(REQUEST_AVAILABLE_CAPABILITIES)?.map { capNames[it] ?: "CAP_$it" } ?: emptyList()
    val map = ch.get(SCALER_STREAM_CONFIGURATION_MAP)
    val yuvSizes = map?.getOutputSizes(ImageFormat.YUV_420_888)
      ?.sortedByDescending { it.width * it.height }
      ?.take(8)
      ?.map { "${it.width}x${it.height}" }
    val iso = ch.get(SENSOR_INFO_SENSITIVITY_RANGE)
    val exp = ch.get(SENSOR_INFO_EXPOSURE_TIME_RANGE)
    val sensorSize = ch.get(SENSOR_INFO_PIXEL_ARRAY_SIZE)

    val out = mutableMapOf<String, Any?>(
      "id" to id,
      "facing" to facing,
      "hardwareLevel" to hwLevels[ch.get(INFO_SUPPORTED_HARDWARE_LEVEL)],
      "capabilities" to caps,
      "aeLockAvailable" to ch.get(CONTROL_AE_LOCK_AVAILABLE),
      "awbLockAvailable" to ch.get(CONTROL_AWB_LOCK_AVAILABLE),
      "flashAvailable" to ch.get(FLASH_INFO_AVAILABLE),
      "isoRange" to iso?.let { listOf(it.lower, it.upper) },
      "exposureNsRange" to exp?.let { listOf(it.lower, it.upper) },
      "focalLengthsMm" to ch.get(LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.toList(),
      "apertures" to ch.get(LENS_INFO_AVAILABLE_APERTURES)?.toList(),
      "pixelArray" to sensorSize?.let { "${it.width}x${it.height}" },
      "yuvSizes" to yuvSizes,
      "fpsRanges" to ch.get(CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)?.map { "${it.lower}-${it.upper}" },
      "afModes" to ch.get(CONTROL_AF_AVAILABLE_MODES)?.toList(),
      "minFocusDistance" to ch.get(LENS_INFO_MINIMUM_FOCUS_DISTANCE),
      "maxDigitalZoom" to ch.get(SCALER_AVAILABLE_MAX_DIGITAL_ZOOM),
      "syncLatency" to ch.get(SYNC_MAX_LATENCY),
      "pipelineMaxDepth" to ch.get(REQUEST_PIPELINE_MAX_DEPTH)?.toInt(),
      "nrModes" to ch.get(NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES)?.toList(),
      "edgeModes" to ch.get(EDGE_AVAILABLE_EDGE_MODES)?.toList(),
      "tonemapModes" to ch.get(TONEMAP_AVAILABLE_TONE_MAP_MODES)?.toList(),
      "stabilisationModes" to ch.get(CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES)?.toList(),
      "boostRange" to ch.get(CONTROL_POST_RAW_SENSITIVITY_BOOST_RANGE)?.let { listOf(it.lower, it.upper) },
      "physicalSizeMm" to ch.get(SENSOR_INFO_PHYSICAL_SIZE)?.let { listOf(it.width, it.height) },
      "timestampSource" to ch.get(SENSOR_INFO_TIMESTAMP_SOURCE),
      "sensorOrientation" to ch.get(SENSOR_ORIENTATION),
      "oisModes" to ch.get(LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)?.toList(),
    )
    if (Build.VERSION.SDK_INT >= 30) {
      out["zoomRatioRange"] = ch.get(CONTROL_ZOOM_RATIO_RANGE)?.let { listOf(it.lower, it.upper) }
    }
    if (Build.VERSION.SDK_INT >= 28) {
      out["physicalIds"] = ch.physicalCameraIds.toList()
    }
    if (Build.VERSION.SDK_INT >= 33) {
      out["torchStrengthMax"] = ch.get(FLASH_INFO_STRENGTH_MAXIMUM_LEVEL)
      out["torchStrengthDefault"] = ch.get(FLASH_INFO_STRENGTH_DEFAULT_LEVEL)
    }
    if (Build.VERSION.SDK_INT >= 35) {
      out["flashSingleStrengthMax"] = ch.get(FLASH_SINGLE_STRENGTH_MAX_LEVEL)
      out["flashTorchStrengthMax"] = ch.get(FLASH_TORCH_STRENGTH_MAX_LEVEL)
    }
    return out
  }
}
