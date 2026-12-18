package expo.modules.glint

import android.app.ActivityManager
import android.content.Context
import android.os.BatteryManager
import android.os.PowerManager

/** Whether the phone can afford an LLM run right now (docs/LLM_SPEC.md §3.3). Shape = TS AiBudget. */
object DeviceBudget {
  fun read(ctx: Context): Map<String, Any?> {
    val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
    val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val mi = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }

    val thermal = runCatching { pm.currentThermalStatus }.getOrDefault(PowerManager.THERMAL_STATUS_NONE)
    val powerSave = runCatching { pm.isPowerSaveMode }.getOrDefault(false)
    val battery = runCatching { bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) }.getOrDefault(-1)
    val charging = runCatching { bm.isCharging }.getOrDefault(false)

    // First match wins. MODERATE only logs: the demo must not silently lose AI on a warm phone.
    val reason = when {
      thermal >= PowerManager.THERMAL_STATUS_SEVERE -> "thermal"
      powerSave -> "power_save"
      battery in 0..14 && !charging -> "battery"
      mi.lowMemory -> "low_memory"
      else -> "ok"
    }
    if (thermal == PowerManager.THERMAL_STATUS_MODERATE) LlmEngine.log("budget.warm", "thermal" to thermal)
    return mapOf(
      "ok" to (reason == "ok"),
      "reason" to reason,
      "thermal" to thermal,
      "powerSave" to powerSave,
      "battery" to battery,
      "charging" to charging,
      "availRamBytes" to mi.availMem.toDouble(),
    )
  }
}
