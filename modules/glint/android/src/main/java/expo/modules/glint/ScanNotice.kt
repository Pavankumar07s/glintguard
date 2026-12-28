package expo.modules.glint

import android.annotation.TargetApi
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** Shape = TS ScanPausedNotice. */
class ScanPausedRecord : Record {
  @Field val id: String = ""
  @Field val spot: Int = 1
  @Field val total: Int = 1
  @Field val nextSpot: String = ""
  @Field val part: Double = 0.0
  @Field val page: String? = null
}

/**
 * "Scan paused", also on the lock screen: which spot is next, Carry on and End. It never holds the name of a place or room.
 * Android 16 shows it as a live update with a part per spot; older phones get a normal notification with a bar.
 */
object ScanNotice {
  private const val CHANNEL = "scan-paused"
  private const val ID = 7301
  private const val ACTION_END = "expo.modules.glint.SCAN_END"
  private const val EXTRA_SCAN = "scan"
  private const val PREFS = "glint_notice"
  private const val ENDED = "ended"
  private const val CODE_OPEN = 11
  private const val CODE_END = 12
  private const val PER_SPOT = 100
  /** Notification.EXTRA_REQUEST_PROMOTED_ONGOING, which has a name only since Android 16's second release. */
  private const val EXTRA_PROMOTED = "android.requestPromotedOngoing"

  /** Told when End is pressed while the app runs; [takeEnded] has it as well. */
  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null

  private fun manager(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  /** False = notifications are off for the app or for this kind; the room still offers "Carry on". */
  fun show(ctx: Context, r: ScanPausedRecord): Boolean {
    val nm = manager(ctx)
    nm.createNotificationChannel(
      NotificationChannel(CHANNEL, ctx.getString(R.string.gg_paused_channel), NotificationManager.IMPORTANCE_DEFAULT).apply {
        setSound(null, null) // it appears without a sound: the person may be in the room with the camera
        enableVibration(false)
        setShowBadge(false)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      },
    )
    if (!nm.areNotificationsEnabled() || nm.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false

    val total = r.total.coerceIn(1, 12)
    val spot = r.spot.coerceIn(1, total)
    val part = if (r.part.isFinite()) r.part.coerceIn(0.0, 1.0) else 0.0
    val done = (spot - 1) * PER_SPOT + (part * PER_SPOT).toInt()
    val open = AppLinks.pending(ctx, CODE_OPEN, AppLinks.path(ctx, r.page, AppLinks.HOME))
    val end = PendingIntent.getBroadcast(
      ctx, CODE_END,
      Intent(ctx, ScanNoticeReceiver::class.java).setAction(ACTION_END).putExtra(EXTRA_SCAN, r.id),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val icon = Icon.createWithResource(ctx, R.drawable.gg_mark)
    val of = if (total == 1) "" else ctx.getString(R.string.gg_paused_spot, spot, total) // one place: nothing to count
    val b = Notification.Builder(ctx, CHANNEL)
      .setSmallIcon(icon)
      .setColor(ctx.getColor(R.color.gg_native_green))
      .setContentTitle(ctx.getString(R.string.gg_paused_title))
      .setContentIntent(open)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setLocalOnly(true)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setSubText(of.ifEmpty { null })
      .addAction(Notification.Action.Builder(icon, ctx.getString(R.string.gg_paused_end), end).build())
      .addAction(Notification.Action.Builder(icon, ctx.getString(R.string.gg_paused_carry_on), open).build())
    val next = r.nextSpot.trim().take(80)
    if (next.isNotEmpty()) b.setContentText(ctx.getString(R.string.gg_paused_next, next))
    if (Build.VERSION.SDK_INT >= 36) live(b, ctx, total, done, of) else b.setProgress(total * PER_SPOT, done, false)
    return try {
      nm.notify(ID, b.build())
      true
    } catch (e: SecurityException) {
      false
    }
  }

  @TargetApi(36)
  private fun live(b: Notification.Builder, ctx: Context, total: Int, done: Int, of: String) {
    val green = ctx.getColor(R.color.gg_native_green)
    b.setStyle(
      Notification.ProgressStyle()
        .setProgressSegments(List(total) { Notification.ProgressStyle.Segment(PER_SPOT).setColor(green) })
        .setStyledByProgress(true)
        .setProgress(done),
    )
    if (of.isNotEmpty()) b.setShortCriticalText(of)
    b.addExtras(Bundle().apply { putBoolean(EXTRA_PROMOTED, true) })
  }

  fun hide(ctx: Context) = manager(ctx).cancel(ID)

  /** End was pressed. Kept until JS takes it, because the app may not be running. */
  internal fun ended(ctx: Context, scan: String) {
    // commit, not apply: the process may be stopped as soon as the receiver returns
    prefs(ctx).edit().putString(ENDED, scan).commit()
    hide(ctx)
    runCatching { listener?.invoke(mapOf("action" to "end", "id" to scan)) }
  }

  /** The id of the scan whose End was pressed since the last call, or null. */
  fun takeEnded(ctx: Context): String? {
    val p = prefs(ctx)
    val scan = p.getString(ENDED, null) ?: return null
    p.edit().remove(ENDED).commit()
    return scan
  }

  /** "Delete every scan". */
  fun clear(ctx: Context) {
    runCatching { hide(ctx) }
    prefs(ctx).edit().clear().commit()
  }

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  internal fun isEnd(intent: Intent) = intent.action == ACTION_END
  internal fun scanOf(intent: Intent) = intent.getStringExtra(EXTRA_SCAN) ?: ""
}

/** The End button. Not exported: only our own notification can reach it. */
class ScanNoticeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (ScanNotice.isEnd(intent)) ScanNotice.ended(context.applicationContext, ScanNotice.scanOf(intent))
  }
}
