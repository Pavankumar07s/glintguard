package expo.modules.glint

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.util.Log
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.exp
import kotlin.math.hypot

/**
 * Looking around in the room picture by moving the phone (docs/ROOMVIEW.md, 3.4 and 7.5). It only says how far the phone has
 * turned since it was switched on: people look at a room later, in another place, so where they face means nothing.
 *
 * Its own sensor registration on its own thread, not [OrientationHub]: that one belongs to the scan and to Find it, and a
 * new user there would keep its session alive. [start], [stop] and [touch] on the main thread; [now] from any.
 */
internal class RoomMotion(context: Context, private val changed: () -> Unit) {
  /** One moment. Degrees; [turn] and [lift] count from the start of the session and are never wrapped. */
  class Now(
    /** a new number = [turn] and [lift] start at 0 again */
    val session: Int,
    val turn: Double, val lift: Double,
    /** how far the phone is tilted sideways, clockwise as the person sees it; 0 = upright, 90 = on its right side */
    val roll: Double,
    /** where the back of the phone really points, above the horizon */
    val elevation: Double,
    /** looking too far up or down to say which way: [turn] and [roll] wait */
    val flat: Boolean,
    val moving: Boolean, val paused: Boolean,
  )

  /** Null = off, or nothing has come from the sensor yet. */
  @Volatile var now: Now? = null; private set
  /** The sensor is on, or it paused by itself. */
  @Volatile var on = false; private set

  private val app = context.applicationContext
  private val sm: SensorManager? by lazy { app.getSystemService(Context.SENSOR_SERVICE) as? SensorManager }
  private val sensor: Sensor? by lazy { sm?.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR) }

  @Volatile private var session: Session? = null
  private var thread: HandlerThread? = null
  private var count = 0

  /** False = this phone has no such sensor, or won't give it to us. */
  fun start(): Boolean {
    stop()
    val m = sm ?: return false
    val s = sensor ?: return false
    val t = HandlerThread("glint-room-motion", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
    val mine = Session(++count)
    session = mine
    val ok = try {
      m.registerListener(mine, s, PERIOD_US, Handler(t.looper))
    } catch (e: RuntimeException) { // SecurityException, or too many listeners
      Log.w(TAG, "no sensor: ${e.javaClass.simpleName}")
      false
    }
    if (!ok) {
      session = null
      t.quitSafely()
      return false
    }
    thread = t
    on = true
    return true
  }

  fun stop() {
    session?.let { sm?.unregisterListener(it) }
    synchronized(this) {
      session = null
      now = null
    }
    thread?.quitSafely()
    thread = null
    on = false
  }

  /** The person did something: goes on after a pause, and the minute of rest starts again. */
  fun touch() {
    if (!on) return
    if (now?.paused == true) start() else session?.touched = true
  }

  private inner class Session(private val id: Int) : SensorEventListener {
    @Volatile var touched = false
    private val r = FloatArray(9)
    private var lastNs = 0L
    // as the sensor says it
    private var bearing = 0.0
    private var elevation = 0.0
    private var roll = 0.0
    private var turn = 0.0
    private var lift = 0.0
    private var flat = false
    // after the filter
    private var turnOut = 0.0
    private var liftOut = 0.0
    private var rollOut = 0.0
    private var turnSpeed = 0.0
    private var liftSpeed = 0.0
    private var rollSpeed = 0.0
    // for the rest
    private var restNs = 0L
    private var restTurn = 0.0
    private var restLift = 0.0
    private var restRoll = 0.0

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onSensorChanged(e: SensorEvent) {
      if (session !== this) return // came after the end
      SensorManager.getRotationMatrixFromVector(r, e.values)
      val (b, el) = OrientationTracker.forward(r)
      if (!b.isFinite() || !el.isFinite()) return
      // where "up" is on the screen
      val tilt = Math.toDegrees(atan2(-r[6].toDouble(), r[7].toDouble()))
      val first = lastNs == 0L
      val dt = ((e.timestamp - lastNs) / 1e9).coerceIn(0.0, 0.1)
      lastNs = e.timestamp
      if (first) {
        flat = abs(el) > FLAT
        bearing = b; elevation = el; roll = if (flat) 0.0 else tilt
        rollOut = roll
        restNs = System.nanoTime(); restRoll = roll
        publish(false)
        return
      }
      val wasFlat = flat
      flat = abs(el) > if (flat) FLAT_END else FLAT
      val dTurn = if (flat || wasFlat) 0.0 else OrientationTracker.angleDiff(b, bearing)
      val dLift = el - elevation
      bearing = b
      elevation = el
      turn += dTurn
      lift += dLift
      var dRoll = 0.0
      if (!flat) {
        dRoll = OrientationTracker.angleDiff(tilt, roll)
        roll = tilt
        if (wasFlat) { rollOut = tilt; dRoll = 0.0 } // the picture turns back softly by itself: GlintRoomView
      }
      if (dt <= 0.0) return

      // Speeds with their sign, so that a trembling hand cancels itself out
      val s = 1 - exp(-dt / SPEED_S)
      turnSpeed += (dTurn / dt - turnSpeed) * s
      liftSpeed += (dLift / dt - liftSpeed) * s
      rollSpeed += (dRoll / dt - rollSpeed) * s
      val speed = hypot(hypot(turnSpeed, liftSpeed), rollSpeed)
      // Tremor: slow movements pass a 40 ms filter, quick ones none, so nothing lags behind the hand
      val tau = SMOOTH_S * (1 - ((speed - SLOW) / (QUICK - SLOW)).coerceIn(0.0, 1.0))
      val a = if (tau < 1e-4) 1.0 else 1 - exp(-dt / tau)
      turnOut += (turn - turnOut) * a
      liftOut += (lift - liftOut) * a
      rollOut += OrientationTracker.angleDiff(roll, rollOut) * a

      val t = System.nanoTime()
      if (touched || abs(turn - restTurn) > REST || abs(lift - restLift) > REST || abs(OrientationTracker.angleDiff(roll, restRoll)) > REST) {
        touched = false
        restNs = t
        restTurn = turn; restLift = lift; restRoll = roll
      }
      if (t - restNs > PAUSE_NS) {
        sm?.unregisterListener(this)
        publish(false, paused = true)
        return
      }
      publish(speed > SLOW)
    }

    private fun publish(moving: Boolean, paused: Boolean = false) {
      val was = now?.takeIf { it.session == id }
      // Lying still: nothing to draw, and nothing to wake the graphics chip for
      if (was != null && was.moving == moving && was.flat == flat && was.paused == paused && abs(was.turn - turnOut) < STEP &&
        abs(was.lift - liftOut) < STEP && abs(was.roll - rollOut) < STEP) return
      val next = Now(id, turnOut, liftOut, OrientationTracker.angleDiff(rollOut, 0.0), elevation, flat, moving, paused)
      synchronized(this@RoomMotion) {
        if (session !== this) return // stopped or started again just now
        now = next
      }
      changed()
    }
  }

  companion object {
    private const val TAG = "GLINT_ROOM_MOTION"
    /** 200 a second: the most Android gives without a permission. */
    private const val PERIOD_US = 5_000
    /** Degrees up or down from where the bearing can't be told any more, and where it can again. */
    private const val FLAT = 65.0
    private const val FLAT_END = 61.0
    private const val SMOOTH_S = 0.040
    /** Time over which the speed is measured. */
    private const val SPEED_S = 0.050
    /** Degrees a second: fully filtered below the first, not at all above the second. */
    private const val SLOW = 1.0
    private const val QUICK = 10.0
    /** Less than this in a minute is a phone that lies somewhere, degrees. */
    private const val REST = 2.0
    private const val PAUSE_NS = 60_000_000_000L
    /** The smallest change worth drawing, degrees: a third of a pixel. */
    private const val STEP = 0.008
  }
}
