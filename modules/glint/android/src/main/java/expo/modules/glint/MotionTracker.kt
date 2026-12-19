package expo.modules.glint

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlin.math.hypot
import kotlin.math.sqrt

/**
 * Integrates the gyroscope so the scan knows how far the phone has turned since the
 * last captured view, and how fast it is moving right now (to reject shaky frames).
 */
class MotionTracker(context: Context) : SensorEventListener {
  private val sm = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val gyro: Sensor? = sm.getDefaultSensor(Sensor.TYPE_GYROSCOPE)

  @Volatile var angleX = 0.0; private set   // rad, pitch-ish
  @Volatile var angleY = 0.0; private set   // rad, yaw-ish in portrait
  /** rad, roll about the screen normal: the two-light test limits it per cycle (docs/TWO_LIGHT.md review 6) */
  @Volatile var angleZ = 0.0; private set
  @Volatile var speed = 0.0; private set    // rad/s, smoothed |ω| over x/y/z
  private var lastTs = 0L
  private var markX = 0.0
  private var markY = 0.0

  val available get() = gyro != null

  fun start() {
    gyro?.let { sm.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME) }
  }

  fun stop() {
    sm.unregisterListener(this)
    lastTs = 0L
  }

  fun mark() {
    markX = angleX
    markY = angleY
  }

  /** Degrees of yaw (turning left/right in portrait, rotation about the device Y axis) since mark(). */
  fun yawDegreesSinceMark(): Double = Math.toDegrees(kotlin.math.abs(angleY - markY))

  /** Degrees turned (any direction except roll) since the last mark(). */
  fun degreesSinceMark(): Double = Math.toDegrees(hypot(angleX - markX, angleY - markY))

  override fun onSensorChanged(e: SensorEvent) {
    if (lastTs != 0L) {
      val dt = (e.timestamp - lastTs) / 1e9
      angleX += e.values[0] * dt
      angleY += e.values[1] * dt
      angleZ += e.values[2] * dt
    }
    lastTs = e.timestamp
    val w = sqrt((e.values[0] * e.values[0] + e.values[1] * e.values[1] + e.values[2] * e.values[2]).toDouble())
    speed = 0.7 * speed + 0.3 * w
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
}
