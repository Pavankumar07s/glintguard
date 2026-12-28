package expo.modules.glint

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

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
  /** [matrixAt] looks back this far, and not over a hole in the samples. */
  private const val HISTORY_NS = 4_000_000_000L
  private const val HOLE_NS = 200_000_000L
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

  // The last samples, a ring: 4 s also when another app makes the sensor run at 200 Hz. Guarded by [times].
  private val times = LongArray(1024)
  private val past = arrayOfNulls<FloatArray>(times.size)
  private var next = 0
  private var kept = 0

  private fun forget() = synchronized(times) {
    past.fill(null)
    next = 0
    kept = 0
  }

  /**
   * The matrix at [tNs] (elapsedRealtimeNanos, as sensor events and REALTIME cameras count), turned evenly between the two
   * samples around it. Null = before or after what is kept (4 s), or in a hole. From any thread.
   */
  fun matrixAt(tNs: Long): FloatArray? {
    val a: FloatArray
    val b: FloatArray
    val part: Double
    synchronized(times) {
      if (kept < 2) return null
      val size = times.size
      var late = (next - 1 + size) % size // the newest
      if (tNs > times[late] || tNs < times[late] - HISTORY_NS) return null
      var left = kept - 1
      var early = (late - 1 + size) % size
      while (times[early] > tNs) {
        if (--left == 0) return null
        late = early
        early = (early - 1 + size) % size
      }
      val gap = times[late] - times[early]
      if (gap > HOLE_NS) return null
      a = past[early] ?: return null
      b = past[late] ?: return null
      part = if (gap <= 0) 1.0 else (tNs - times[early]).toDouble() / gap
    }
    return between(a, b, part)
  }

  /** [a] turned by [part] of the rotation from [a] to [b] (row-major 3x3). */
  internal fun between(a: FloatArray, b: FloatArray, part: Double): FloatArray {
    // d = a^T b, the turn from a to b as the phone sees it
    fun d(r: Int, c: Int) = a[r].toDouble() * b[c] + a[3 + r].toDouble() * b[3 + c] + a[6 + r].toDouble() * b[6 + c]
    var x = (d(2, 1) - d(1, 2)) / 2
    var y = (d(0, 2) - d(2, 0)) / 2
    var z = (d(1, 0) - d(0, 1)) / 2
    val s = sqrt(x * x + y * y + z * z)
    if (s < 1e-9) return (if (part < 0.5) a else b).copyOf()
    val angle = atan2(s, (d(0, 0) + d(1, 1) + d(2, 2) - 1) / 2) * part
    x /= s; y /= s; z /= s
    val co = cos(angle)
    val si = sin(angle)
    val k = 1 - co
    val t = doubleArrayOf(
      co + x * x * k, x * y * k - z * si, x * z * k + y * si,
      y * x * k + z * si, co + y * y * k, y * z * k - x * si,
      z * x * k - y * si, z * y * k + x * si, co + z * z * k,
    )
    return FloatArray(9) { i ->
      val r = i / 3 * 3
      val c = i % 3
      (a[r] * t[c] + a[r + 1] * t[3 + c] + a[r + 2] * t[6 + c]).toFloat()
    }
  }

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
        forget() // directions from before don't match the new ones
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
    synchronized(times) {
      times[next] = e.timestamp
      past[next] = r
      next = (next + 1) % times.size
      if (kept < times.size) kept++
    }
    listeners.forEach { it(r) }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
}
