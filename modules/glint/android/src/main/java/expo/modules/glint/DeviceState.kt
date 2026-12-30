package expo.modules.glint

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import java.util.Locale

/** What the phone can say about itself without any permission. Shape = TS DeviceStateInfo. */
object DeviceState {
  fun read(ctx: Context): Map<String, Any?> {
    val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
    val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
    val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val tm = ctx.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
    val battery = runCatching { bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) }.getOrDefault(-1)
    val inCall = runCatching { am.mode == AudioManager.MODE_IN_CALL || am.mode == AudioManager.MODE_IN_COMMUNICATION }.getOrDefault(false)
    return mapOf(
      "battery" to (if (battery in 0..100) battery else -1),
      "charging" to runCatching { bm.isCharging }.getOrDefault(false),
      "freeBytes" to runCatching { ctx.filesDir.usableSpace }.getOrDefault(0L).toDouble(),
      "torch" to ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_FLASH),
      "headphones" to headphones(am),
      "animationsOff" to runCatching {
        Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
      }.getOrDefault(false),
      "thermal" to thermal(pm),
      "powerSave" to runCatching { pm.isPowerSaveMode }.getOrDefault(false),
      "micAvailable" to (ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE) && !inCall),
      "simCountry" to country { tm?.simCountryIso },
      "networkCountry" to country { tm?.networkCountryIso },
    )
  }

  /**
   * Must the user allow ACCESS_LOCAL_NETWORK before the Wi-Fi check can reach other devices? Android 17 (API 37) asks that of
   * apps that target API 37 or later. Built for 36, the answer is no on every phone. It says nothing about whether it was given.
   */
  fun localNetworkPermissionNeeded(ctx: Context): Boolean =
    Build.VERSION.SDK_INT >= 37 && ctx.applicationInfo.targetSdkVersion >= 37

  fun thermal(pm: PowerManager): Int = runCatching { pm.currentThermalStatus }.getOrDefault(PowerManager.THERMAL_STATUS_NONE)

  /**
   * Would sound go to headphones only? A wrong yes says a find out loud in the room, so on Android 13+ this asks where
   * audio is really routed (headphones may be connected while the speaker is chosen). Older phones: is one connected.
   */
  fun headphones(am: AudioManager): Boolean = runCatching {
    val connected = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { isHeadphone(it) }
    if (!connected || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@runCatching connected
    listOf(AudioAttributes.USAGE_MEDIA, AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).all { usage ->
      val route = am.getAudioDevicesForAttributes(AudioAttributes.Builder().setUsage(usage).build())
      route.isNotEmpty() && route.all { isHeadphone(it) }
    }
  }.getOrDefault(false)

  /** Wired, USB or Bluetooth output. A Bluetooth speaker also reports A2DP and can't be told apart without a permission. */
  private fun isHeadphone(d: AudioDeviceInfo): Boolean = when (d.type) {
    AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_HEARING_AID,
    AudioDeviceInfo.TYPE_BLE_HEADSET -> true
    else -> false
  }

  /** ISO 3166 two letters in capitals, or "" when there is no SIM or network. */
  private fun country(read: () -> String?): String =
    runCatching { read() }.getOrNull()?.trim()?.takeIf { it.length == 2 }?.uppercase(Locale.ROOT) ?: ""
}

/** Tells JS when the phone gets warm or headphones come or go. Runs only while JS listens to onDeviceState. */
class DeviceWatch(context: Context, private val emit: (Map<String, Any?>) -> Unit) {
  private val app = context.applicationContext
  private val power = app.getSystemService(Context.POWER_SERVICE) as PowerManager
  private val audio = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var running = false
  private var lastThermal = 0
  private var lastHeadphones = false

  private val thermalListener = PowerManager.OnThermalStatusChangedListener { status -> onThermal(status) }
  private val audioCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = onHeadphones(DeviceState.headphones(audio))
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = onHeadphones(DeviceState.headphones(audio))
  }
  // Arrives before the device list changes, so the app can go quiet before the speaker takes over.
  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) = onHeadphones(false)
  }

  @Synchronized
  fun start() {
    if (running) return
    running = true
    lastThermal = DeviceState.thermal(power)
    lastHeadphones = DeviceState.headphones(audio)
    runCatching { power.addThermalStatusListener(ContextCompat.getMainExecutor(app), thermalListener) }
    runCatching { audio.registerAudioDeviceCallback(audioCallback, Handler(Looper.getMainLooper())) }
    runCatching {
      ContextCompat.registerReceiver(app, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
    }
  }

  @Synchronized
  fun stop() {
    if (!running) return
    running = false
    runCatching { power.removeThermalStatusListener(thermalListener) }
    runCatching { audio.unregisterAudioDeviceCallback(audioCallback) }
    runCatching { app.unregisterReceiver(noisy) }
  }

  // Both listeners also fire once with the current value when registered: only real changes are sent.
  private fun onThermal(status: Int) {
    synchronized(this) {
      if (!running || status == lastThermal) return
      lastThermal = status
    }
    send("thermal", "thermal" to status)
  }

  private fun onHeadphones(on: Boolean) {
    synchronized(this) {
      if (!running || on == lastHeadphones) return
      lastHeadphones = on
    }
    send("headphones", "headphones" to on)
  }

  private fun send(changed: String, value: Pair<String, Any?>) {
    runCatching { emit(DeviceState.read(app) + value + ("changed" to changed)) }
  }
}

/** How warm the phone is (Android's thermal status, 0 to 6), for a view that draws less when it is. Main thread. */
class HeatWatch(context: Context, private val onHeat: (Int) -> Unit) {
  private val app = context.applicationContext
  private val power = app.getSystemService(Context.POWER_SERVICE) as PowerManager
  private var running = false
  private val listener = PowerManager.OnThermalStatusChangedListener { status -> if (running) onHeat(status) }

  /** Says what it is now, then every change. */
  fun start() {
    if (running) return
    running = true
    onHeat(DeviceState.thermal(power))
    runCatching { power.addThermalStatusListener(ContextCompat.getMainExecutor(app), listener) }
  }

  fun stop() {
    if (!running) return
    running = false
    runCatching { power.removeThermalStatusListener(listener) }
  }
}
