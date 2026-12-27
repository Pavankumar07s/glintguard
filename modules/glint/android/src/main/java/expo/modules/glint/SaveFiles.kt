package expo.modules.glint

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.OsConstants
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.Serializable
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Exactly one of the two: a file made for sharing (makeReportPdf), or a picture in the vault. */
class SaveSourceRecord : Record {
  @Field val path: String? = null
  @Field val image: String? = null
}

/** One file of the zip: [text], or [image], the id of a picture in the vault. */
class ExportEntryRecord : Record {
  @Field val name: String = ""
  @Field val text: String? = null
  @Field val image: String? = null
}

class NewFile(val name: String, val mime: String) : Serializable

/** Android's "Save to" page. Null = closed without choosing. */
class CreateFileContract : AppContextActivityResultContract<NewFile, Uri?> {
  override fun createIntent(context: Context, input: NewFile): Intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
    .addCategory(Intent.CATEGORY_OPENABLE)
    .setType(input.mime)
    .putExtra(Intent.EXTRA_TITLE, input.name)

  override fun parseResult(input: NewFile, resultCode: Int, intent: Intent?): Uri? =
    if (resultCode == Activity.RESULT_OK) intent?.data else null
}

/** Android's page to choose one file. The name of the input isn't used. */
class OpenFileContract : AppContextActivityResultContract<NewFile, Uri?> {
  override fun createIntent(context: Context, input: NewFile): Intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
    .addCategory(Intent.CATEGORY_OPENABLE)
    .setType(input.mime)

  override fun parseResult(input: NewFile, resultCode: Int, intent: Intent?): Uri? =
    if (resultCode == Activity.RESULT_OK) intent?.data else null
}

/** Files that go where the user says. The app needs no storage permission for that, and sees only the chosen file. */
object SaveFiles {
  private const val ZIP = "application/zip"
  private val EXTENSIONS = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp", "application/pdf" to "pdf", ZIP to "zip")
  private val MIME = Regex("[a-z*]+/[A-Za-z0-9.+*-]+")

  /** Must be called with a launcher of this activity; null when it isn't there yet. */
  suspend fun ask(launcher: AppContextActivityResultLauncher<NewFile, Uri?>?, input: NewFile): Uri? {
    if (launcher == null) throw CodedException("E_FILE_PICKER", "The app is not on the screen", null)
    return withContext(Dispatchers.Main) {
      try {
        launcher.launch(input)
      } catch (e: ActivityNotFoundException) {
        throw CodedException("E_FILE_PICKER", "This phone has no app to choose files", e)
      } catch (e: IllegalArgumentException) { // no activity right now
        throw CodedException("E_FILE_PICKER", "The app is not on the screen", e)
      }
    }
  }

  /** False = the user closed Android's page. */
  suspend fun save(
    ctx: Context, launcher: AppContextActivityResultLauncher<NewFile, Uri?>?, source: SaveSourceRecord, name: String, mime: String,
  ): Boolean {
    ShareFiles.checkMime(mime)
    // Opened before asking: "the file is gone" must not come after the user has chosen a place.
    val (type, open) = opener(ctx, source, mime)
    val target = ask(launcher, NewFile(fileName(name, type), type)) ?: return false
    writeTo(ctx, target) { out -> open().use { it.copyTo(out, 64 * 1024) } }
    return true
  }

  /**
   * "Export everything": one plain zip. [entries] come with their names, a picture's without an ending. Not locked: the caller says
   * so first. Null = the user closed Android's page. skipped: pictures that couldn't be opened.
   */
  suspend fun export(
    ctx: Context, launcher: AppContextActivityResultLauncher<NewFile, Uri?>?, name: String, entries: List<ExportEntryRecord>,
  ): Map<String, Any?>? {
    val target = ask(launcher, NewFile(fileName(name, ZIP), ZIP)) ?: return null
    var files = 0
    var skipped = 0
    writeTo(ctx, target) { out ->
      val zip = ZipOutputStream(out.buffered(64 * 1024))
      for (e in entries) {
        var path = e.name
        var bytes = e.text?.toByteArray(Charsets.UTF_8)
        val image = e.image
        if (image != null) {
          val picture = try {
            Vault.onThread { Vault.imageFile(ctx, image) }
          } catch (x: CodedException) {
            null // it can't be opened on this phone: counted, and the caller says so
          }
          if (picture != null) {
            path += "." + (EXTENSIONS[picture.first] ?: "jpg")
            bytes = picture.second
          }
        }
        if (bytes == null) {
          skipped++
          continue
        }
        zip.putNextEntry(ZipEntry(path))
        zip.write(bytes)
        zip.closeEntry()
        files++
      }
      zip.finish()
      zip.flush()
    }
    return mapOf("files" to files, "skipped" to skipped)
  }

  /** Writes the file the user chose. When that fails, a new file is deleted again; one that was there before is not ours to delete. */
  private suspend fun writeTo(ctx: Context, target: Uri, write: suspend (OutputStream) -> Unit) {
    val isNew = withContext(Dispatchers.IO) { isEmpty(ctx, target) }
    var saved = false
    try {
      withContext(Dispatchers.IO) {
        val out = openForWriting(ctx, target)
        try {
          write(out)
        } finally {
          out.close()
        }
        saved = true
      }
    } catch (e: IOException) {
      if ((e.cause as? ErrnoException)?.errno == OsConstants.ENOSPC) throw CodedException("E_FILE_FULL", "No space left for the file", e)
      throw CodedException("E_FILE_IO", "The file could not be saved", e)
    } catch (e: SecurityException) {
      throw CodedException("E_FILE_IO", "The file could not be saved", e)
    } finally {
      if (!saved && isNew) discard(ctx, target)
    }
  }

  suspend fun discard(ctx: Context, uri: Uri) {
    withContext(NonCancellable + Dispatchers.IO) { runCatching { DocumentsContract.deleteDocument(ctx.contentResolver, uri) } }
  }

  /**
   * Is there nothing in the chosen file yet? To be asked before it is opened for writing: "Save to" also lets the user replace an
   * older file. False when it can't be told.
   */
  fun isEmpty(ctx: Context, uri: Uri): Boolean {
    val size = describe(ctx, uri).second
    if (size > 0) return false
    val first = runCatching { ctx.contentResolver.openInputStream(uri)?.use { it.read() } }.getOrNull()
    return if (first == null) size == 0L else first < 0
  }

  /** Name and size as the file app gives them; "" and -1 when it doesn't. */
  private fun describe(ctx: Context, uri: Uri): Pair<String, Long> {
    var name = ""
    var size = -1L
    runCatching {
      val cursor: Cursor? = ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
      cursor?.use { c ->
        if (c.moveToFirst()) {
          name = c.getString(0) ?: ""
          if (!c.isNull(1)) size = c.getLong(1)
        }
      }
    }
    return name to size
  }

  /** Empties the file first: the user may have picked an older, longer one. A few file apps only know "w". */
  fun openForWriting(ctx: Context, uri: Uri): OutputStream {
    val out = try {
      ctx.contentResolver.openOutputStream(uri, "wt")
    } catch (e: Exception) { // each file app has its own
      ctx.contentResolver.openOutputStream(uri, "w")
    }
    return out ?: throw IOException("no stream")
  }

  private suspend fun opener(ctx: Context, source: SaveSourceRecord, mime: String): Pair<String, () -> InputStream> {
    val path = source.path
    val image = source.image
    if ((path == null) == (image == null)) throw CodedException("E_FILE_SOURCE", "Give a path or a picture", null)
    if (path != null) {
      val f = ShareFiles.fileFor(ctx, path)
      return mime to { f.inputStream() }
    }
    val (type, bytes) = picture(ctx, image!!)
    return type to { bytes.inputStream() }
  }

  private suspend fun picture(ctx: Context, id: String): Pair<String, ByteArray> =
    Vault.onThread { Vault.imageFile(ctx, id) } ?: throw CodedException("E_FILE_GONE", "The picture is gone", null)

  /** What the user chose, for openBackup. The app may read it until it is closed. Null = the user closed Android's page. */
  suspend fun choose(ctx: Context, launcher: AppContextActivityResultLauncher<NewFile, Uri?>?, mime: String): Map<String, Any?>? {
    if (!MIME.matches(mime)) throw CodedException("E_SHARE_MIME", "Not a file type", null)
    val uri = ask(launcher, NewFile("", mime)) ?: return null
    val (name, size) = withContext(Dispatchers.IO) { describe(ctx, uri) }
    return mapOf("uri" to uri.toString(), "name" to name, "bytes" to size.toDouble())
  }

  /** One photo to Android's share sheet: a plain copy that is deleted after an hour, like a report. */
  suspend fun sharePhoto(ctx: Context, activity: () -> Activity?, id: String, name: String, title: String) {
    val startedAt = ShareFiles.generation
    val (type, bytes) = picture(ctx, id)
    val f = withContext(Dispatchers.IO) { ShareFiles.publish(ctx, startedAt, fileName(name, type)) { it.write(bytes) } }
    withContext(Dispatchers.Main) { ShareFiles.share(ctx, activity(), f.path, type, title) }
  }

  /** A name any file system takes, with the right ending. */
  internal fun fileName(name: String, mime: String): String {
    val clean = name.map { if (it.isISOControl() || it in "/\\:*?\"<>|") ' ' else it }.joinToString("")
      .trim().trimStart('.').replace(Regex(" +"), " ").take(80).trim().ifEmpty { "GlintGuard" }
    val ext = EXTENSIONS[mime] ?: return clean
    return if (clean.endsWith(".$ext", ignoreCase = true) || (ext == "jpg" && clean.endsWith(".jpeg", ignoreCase = true))) clean else "$clean.$ext"
  }
}
