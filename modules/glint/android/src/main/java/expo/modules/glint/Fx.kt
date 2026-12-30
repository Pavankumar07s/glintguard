package expo.modules.glint

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log

/**
 * Interface sounds and vibration (handoff docs/06-sound-and-touch.md). JS picks the event (src/r3/tokens.ts EVENTS) and
 * owns the "stay quiet" settings; this class only follows the phone: silent, vibrate and Do Not Disturb mean no sound,
 * and vibration goes out as touch feedback, so Android's own touch setting decides. Nothing here throws.
 */
class Fx(context: Context) {
  private class Beat(val primitive: Int, val scale: Float, val delayMs: Int)

  private val app = context.applicationContext
  private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val notifications = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private val touch = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
    .build()
  private val vibrator: Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (app.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      app.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

  // Guarded by this. Null after release().
  private var pool: SoundPool? = SoundPool.Builder().setMaxStreams(MAX_STREAMS).setAudioAttributes(touch).build()
  private val ids = HashMap<String, Int>()
  private val streams = ArrayDeque<Int>()

  init {
    // Decoding runs on SoundPool's own thread; a sound asked for before it is ready is skipped (a late click is worse).
    SOUNDS.forEach { (name, res) ->
      try {
        pool?.load(app, res, 1)?.let { ids[name] = it }
      } catch (e: Exception) {
        Log.w(TAG, "load $name: ${e.javaClass.simpleName}")
      }
    }
  }

  /** Plays one of [files], picked at random. True if a sound started. */
  fun play(files: List<String>, volume: Double, pan: Double): Boolean = try {
    if (files.isEmpty() || !soundAllowed()) false else synchronized(this) {
      val id = ids[files.random()]
      val v = (if (volume.isFinite()) volume else 1.0).coerceIn(0.0, 1.0).toFloat()
      val p = (if (pan.isFinite()) pan else 0.0).coerceIn(-1.0, 1.0).toFloat()
      val stream = if (id == null) 0
        else pool?.play(id, v * (1f - p.coerceAtLeast(0f)), v * (1f + p.coerceAtMost(0f)), 1, 0, 1f) ?: 0
      if (stream != 0) {
        streams.addLast(stream)
        while (streams.size > MAX_STREAMS) streams.removeFirst()
      }
      stream != 0
    }
  } catch (e: Exception) {
    Log.w(TAG, "play: ${e.javaClass.simpleName}")
    false
  }

  /** Cuts every sound now (headphones pulled out). */
  fun stop() {
    try {
      synchronized(this) {
        streams.forEach { pool?.stop(it) }
        streams.clear()
      }
    } catch (e: Exception) {
      Log.w(TAG, "stop: ${e.javaClass.simpleName}")
    }
  }

  /**
   * [waveform] is milliseconds on, off, on, ... as in the handoff table; empty = no vibration. With [composition] (the
   * event name) a phone whose motor supports it gets crisp primitives instead.
   */
  fun vibrate(waveform: List<Double>, composition: String?): Boolean {
    try {
      val v = vibrator ?: return false
      if (!v.hasVibrator()) return false
      val ms = waveform.map { (if (it.isFinite()) it else 0.0).coerceIn(0.0, 5000.0).toLong() }
      if (ms.filterIndexed { i, _ -> i % 2 == 0 }.none { it > 0 }) return false
      val effect = composed(v, composition, ms) ?: VibrationEffect.createWaveform(timings(ms), -1)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        v.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH))
      } else {
        @Suppress("DEPRECATION")
        v.vibrate(effect, touch)
      }
      return true
    } catch (e: Exception) {
      Log.w(TAG, "vibrate: ${e.javaClass.simpleName}")
      return false
    }
  }

  fun release() = synchronized(this) {
    pool?.release()
    pool = null
    ids.clear()
    streams.clear()
  }

  private fun soundAllowed(): Boolean {
    if (audio.ringerMode != AudioManager.RINGER_MODE_NORMAL) return false
    // UNKNOWN (0) = the phone doesn't say; anything above ALL is some form of Do Not Disturb.
    return notifications.currentInterruptionFilter <= NotificationManager.INTERRUPTION_FILTER_ALL
  }

  /** on, off, on ... -> Android's off, on, off, ... with empty steps merged (some drivers mishandle 0 ms steps). */
  private fun timings(ms: List<Long>): LongArray {
    val out = arrayListOf(0L) // even index = off, odd = on
    ms.forEachIndexed { i, t ->
      val on = i % 2 == 0
      if (t > 0) {
        if ((out.size % 2 == 0) == on) out[out.size - 1] += t else out.add(t)
      }
    }
    return out.toLongArray()
  }

  /** Null = not supported here, use the waveform. LOW_TICK and THUD need Android 12, so older phones always do. */
  private fun composed(v: Vibrator, name: String?, ms: List<Long>): VibrationEffect? {
    if (name == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
    val low = VibrationEffect.Composition.PRIMITIVE_LOW_TICK
    val click = VibrationEffect.Composition.PRIMITIVE_CLICK
    val thud = VibrationEffect.Composition.PRIMITIVE_THUD
    val tick = VibrationEffect.Composition.PRIMITIVE_TICK
    val rise = VibrationEffect.Composition.PRIMITIVE_QUICK_RISE
    val beats = when (name) {
      "tick", "drop", "up" -> listOf(Beat(low, 0.8f, 0))
      "turn" -> listOf(Beat(low, 0.6f, 0))
      "tap", "off" -> listOf(Beat(click, 0.6f, 0))
      "detent" -> listOf(Beat(click, 0.75f, 0))
      "on" -> listOf(Beat(click, 0.9f, 0))
      "found" -> listOf(Beat(thud, 1f, 0), Beat(click, 0.7f, 40), Beat(click, 1f, 40))
      "arrive" -> listOf(Beat(thud, 1f, 0), Beat(click, 0.7f, 40), Beat(click, 1f, 30))
      "build" -> listOf(Beat(tick, 0.4f, 0), Beat(tick, 0.5f, 90), Beat(tick, 0.65f, 80), Beat(tick, 0.8f, 70), Beat(rise, 1f, 60))
      "slow" -> listOf(Beat(click, 0.5f, 0), Beat(click, 0.5f, 60))
      "no" -> listOf(Beat(click, 0.5f, 0), Beat(click, 0.5f, 50))
      // The handoff names no primitive for the rest: keep the table's rhythm, one primitive per "on" step.
      else -> {
        val list = ArrayList<Beat>()
        var wait = 0L
        ms.forEachIndexed { i, t ->
          if (i % 2 == 1) wait += t
          else if (t > 0) {
            list.add(if (t <= 5) Beat(low, 0.8f, wait.toInt()) else Beat(click, (t / 20f).coerceIn(0.3f, 1f), wait.toInt()))
            wait = 0
          }
        }
        list
      }
    }
    if (beats.isEmpty()) return null
    if (!v.areAllPrimitivesSupported(*beats.map { it.primitive }.distinct().toIntArray())) return null
    val c = VibrationEffect.startComposition()
    beats.forEach { c.addPrimitive(it.primitive, it.scale, it.delayMs) }
    return c.compose()
  }

  companion object {
    private const val TAG = "GLINT_FX"
    private const val MAX_STREAMS = 6

    /** File names of src/r3/tokens.ts EVENTS. Direct R references, so the resource shrinker keeps them. */
    private val SOUNDS = mapOf(
      "tap" to R.raw.gg_tap,
      "up" to R.raw.gg_up,
      "tick" to R.raw.gg_tick,
      "detent" to R.raw.gg_detent,
      "on" to R.raw.gg_on,
      "off" to R.raw.gg_off,
      "shutter" to R.raw.gg_shutter,
      "open" to R.raw.gg_open,
      "close" to R.raw.gg_close,
      "start" to R.raw.gg_start,
      "drop_1" to R.raw.gg_drop_1,
      "drop_2" to R.raw.gg_drop_2,
      "drop_3" to R.raw.gg_drop_3,
      "slow" to R.raw.gg_slow,
      "found" to R.raw.gg_found,
      "near_1_far" to R.raw.gg_near_1_far,
      "near_2" to R.raw.gg_near_2,
      "near_3" to R.raw.gg_near_3,
      "near_4_close" to R.raw.gg_near_4_close,
      "arrive" to R.raw.gg_arrive,
      "build" to R.raw.gg_build,
      "listen" to R.raw.gg_listen,
      "done" to R.raw.gg_done,
      "no" to R.raw.gg_no,
      "fly" to R.raw.gg_fly,
      "turn" to R.raw.gg_turn,
    )
  }
}
