package expo.modules.glint

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.sqrt

/**
 * Where the BACK camera is pointing, in world coordinates (east, north, up), from the
 * rotation-vector sensor (gyro + accel + magnetometer fusion, so bearings are absolute and
 * survive between the room scan and the "find it" screen).
 *
 * Also turns a pixel in an upright camera frame into a world direction, so a glint found in a
 * view becomes a bearing / elevation in the room.
 */
class OrientationTracker(context: Context) : SensorEventListener {
  private val sm = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val sensor: Sensor? = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    ?: sm.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR)

  /** Row-major 3x3, device frame -> world frame (X east, Y north, Z up). */
  @Volatile var matrix: FloatArray? = null; private set
  var listener: ((bearing: Double, elevation: Double) -> Unit)? = null

  val available get() = sensor != null
  /** True when bearings are tied to north (rotation vector), so a later screen can point back to them. */
  val absolute get() = sensor?.type == Sensor.TYPE_ROTATION_VECTOR

  fun start() {
    sensor?.let { sm.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME) }
  }

  fun stop() {
    sm.unregisterListener(this)
  }

  override fun onSensorChanged(e: SensorEvent) {
    val r = FloatArray(9)
    SensorManager.getRotationMatrixFromVector(r, e.values)
    matrix = r
    listener?.let { l ->
      val (b, el) = forward(r)
      l(b, el)
    }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

  companion object {
    /** Bearing (deg, 0 = north, clockwise) and elevation (deg) of the camera axis. */
    fun forward(r: FloatArray): Pair<Double, Double> = dirToAngles(r, 0.0, 0.0, -1.0)

    /**
     * Direction of pixel (u, v) in an UPRIGHT (portrait) frame of size w x h with focal length f (px).
     * Camera frame: x right, y down, z forward. Device frame: x right, y up, z out of the screen
     * (the back camera looks along -z).
     */
    fun pixelToAngles(r: FloatArray, u: Double, v: Double, w: Int, h: Int, f: Double): Pair<Double, Double> {
      val xc = (u - w / 2.0) / f
      val yc = (v - h / 2.0) / f
      return dirToAngles(r, xc, -yc, -1.0)
    }

    private fun dirToAngles(r: FloatArray, dx: Double, dy: Double, dz: Double): Pair<Double, Double> {
      val wx = r[0] * dx + r[1] * dy + r[2] * dz
      val wy = r[3] * dx + r[4] * dy + r[5] * dz
      val wz = r[6] * dx + r[7] * dy + r[8] * dz
      val n = sqrt(wx * wx + wy * wy + wz * wz)
      var bearing = Math.toDegrees(atan2(wx, wy))
      if (bearing < 0) bearing += 360.0
      val elevation = Math.toDegrees(atan2(wz / n, hypot(wx, wy) / n))
      return bearing to elevation
    }

    /** Smallest signed difference a - b in degrees, in (-180, 180]. */
    fun angleDiff(a: Double, b: Double): Double {
      var d = (a - b) % 360.0
      if (d > 180) d -= 360.0
      if (d <= -180) d += 360.0
      return d
    }
  }
}
