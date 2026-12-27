package expo.modules.glint

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArraySet

/**
 * One shared orientation session for the whole app, so the room scan and "Find it" measure
 * directions against the SAME reference.
 *
 * Prefers the game rotation vector (gyro + accelerometer, no magnetometer): indoors, metal
 * furniture and laptops bend the magnetic field by several degrees, which made Find it point off.
 * Its heading reference is arbitrary but stays fixed while the sensor stays registered, so the hub
 * keeps it registered for [LINGER_MS] after the last user and counts registrations in [epoch]:
 * a room scan is only pointed back to while the epoch it was made in is still current.
 */
object OrientationHub : SensorEventListener {
  private const val LINGER_MS = 15 * 60 * 1000L
  private var sm: SensorManager? = null
  private var sensor: Sensor? = null
  private var users = 0
  private var registered = false
  private val main = Handler(Looper.getMainLooper())
  private val listeners = CopyOnWriteArraySet<(FloatArray) -> Unit>()

  /** Row-major 3x3, device -> world. */
  @Volatile var matrix: FloatArray? = null; private set
  /** Increments every time the sensor is (re)registered: directions from another epoch don't match. */
  @Volatile var epoch = 0; private set
  /** The epoch that directions can still be compared with. Null = the sensor was let go, so the next use starts a new one. */
  val current: Int? get() = synchronized(this) { if (registered) epoch else null }

  val available get() = sensor != null
  val absolute get() = sensor?.type == Sensor.TYPE_ROTATION_VECTOR

  private val stopLater = Runnable {
    synchronized(this) {
      if (users == 0 && registered) {
        sm?.unregisterListener(this)
        registered = false
        matrix = null
      }
    }
  }

  private fun init(context: Context) {
    if (sm != null) return
    val m = context.applicationContext.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    sm = m
    sensor = m.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR) ?: m.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
  }

  fun isAvailable(context: Context): Boolean = synchronized(this) { init(context); sensor != null }

  fun acquire(context: Context): Boolean = synchronized(this) {
    init(context)
    users++
    main.removeCallbacks(stopLater)
    if (!registered) {
      sensor?.let {
        sm?.registerListener(this, it, SensorManager.SENSOR_DELAY_GAME)
        registered = true
        epoch++
      }
    }
    sensor != null
  }

  fun release() = synchronized(this) {
    users = (users - 1).coerceAtLeast(0)
    if (users == 0) main.postDelayed(stopLater, LINGER_MS)
  }

  fun addListener(l: (FloatArray) -> Unit) { listeners.add(l) }
  fun removeListener(l: (FloatArray) -> Unit) { listeners.remove(l) }

  override fun onSensorChanged(e: SensorEvent) {
    val r = FloatArray(9)
    SensorManager.getRotationMatrixFromVector(r, e.values)
    matrix = r
    listeners.forEach { it(r) }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
}
