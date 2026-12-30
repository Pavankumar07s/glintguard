package expo.modules.glint

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Shape = TS WidgetContent. */
class WidgetRecord : Record {
  @Field val title: String = ""
  @Field val line: String = ""
  @Field val hidden: Boolean = false
  @Field val page: String? = null
  @Field val scanPage: String? = null
}

/**
 * The two home screen widgets: the current place, and "Scan this room". What the first one says comes from JS and is kept in the
 * vault (it can be the name of a place), as an entry that belongs to this phone only. Never a picture. Deleting everything
 * empties it. `hidden` (app lock is on) stores and shows no words at all.
 */
object Widgets {
  private const val TAG = "GLINT_WIDGET"
  private const val ENTRY = Vault.LOCAL_ONLY + "widget"

  private class Content(val title: String, val line: String, val page: String, val scanPage: String)

  private val EMPTY = Content("", "", AppLinks.HOME, AppLinks.CAMERA)

  /** Vault thread. Null = no place. */
  fun set(ctx: Context, r: WidgetRecord?) {
    if (r == null || r.hidden || r.title.isBlank()) {
      try {
        Vault.delete(ctx, ENTRY)
      } finally {
        show(ctx, EMPTY) // whatever happens, the old name goes from the home screen
      }
      return
    }
    val c = Content(r.title.trim().take(100), r.line.trim().take(100), AppLinks.path(ctx, r.page, AppLinks.HOME), AppLinks.path(ctx, r.scanPage, AppLinks.CAMERA))
    Vault.write(ctx, ENTRY, JSONObject().put("title", c.title).put("line", c.line).put("page", c.page).put("scanPage", c.scanPage).toString())
    show(ctx, c)
  }

  /** Vault thread. After the vault was emptied, a restart, or a new widget. */
  fun refresh(ctx: Context) = show(ctx, read(ctx))

  private fun read(ctx: Context): Content = try {
    val text = Vault.read(ctx, ENTRY)
    if (text == null) EMPTY else JSONObject(text).let {
      Content(it.getString("title"), it.getString("line"), AppLinks.path(ctx, it.getString("page"), AppLinks.HOME), AppLinks.path(ctx, it.getString("scanPage"), AppLinks.CAMERA))
    }
  } catch (e: Exception) { // it can't be opened: show the widget without a place
    Log.w(TAG, "read: ${e.javaClass.simpleName}")
    EMPTY
  }

  private fun show(ctx: Context, c: Content) {
    val m = AppWidgetManager.getInstance(ctx) ?: return // a phone without widgets
    try {
      update(ctx, m, PlaceWidget::class.java) { place(ctx, c) }
      update(ctx, m, ScanWidget::class.java) { scan(ctx) }
    } catch (e: RuntimeException) {
      Log.w(TAG, "show: ${e.javaClass.simpleName}")
    }
  }

  private fun update(ctx: Context, m: AppWidgetManager, of: Class<out AppWidgetProvider>, views: () -> RemoteViews) {
    val ids = m.getAppWidgetIds(ComponentName(ctx, of))
    if (ids != null && ids.isNotEmpty()) m.updateAppWidget(ids, views())
  }

  private fun place(ctx: Context, c: Content) = RemoteViews(ctx.packageName, R.layout.gg_widget_place).apply {
    setTextViewText(R.id.gg_widget_title, c.title.ifEmpty { ctx.getString(R.string.gg_app) })
    setTextViewText(R.id.gg_widget_line, c.line)
    setViewVisibility(R.id.gg_widget_line, if (c.line.isEmpty()) View.GONE else View.VISIBLE)
    setOnClickPendingIntent(android.R.id.background, AppLinks.pending(ctx, 31, c.page))
    setOnClickPendingIntent(R.id.gg_widget_scan, AppLinks.pending(ctx, 32, c.scanPage))
  }

  private fun scan(ctx: Context) = RemoteViews(ctx.packageName, R.layout.gg_widget_scan).apply {
    setOnClickPendingIntent(android.R.id.background, AppLinks.pending(ctx, 33, AppLinks.CAMERA))
  }
}

/** Both only ask [Widgets] to draw; the vault is read on its own thread. */
abstract class GlintWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    val app = context.applicationContext
    val pending = goAsync()
    Vault.scope.launch {
      try {
        Widgets.refresh(app)
      } finally {
        pending.finish()
      }
    }
  }
}

class PlaceWidget : GlintWidget()

class ScanWidget : GlintWidget()
