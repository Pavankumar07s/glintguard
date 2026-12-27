package expo.modules.glint

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.WindowManager

/** Doors to Android's own screens. Each returns false when the phone has no app for it, so JS can show the number instead. */
object Intents {
  /** Opens the dialler with the number filled in; the person presses call. Needs no permission. */
  fun dial(context: Context, activity: Activity?, number: String): Boolean {
    val clean = number.filter { it in '0'..'9' || it == '+' }
    if (clean.none { it.isDigit() }) return false
    return start(context, activity, Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", clean, null)))
  }

  /** This app's page in Android settings, where a refused permission can be turned back on. */
  fun appSettings(context: Context, activity: Activity?): Boolean = start(
    context, activity,
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
  )

  /** Hides the window from screenshots, screen recording and Recents. */
  fun secure(activity: Activity?, on: Boolean) {
    val act = activity ?: return
    act.runOnUiThread {
      if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      else act.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  fun start(context: Context, activity: Activity?, intent: Intent): Boolean = try {
    if (activity != null) activity.startActivity(intent)
    else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (e: ActivityNotFoundException) {
    false
  } catch (e: SecurityException) {
    false
  }
}
