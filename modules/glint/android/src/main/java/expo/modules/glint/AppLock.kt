package expo.modules.glint

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal

/**
 * App lock with Android's own page: fingerprint or face, or the phone's PIN, pattern or password. Needs USE_BIOMETRIC.
 * This only answers whether the person could unlock the phone; the vault's key doesn't depend on it.
 */
object AppLock {
  // Only touched on the main thread.
  private var running: CancellationSignal? = null
  private var owner: Activity? = null
  private val waiting = ArrayList<(String) -> Unit>()

  /** The phone has a screen lock. Without one there is nothing to unlock with, with or without a fingerprint reader. */
  fun available(ctx: Context): Boolean =
    runCatching { (ctx.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isDeviceSecure }.getOrDefault(false)

  /** Main thread. [done] gets 'ok', 'cancelled', 'failed' or 'unavailable', once. A second call while the page is open waits for it. */
  fun unlock(activity: Activity?, title: String, done: (String) -> Unit) {
    if (activity == null || activity.isFinishing || activity.isDestroyed || !available(activity)) return done("unavailable")
    if (waiting.isNotEmpty()) {
      if (owner === activity) {
        waiting.add(done)
        return
      }
      cancel()
    }
    val signal = CancellationSignal()
    running = signal
    owner = activity
    waiting.add(done)
    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) = finish(signal, "ok")
      // onAuthenticationFailed = one wrong finger: Android's page stays open and says so itself.
      override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) = finish(signal, answer(errorCode))
    }
    try {
      val b = BiometricPrompt.Builder(activity).setTitle(title.ifBlank { "GlintGuard" })
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        b.setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
      } else {
        @Suppress("DEPRECATION")
        b.setDeviceCredentialAllowed(true)
      }
      b.build().authenticate(signal, activity.mainExecutor, callback)
    } catch (e: RuntimeException) { // IllegalArgumentException, IllegalStateException, SecurityException
      finish(signal, "unavailable")
    }
  }

  /** The activity goes away: whoever waits gets 'cancelled'. */
  fun cancel() {
    val signal = running ?: return
    finish(signal, "cancelled")
    runCatching { signal.cancel() }
  }

  private fun finish(signal: CancellationSignal, result: String) {
    if (running !== signal) return
    running = null
    owner = null
    val all = waiting.toList()
    waiting.clear()
    all.forEach { it(result) }
  }

  private fun answer(error: Int): String = when (error) {
    BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> "cancelled"
    BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT, BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE,
    BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS, BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL -> "unavailable"
    else -> "failed"
  }
}
