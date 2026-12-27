package expo.modules.glint

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream

/** Own subclass: the manifest merger rejects two providers with the same class name. Paths: res/xml/glint_file_paths.xml. */
class GlintFileProvider : FileProvider()

/** Plain (not encrypted) copies made for sending, in cache/share. They live an hour, then they are deleted. */
object ShareFiles {
  private const val TAG = "GLINT_SHARE"
  private const val KEEP_MS = 60 * 60 * 1000L
  private val MIME = Regex("[a-z]+/[A-Za-z0-9.+-]+")

  /** Goes up on every [clear]: a report that was still being made then must not appear afterwards. */
  @Volatile var generation = 0
    private set

  private fun dir(ctx: Context) = File(ctx.cacheDir, "share")

  /** Writes [name] and returns it, unless everything was deleted since [startedAt] (= [generation] when work began). */
  fun publish(ctx: Context, startedAt: Int, name: String, write: (OutputStream) -> Unit): File {
    val d = dir(ctx).apply { mkdirs() }
    val tmp = File(d, "$name.tmp")
    val out = File(d, name)
    try {
      FileOutputStream(tmp).use(write)
      synchronized(this) {
        if (generation != startedAt) throw CodedException("E_SHARE_CLEARED", "The data was deleted while the file was made", null)
        if (!tmp.renameTo(out)) throw IOException("rename")
      }
      return out
    } catch (e: IOException) {
      throw CodedException("E_SHARE_IO", "The file could not be saved", e)
    } finally {
      tmp.delete() // no-op after the rename
    }
  }

  fun sweep(ctx: Context) {
    val old = System.currentTimeMillis() - KEEP_MS
    dir(ctx).listFiles()?.filter { it.lastModified() < old }?.forEach { it.deleteRecursively() }
  }

  @Synchronized
  fun clear(ctx: Context): Boolean {
    generation++
    return dir(ctx).deleteRecursively()
  }

  fun checkMime(mime: String) {
    if (!MIME.matches(mime)) throw CodedException("E_SHARE_MIME", "Not a file type", null)
  }

  /** The file at [path], if it is one that [publish] made. */
  fun fileFor(ctx: Context, path: String): File {
    val f = try {
      File(path.removePrefix("file://")).canonicalFile
    } catch (e: IOException) {
      throw CodedException("E_SHARE_PATH", "Not a file made for sharing", e)
    }
    if (f.parentFile != dir(ctx).canonicalFile) throw CodedException("E_SHARE_PATH", "Not a file made for sharing", null)
    if (!f.isFile) throw CodedException("E_SHARE_GONE", "The file is gone, make it again", null)
    f.setLastModified(System.currentTimeMillis()) // the hour counts from the last time it was sent
    return f
  }

  /** Android's share sheet for a file in cache/share. The chosen app can read this one file, nothing else. */
  fun share(ctx: Context, activity: Activity?, path: String, mime: String, title: String) {
    checkMime(mime)
    val f = fileFor(ctx, path)
    val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.glintfiles", f)
    val send = Intent(Intent.ACTION_SEND)
      .setType(mime)
      .putExtra(Intent.EXTRA_STREAM, uri)
      .putExtra(Intent.EXTRA_TITLE, title)
      .putExtra(Intent.EXTRA_SUBJECT, title)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(title, uri) // the chooser passes the read permission on through this
    if (!Intents.start(ctx, activity, Intent.createChooser(send, title))) {
      Log.w(TAG, "no share sheet")
      throw CodedException("E_SHARE_OPEN", "Android could not open the share sheet", null)
    }
  }
}
