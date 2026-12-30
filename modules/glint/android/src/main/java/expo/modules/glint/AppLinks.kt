package expo.modules.glint

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import org.json.JSONArray
import org.json.JSONObject

/**
 * Ways into the app from outside it: the notification, the tile and the widgets. A page is a path such as /r3/camera, which
 * becomes a link with the app's own scheme, so the test app next to the real one opens itself.
 */
object AppLinks {
  const val HOME = "/r3/home"
  const val CAMERA = "/r3/camera"
  private val PATH = Regex("/[A-Za-z0-9._~/?&=%+-]{0,400}")

  // null = not looked up yet, "" = there is none
  @Volatile private var known: String? = null

  /** [page]: a path, or a whole link with this app's scheme. Checked, because it may have been stored. */
  fun path(ctx: Context, page: String?, otherwise: String): String {
    if (page.isNullOrEmpty()) return otherwise
    val own = scheme(ctx) + "://"
    val p = if (page.startsWith(own)) "/" + page.removePrefix(own).trimStart('/') else page
    if (!PATH.matches(p)) throw CodedException("E_LINK", "Not a page of this app", null)
    return p
  }

  /** Opens our own activity by name, so no other app can take the link. */
  fun intent(ctx: Context, path: String): Intent {
    val start = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      ?: Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(ctx.packageName)
    val scheme = scheme(ctx)
    val component = start.component
    if (scheme.isEmpty() || component == null) return start.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return Intent(Intent.ACTION_VIEW, Uri.parse("$scheme://" + path.trimStart('/')))
      .setComponent(component)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }

  /** [code]: one number per button, so that they don't replace each other. */
  fun pending(ctx: Context, code: Int, path: String): PendingIntent =
    PendingIntent.getActivity(ctx, code, intent(ctx, path), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  /**
   * Android doesn't let an app read the schemes in its own manifest, but expo-constants packs the app config that the manifest
   * was made from. Without it (never seen) the buttons still open the app, on its first page.
   */
  private fun scheme(ctx: Context): String {
    known?.let { return it }
    val found = runCatching {
      val config = JSONObject(ctx.assets.open("app.config").use { it.readBytes() }.toString(Charsets.UTF_8))
      first(config.opt("scheme")) ?: first(config.optJSONObject("android")?.opt("scheme"))
    }.getOrNull()?.takeIf { Regex("[A-Za-z][A-Za-z0-9+.-]*").matches(it) } ?: ""
    known = found
    return found
  }

  private fun first(x: Any?): String? = when (x) {
    is String -> x
    is JSONArray -> x.optString(0).ifEmpty { null }
    else -> null
  }
}
