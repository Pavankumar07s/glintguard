package expo.modules.glint

import android.content.Context
import android.net.Uri
import android.system.ErrnoException
import android.system.OsConstants
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.text.Normalizer
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.CRC32
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * The user's own backup: one file with everything in the vault, locked with a password. Nothing is ever written unlocked,
 * and one entry at a time is in memory, so the size of the file doesn't matter. The locked file is finished in cache/backup before
 * the file the user chose is opened, because that can be an older backup: until then nothing has happened to it.
 *
 * File: header (57 bytes), then pieces of up to 256 KB.
 *   header: "GLINTBAK", version 1, key maker 1 (PBKDF2-HMAC-SHA256), rounds (4), salt (16), nonce start (7),
 *           password check (16: the tag of an empty message), CRC-32 of all that (4)
 *   piece:  length of what follows (4, the top bit = last piece), AES-256-GCM ciphertext + tag. Nonce = nonce start,
 *           piece number (4), kind (1: 0 piece, 1 last piece, 2 password check). The header is authenticated with every
 *           piece, so pieces can't be left out, swapped, cut off or taken from another file.
 *   inside: length (4) + JSON {createdAt, app, data, docs, images}; then per entry: kind (1 text, 2 picture), name length (2),
 *           name, length (4), bytes as in [Vault.plainDoc] and [Vault.plainImage]; then 0, entries written (4), left out (4).
 *
 * Error messages and logs never contain names.
 */
object Backup {
  private const val TAG = "GLINT_BACKUP"
  const val MIN_PASSWORD = 8
  private const val VERSION = 1
  private const val KDF_PBKDF2_SHA256 = 1
  private const val ROUNDS = 600_000
  private const val HEAD = 57
  private const val CHECKED = 37 // the part of the header that the password check covers
  private const val SALT = 16
  private const val PREFIX = 7
  private const val GCM_TAG = 16
  private const val PIECE = 256 * 1024
  private const val LAST = 1 shl 31
  private const val MAX_ENTRY = 64 * 1024 * 1024
  private const val TRANSFORM = "AES/GCM/NoPadding"
  private val MAGIC = "GLINTBAK".toByteArray(Charsets.US_ASCII)

  private val busy = AtomicBoolean(false)
  @Volatile private var cancelled = false
  @Volatile private var openStage = 0

  /** Stops making or reading a backup soon. It then ends with E_BACKUP_CANCELLED. */
  fun cancel() {
    cancelled = true
  }

  // ---- making ----

  /** [pick] asks where to save, after the password was accepted and before anything slow. Null = the user closed that. */
  suspend fun make(
    ctx: Context, password: String, dataVersion: Int, emit: (Map<String, Any?>) -> Unit, pick: suspend () -> Uri?,
  ): Map<String, Any?>? = once {
    if (password.length < MIN_PASSWORD) throw fail("E_BACKUP_WEAK", "The password is too short")
    val target = pick() ?: return@once null
    cancelled = false
    val isNew = withContext(Dispatchers.IO) { SaveFiles.isEmpty(ctx, target) }
    val locked = File(dir(ctx), "making")
    var saved = false
    try {
      emit(mapOf("phase" to "key"))
      val random = SecureRandom()
      val salt = ByteArray(SALT).also { random.nextBytes(it) }
      val prefix = ByteArray(PREFIX).also { random.nextBytes(it) }
      val key = withContext(Dispatchers.Default) { derive(password, salt, ROUNDS) }
      withContext(Dispatchers.IO) {
        clear(ctx) // left by an app that was closed in the middle
        dir(ctx).mkdirs()
      }
      // All on the vault's thread: other changes wait, so places and their pictures belong together in the file.
      val result = Vault.onThread { locked.outputStream().use { write(ctx, it, key, salt, prefix, dataVersion, emit) } }
      withContext(Dispatchers.IO) {
        locked.inputStream().use { from ->
          stopIfCancelled()
          emit(mapOf("phase" to "save", "replaces" to !isNew))
          copy(ctx, from, target, isNew)
        }
        saved = true
      }
      result
    } finally {
      withContext(NonCancellable + Dispatchers.IO) { clear(ctx) }
      if (!saved && isNew) SaveFiles.discard(ctx, target)
    }
  }

  /** Replacing an older file can't be stopped: stopping halfway would leave neither of the two. */
  private fun copy(ctx: Context, from: InputStream, target: Uri, isNew: Boolean) {
    val out = SaveFiles.openForWriting(ctx, target)
    try {
      out.use {
        val buf = ByteArray(64 * 1024)
        while (true) {
          if (isNew) stopIfCancelled()
          val n = from.read(buf)
          if (n < 0) break
          it.write(buf, 0, n)
        }
      }
    } catch (e: Exception) {
      if (isNew) throw e
      throw fail("E_BACKUP_HALF", "The older file is overwritten, the new one is not complete", e)
    }
  }

  private fun dir(ctx: Context) = File(ctx.cacheDir, "backup")

  /** The locked file on its way out. */
  fun clear(ctx: Context): Boolean = dir(ctx).deleteRecursively()

  private fun write(
    ctx: Context, out: OutputStream, key: SecretKey, salt: ByteArray, prefix: ByteArray, dataVersion: Int, emit: (Map<String, Any?>) -> Unit,
  ): Map<String, Any?> {
    val (docs, images) = Vault.everything(ctx)
    val total = docs.size + images.size
    val head = header(key, salt, prefix)
    out.write(head)
    val sealed = SealingStream(out, key, prefix, head)
    val data = DataOutputStream(sealed)
    val about = JSONObject()
      .put("createdAt", System.currentTimeMillis()).put("app", appVersion(ctx)).put("data", dataVersion)
      .put("docs", docs.size).put("images", images.size).toString().toByteArray(Charsets.UTF_8)
    data.writeInt(about.size)
    data.write(about)
    val steps = Steps("write", total, emit)
    var written = 0
    var skipped = 0
    for ((i, name) in (docs + images).withIndex()) {
      stopIfCancelled()
      val image = i >= docs.size
      val plain = try {
        if (image) Vault.plainImage(ctx, name) else Vault.plainDoc(ctx, name)
      } catch (e: CodedException) {
        null // it can't be opened on this phone either: counted, and the caller says so
      }
      if (plain == null || plain.size > MAX_ENTRY) {
        skipped++
      } else {
        val n = name.toByteArray(Charsets.US_ASCII)
        data.writeByte(if (image) 2 else 1)
        data.writeShort(n.size)
        data.write(n)
        data.writeInt(plain.size)
        data.write(plain)
        written++
      }
      steps.done(i + 1)
    }
    data.writeByte(0)
    data.writeInt(written)
    data.writeInt(skipped)
    sealed.finish()
    out.flush()
    return mapOf("entries" to written, "skipped" to skipped, "bytes" to (HEAD + sealed.bytes).toDouble())
  }

  // ---- bringing back ----

  /**
   * Reads and checks the whole file and puts it next to the vault, sealed with this phone's key. The vault itself isn't changed
   * until [restore].
   */
  suspend fun open(ctx: Context, uri: Uri, password: String, dataVersion: Int, emit: (Map<String, Any?>) -> Unit): Map<String, Any?> = once {
    if (uri.scheme != "content") throw fail("E_BACKUP_IO", "Not a file the user chose")
    val stage = Vault.onThread { Vault.stageBegin(ctx) }
    openStage = 0
    var ready = false
    try {
      val about = withContext(Dispatchers.IO) {
        val raw = ctx.contentResolver.openInputStream(uri) ?: throw IOException("no stream")
        BufferedInputStream(raw, 64 * 1024).use { read(ctx, it, stage, password, dataVersion, emit) }
      }
      ready = true
      openStage = stage
      about
    } finally {
      if (!ready) withContext(NonCancellable) { runCatching { Vault.onThread { Vault.stageDrop(ctx) } } }
    }
  }

  private suspend fun read(
    ctx: Context, input: InputStream, stage: Int, password: String, dataVersion: Int, emit: (Map<String, Any?>) -> Unit,
  ): Map<String, Any?> {
    val head = ByteArray(HEAD)
    val begin = MAGIC.size + 1
    if (fill(input, head, 0, begin) < begin || !head.copyOf(MAGIC.size).contentEquals(MAGIC)) {
      throw fail("E_BACKUP_NOT_BACKUP", "This file is not a GlintGuard backup")
    }
    if (head[MAGIC.size].toInt() and 0xFF > VERSION) throw fail("E_BACKUP_NEWER", "Made by a newer version of the app")
    if (fill(input, head, begin, HEAD - begin) < HEAD - begin) throw damaged()
    val h = ByteBuffer.wrap(head)
    if (h.getInt(HEAD - 4) != crc(head)) throw damaged()
    h.position(begin)
    val kdf = h.get().toInt()
    val rounds = h.int
    val salt = ByteArray(SALT).also { h.get(it) }
    val prefix = ByteArray(PREFIX).also { h.get(it) }
    if (kdf != KDF_PBKDF2_SHA256 || rounds !in 100_000..10_000_000) throw damaged()

    emit(mapOf("phase" to "key"))
    val key = derive(password, salt, rounds)
    try {
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG * 8, nonce(prefix, 0, 2)))
      c.updateAAD(head, 0, CHECKED)
      c.doFinal(head, CHECKED, GCM_TAG)
    } catch (e: AEADBadTagException) {
      throw fail("E_BACKUP_PASSWORD", "Wrong password")
    }

    val data = DataInputStream(OpeningStream(input, key, prefix, head))
    val about = JSONObject(String(bytes(data, data.readInt(), 64 * 1024), Charsets.UTF_8))
    if (about.optInt("data", 0) > dataVersion) throw fail("E_BACKUP_NEWER", "Made by a newer version of the app")
    val steps = Steps("read", about.optInt("docs") + about.optInt("images"), emit)
    val docs = ArrayList<String>()
    val images = ArrayList<String>()
    while (true) {
      stopIfCancelled()
      val kind = data.readUnsignedByte()
      if (kind == 0) break
      if (kind > 2) throw damaged()
      val name = String(bytes(data, data.readUnsignedShort(), 100), Charsets.US_ASCII)
      val plain = bytes(data, data.readInt(), MAX_ENTRY)
      if (!Vault.onThread { Vault.stagePut(ctx, stage, kind == 2, name, plain) }) throw damaged()
      if (kind == 2) images.add(name) else docs.add(name)
      steps.done(docs.size + images.size)
    }
    val written = data.readInt()
    val skipped = data.readInt()
    if (written != docs.size + images.size || data.read() != -1) throw damaged()
    return mapOf(
      "createdAt" to about.optLong("createdAt").toDouble(), "app" to about.optString("app"), "data" to about.optInt("data"),
      "entries" to docs, "images" to images, "skipped" to skipped,
    )
  }

  /** A text entry of the backup that is open. Null = it has none with that name. */
  suspend fun peek(ctx: Context, name: String): String? = mapped { Vault.onThread { Vault.stageRead(ctx, openStage, name) } }

  suspend fun restore(
    ctx: Context, replace: Boolean, preferBackup: Boolean, skip: Set<String>, write: Map<String, String>,
  ): Map<String, Any?> = once { Vault.onThread { Vault.stageCommit(ctx, openStage, replace, preferBackup, skip, write) } }

  /** Forgets the backup that is open. Does nothing when there is none. */
  suspend fun close(ctx: Context) = once {
    openStage = 0
    Vault.onThread { Vault.stageDrop(ctx) }
  }

  // ---- parts ----

  /** Sends real steps, at most ten a second. */
  private class Steps(private val phase: String, private val total: Int, private val emit: (Map<String, Any?>) -> Unit) {
    private var last = 0L

    fun done(n: Int) {
      val now = System.nanoTime()
      if (n < total && now - last < 100_000_000L) return
      last = now
      emit(mapOf("phase" to phase, "done" to n, "total" to total))
    }
  }

  private class SealingStream(
    private val out: OutputStream, private val key: SecretKey, private val prefix: ByteArray, private val head: ByteArray,
  ) : OutputStream() {
    private val cipher = Cipher.getInstance(TRANSFORM)
    private val buf = ByteArray(PIECE)
    private var n = 0
    private var index = 0
    var bytes = 0L
      private set

    override fun write(b: Int) {
      if (n == PIECE) piece(false)
      buf[n++] = b.toByte()
    }

    override fun write(b: ByteArray, off: Int, len: Int) {
      var from = off
      var left = len
      while (left > 0) {
        if (n == PIECE) piece(false)
        val k = minOf(left, PIECE - n)
        System.arraycopy(b, from, buf, n, k)
        n += k
        from += k
        left -= k
      }
    }

    fun finish() = piece(true)

    private fun piece(last: Boolean) {
      stopIfCancelled()
      cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(GCM_TAG * 8, nonce(prefix, index++, if (last) 1 else 0)))
      cipher.updateAAD(head)
      val sealed = cipher.doFinal(buf, 0, n)
      out.write(ByteBuffer.allocate(4).putInt(if (last) sealed.size or LAST else sealed.size).array())
      out.write(sealed)
      bytes += 4 + sealed.size
      n = 0
    }
  }

  private class OpeningStream(
    private val input: InputStream, private val key: SecretKey, private val prefix: ByteArray, private val head: ByteArray,
  ) : InputStream() {
    private val cipher = Cipher.getInstance(TRANSFORM)
    private var plain = ByteArray(0)
    private var at = 0
    private var index = 0
    private var ended = false

    override fun read(): Int = if (more()) plain[at++].toInt() and 0xFF else -1

    override fun read(b: ByteArray, off: Int, len: Int): Int {
      if (len == 0) return 0
      if (!more()) return -1
      val k = minOf(len, plain.size - at)
      System.arraycopy(plain, at, b, off, k)
      at += k
      return k
    }

    private fun more(): Boolean {
      while (at == plain.size) {
        if (ended) return false
        stopIfCancelled()
        val size = ByteArray(4)
        if (fill(input, size, 0, 4) < 4) throw damaged()
        val word = ByteBuffer.wrap(size).int
        val last = word < 0
        val length = word and Int.MAX_VALUE
        if (length !in GCM_TAG..PIECE + GCM_TAG) throw damaged()
        val sealed = ByteArray(length)
        if (fill(input, sealed, 0, length) < length) throw damaged()
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG * 8, nonce(prefix, index++, if (last) 1 else 0)))
        cipher.updateAAD(head)
        plain = try {
          cipher.doFinal(sealed)
        } catch (e: AEADBadTagException) {
          throw damaged()
        }
        at = 0
        ended = last
      }
      return true
    }
  }

  private fun header(key: SecretKey, salt: ByteArray, prefix: ByteArray): ByteArray {
    val head = ByteArray(HEAD)
    val h = ByteBuffer.wrap(head)
    h.put(MAGIC).put(VERSION.toByte()).put(KDF_PBKDF2_SHA256.toByte()).putInt(ROUNDS).put(salt).put(prefix)
    val c = Cipher.getInstance(TRANSFORM)
    c.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(GCM_TAG * 8, nonce(prefix, 0, 2)))
    c.updateAAD(head, 0, CHECKED)
    h.put(c.doFinal())
    h.putInt(crc(head))
    return head
  }

  private fun crc(head: ByteArray): Int = CRC32().apply { update(head, 0, HEAD - 4) }.value.toInt()

  private fun nonce(prefix: ByteArray, index: Int, kind: Int): ByteArray =
    ByteBuffer.allocate(PREFIX + 5).put(prefix).putInt(index).put(kind.toByte()).array()

  /** The same letters typed on another keyboard must give the same key, hence NFKC. */
  private fun derive(password: String, salt: ByteArray, rounds: Int): SecretKey {
    val spec = PBEKeySpec(Normalizer.normalize(password, Normalizer.Form.NFKC).toCharArray(), salt, rounds, 256)
    try {
      return SecretKeySpec(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded, "AES")
    } finally {
      spec.clearPassword()
    }
  }

  private fun bytes(data: DataInputStream, size: Int, max: Int): ByteArray {
    if (size !in 0..max) throw damaged()
    return ByteArray(size).also { data.readFully(it) }
  }

  /** Reads until [len] bytes are there or the file ends; returns how many. */
  private fun fill(input: InputStream, b: ByteArray, off: Int, len: Int): Int {
    var n = 0
    while (n < len) {
      val k = input.read(b, off + n, len - n)
      if (k < 0) break
      n += k
    }
    return n
  }

  private fun appVersion(ctx: Context): String =
    runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: ""

  private fun stopIfCancelled() {
    if (cancelled) throw fail("E_BACKUP_CANCELLED", "Stopped")
  }

  /** One at a time. */
  private suspend fun <T> once(block: suspend () -> T): T {
    if (!busy.compareAndSet(false, true)) throw fail("E_BACKUP_BUSY", "Another backup is running")
    cancelled = false
    try {
      return mapped(block)
    } finally {
      busy.set(false)
    }
  }

  /** Every error as one of BackupErrorCode (Glint.types.ts). */
  private suspend fun <T> mapped(block: suspend () -> T): T = try {
    block()
  } catch (e: CancellationException) {
    throw e
  } catch (e: CodedException) {
    throw when (e.code) {
      "E_VAULT_FULL" -> fail("E_BACKUP_FULL", "No space left on this phone", e)
      "E_VAULT_STAGE" -> fail("E_BACKUP_CLOSED", "No backup is open", e)
      "E_VAULT_NAME", "E_VAULT_KEY", "E_VAULT_IO", "E_VAULT_CORRUPT", "E_VAULT_IMAGE" -> fail("E_BACKUP_VAULT", "The storage of the app can't be used", e)
      else -> e
    }
  } catch (e: EOFException) {
    throw damaged(e)
  } catch (e: IOException) {
    if ((e.cause as? ErrnoException)?.errno == OsConstants.ENOSPC) throw fail("E_BACKUP_FULL", "No space left for the file", e)
    throw fail("E_BACKUP_IO", "The file can't be used", e)
  } catch (e: GeneralSecurityException) {
    throw fail("E_BACKUP_IO", "This phone can't lock or open the file", e)
  } catch (e: JSONException) {
    throw damaged(e)
  } catch (e: OutOfMemoryError) {
    throw fail("E_BACKUP_IO", "Not enough memory", null)
  } catch (e: RuntimeException) { // file apps pass their own errors on
    throw fail("E_BACKUP_IO", "The file can't be used", e)
  }

  private fun damaged(cause: Throwable? = null) = fail("E_BACKUP_DAMAGED", "The file is damaged", cause)

  private fun fail(code: String, message: String, cause: Throwable? = null): CodedException {
    Log.w(TAG, "$code ${cause?.javaClass?.simpleName ?: ""}")
    return CodedException(code, message, cause)
  }
}
