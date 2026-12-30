package expo.modules.glint

import android.content.Context
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Base64
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** A picture that came from JS as "data:image/...;base64,...". Null if it isn't one. */
internal class ImageData(val mime: String, val bytes: ByteArray) {
  companion object {
    private val MIMES = setOf("image/jpeg", "image/png", "image/webp")

    fun isMime(mime: String) = mime in MIMES

    fun parse(dataUri: String): ImageData? {
      val comma = dataUri.indexOf(',')
      if (comma !in 1..80) return null
      val head = dataUri.substring(0, comma)
      if (!head.startsWith("data:") || !head.endsWith(";base64")) return null
      val mime = head.removePrefix("data:").substringBefore(';')
      if (mime !in MIMES) return null
      val bytes = try {
        Base64.decode(dataUri.substring(comma + 1), Base64.DEFAULT)
      } catch (e: IllegalArgumentException) {
        return null
      }
      val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
      return if (o.outWidth > 0 && o.outHeight > 0) ImageData(mime, bytes) else null
    }
  }
}

/**
 * Places, rooms, finds and pictures, encrypted in files/vault with AES-256-GCM and a key that never leaves Android Keystore.
 *
 * Every call runs on one thread ([scope]), so writes land in the order JS made them and a wipe can't be overtaken.
 * A missing entry reads as null. An entry that is there but can't be opened REJECTS (E_VAULT_CORRUPT, E_VAULT_KEY,
 * E_VAULT_IO) and stays on disk: a later write to that name first moves it aside, so nothing is lost without the user
 * asking. Error messages never contain entry names.
 *
 * File: "GV", version 1, key id (8 bytes), IV (12), ciphertext + tag. The header and the entry name are authenticated.
 */
object Vault {
  private const val TAG = "GLINT_VAULT"
  private const val ALIAS = "glint_vault_"
  private const val TRANSFORM = "AES/GCM/NoPadding"
  private const val HEAD = 11
  private const val IV = 12
  private const val GCM_TAG = 16
  private const val MAX_IMAGE = 32 * 1024 * 1024
  /** Bytes and time are logged from this size on: pictures, not every small entry. */
  private const val LOG_BYTES = 100_000
  // "~" is not allowed in names, so these can never clash with an entry.
  private const val TMP = "~tmp"
  private const val ASIDE = "~unreadable-"
  private const val IMAGES = "~img"
  private const val KEY_ID = "~key"
  /** A backup that is being brought back: the same layout as the vault itself, not in use until [stageCommit]. */
  private const val STAGE = "~restore"
  /** What [stageCommit] decided to do. While this file exists it is finished before anything else happens. */
  private const val COMMIT = "~commit"
  /** Entries whose name starts like this belong to this phone: never in a backup, never touched by a restore. */
  const val LOCAL_ONLY = "local."
  private val NAME = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,99}")

  private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "glint-vault") }
  private val dispatcher = executor.asCoroutineDispatcher()

  /** For runOnQueue. The handler matters: a call finishing after a JS reload has nobody to answer and must not crash the app. */
  val scope = CoroutineScope(
    dispatcher + SupervisorJob() +
      CoroutineExceptionHandler { _, e -> Log.w(TAG, "late call: ${e.javaClass.simpleName}") },
  )

  /** Everything below that touches files must run in here (or on [scope]). */
  suspend fun <T> onThread(block: () -> T): T = withContext(dispatcher) { block() }

  // Only touched on the vault thread.
  private val keys = HashMap<Long, SecretKey>()
  private val unreadable = HashSet<String>()
  private var cleaned = false
  private var stage = 0 // the open stage, 0 = none
  private var lastStage = 0

  // ---- text entries ----

  fun read(ctx: Context, name: String): String? {
    checkName(name)
    return open(File(dir(ctx), name), "doc:$name")?.toString(Charsets.UTF_8)
  }

  fun write(ctx: Context, name: String, text: String) {
    checkName(name)
    seal(ctx, File(dir(ctx), name), "doc:$name", text.toByteArray(Charsets.UTF_8))
  }

  /** The same for an entry that isn't text. [plainDoc] gives the bytes back. */
  fun writeBytes(ctx: Context, name: String, plain: ByteArray) {
    checkName(name)
    seal(ctx, File(dir(ctx), name), "doc:$name", plain)
  }

  fun delete(ctx: Context, name: String) {
    checkName(name)
    RoomFiles.forget(name)
    if (name.startsWith(RoomFiles.PREFIX)) LapKeep.gone(ctx, name) // and the photos its floor was still to be made of
    remove(File(dir(ctx), name))
  }

  fun list(ctx: Context, prefix: String): List<String> {
    val files = dir(ctx).listFiles() ?: throw fail("E_VAULT_IO", "The vault can't be opened")
    return files.filter { it.isFile && NAME.matches(it.name) && it.name.startsWith(prefix) }.map { it.name }.sorted()
  }

  // ---- pictures ----

  fun putImage(ctx: Context, dataUri: String): Map<String, Any?> {
    val image = ImageData.parse(dataUri) ?: throw fail("E_VAULT_IMAGE", "Not a JPEG, PNG or WebP picture")
    if (image.bytes.size > MAX_IMAGE) throw fail("E_VAULT_IMAGE", "The picture is too large")
    val id = "p" + UUID.randomUUID().toString().replace("-", "")
    val mime = image.mime.toByteArray(Charsets.US_ASCII)
    val plain = ByteBuffer.allocate(1 + mime.size + image.bytes.size).put(mime.size.toByte()).put(mime).put(image.bytes).array()
    seal(ctx, File(images(ctx), id), "img:$id", plain)
    val sha = MessageDigest.getInstance("SHA-256").digest(image.bytes).joinToString("") { "%02x".format(it) }
    return mapOf("id" to id, "sha256" to sha, "bytes" to image.bytes.size)
  }

  fun image(ctx: Context, id: String): String? {
    val plain = plainImage(ctx, id) ?: return null
    val n = plain[0].toInt()
    val mime = String(plain, 1, n, Charsets.US_ASCII)
    return "data:$mime;base64," + Base64.encodeToString(plain, 1 + n, plain.size - 1 - n, Base64.NO_WRAP)
  }

  /** The picture's own file type and bytes, unchanged. Null = no such picture. */
  fun imageFile(ctx: Context, id: String): Pair<String, ByteArray>? {
    val plain = plainImage(ctx, id) ?: return null
    val n = plain[0].toInt()
    return String(plain, 1, n, Charsets.US_ASCII) to plain.copyOfRange(1 + n, plain.size)
  }

  fun deleteImage(ctx: Context, id: String) {
    checkName(id)
    remove(File(images(ctx), id))
  }

  // ---- backup and restore (Backup.kt) ----

  /** Names of all text entries and ids of all pictures, without the ones that belong to this phone only. */
  fun everything(ctx: Context): Pair<List<String>, List<String>> {
    val docs = list(ctx, "").filter { !it.startsWith(LOCAL_ONLY) }
    val pics = images(ctx).listFiles() ?: throw fail("E_VAULT_IO", "The vault can't be opened")
    return docs to pics.filter { it.isFile && NAME.matches(it.name) }.map { it.name }.sorted()
  }

  fun plainDoc(ctx: Context, name: String): ByteArray? {
    checkName(name)
    return open(File(dir(ctx), name), "doc:$name")
  }

  /** Length of the file type (1 byte), file type, picture. */
  fun plainImage(ctx: Context, id: String): ByteArray? {
    checkName(id)
    return open(File(images(ctx), id), "img:$id")
  }

  /** An empty place next to the vault where a backup is put, sealed with this phone's key. Replaces an older one. */
  fun stageBegin(ctx: Context): Int {
    val d = dir(ctx)
    stage = 0
    val s = File(d, STAGE)
    if (s.exists() && !s.deleteRecursively()) throw fail("E_VAULT_IO", "An older restore could not be removed")
    if (!File(s, IMAGES).mkdirs()) throw fail("E_VAULT_IO", "The restore could not be started")
    stage = ++lastStage
    return stage
  }

  /** [plain] has the form of [plainDoc] or [plainImage]. False = not something the vault can hold. */
  fun stagePut(ctx: Context, id: Int, image: Boolean, name: String, plain: ByteArray): Boolean {
    val s = stageDir(ctx, id)
    if (!NAME.matches(name) || (!image && name.startsWith(LOCAL_ONLY))) return false
    if (!image) {
      seal(ctx, File(s, name), "doc:$name", plain)
      return true
    }
    val n = if (plain.isEmpty()) 0 else plain[0].toInt()
    if (n !in 1..80 || plain.size <= 1 + n || !ImageData.isMime(String(plain, 1, n, Charsets.US_ASCII))) return false
    seal(ctx, File(File(s, IMAGES), name), "img:$name", plain)
    return true
  }

  fun stageRead(ctx: Context, id: Int, name: String): String? {
    checkName(name)
    return open(File(stageDir(ctx, id), name), "doc:$name")?.toString(Charsets.UTF_8)
  }

  fun stageDrop(ctx: Context) {
    val d = dir(ctx)
    stage = 0
    File(d, STAGE).deleteRecursively()
  }

  /**
   * Takes the staged entries into use, all of them or none. Until the list of steps is on disk nothing has changed; from then
   * on every start of the vault finishes the list first, so a half restored vault is never seen, also after the app is killed.
   *
   * [replace]: entries that are not in the backup are deleted. Otherwise they stay, and where both have an entry this phone's
   * is kept, unless [preferBackup] or it can't be opened (it is moved aside then). A picture with the same id is the same picture.
   * [skip]: names and ids to leave out of the restore. [write]: entries to store in the same step; they win over both.
   */
  fun stageCommit(
    ctx: Context, id: Int, replace: Boolean, preferBackup: Boolean, skip: Set<String>, write: Map<String, String>,
  ): Map<String, Any?> {
    val s = stageDir(ctx, id)
    val d = dir(ctx)
    val pics = images(ctx)
    write.keys.forEach { name ->
      checkName(name)
      if (name.startsWith(LOCAL_ONLY)) throw fail("E_VAULT_NAME", "This entry belongs to this phone only")
    }
    write.forEach { (name, text) -> stagePut(ctx, id, false, name, text.toByteArray(Charsets.UTF_8)) }

    val steps = ArrayList<String>()
    val kept = ArrayList<String>()
    val docs = names(s).filter { it in write || it !in skip }
    val images = names(File(s, IMAGES)).filter { it !in skip }
    val taken = ArrayList<String>()
    for (name in docs) {
      val f = File(d, name)
      if (!replace && name !in write && f.exists() && !preferBackup && opens(f, "doc:$name")) {
        kept.add(name)
        continue
      }
      if (!replace && f.exists() && !opens(f, "doc:$name")) steps.add("A $name $name$ASIDE${System.currentTimeMillis()}")
      taken.add(name)
    }
    if (replace) {
      val stays = taken.toHashSet()
      d.listFiles()?.filter { it.isFile && !it.name.startsWith("~") && !it.name.startsWith(LOCAL_ONLY) && it.name !in stays }
        ?.forEach { steps.add("D ${it.name}") }
      val staysPic = images.toHashSet()
      pics.listFiles()?.filter { it.isFile && it.name !in staysPic }?.forEach { steps.add("D $IMAGES/${it.name}") }
    }
    taken.forEach { steps.add("M $it") }
    images.forEach { steps.add("M $IMAGES/$it") }

    syncDir(File(s, IMAGES))
    syncDir(s)
    RoomFiles.forget()
    atomicWrite(File(d, COMMIT), steps.joinToString("\n").toByteArray(Charsets.US_ASCII))
    syncDir(d)
    stage = 0
    finishRestore(d)
    return mapOf("entries" to taken.size, "images" to images.size, "kept" to kept)
  }

  /** Does the steps that are left. Doing one twice is harmless. */
  private fun finishRestore(d: File) {
    val journal = File(d, COMMIT)
    val s = File(d, STAGE)
    try {
      File(d, IMAGES).mkdirs()
      for (line in journal.readLines().filter { it.isNotEmpty() }) {
        val p = line.split(' ')
        val f = File(d, p[1])
        val from = File(s, p[1])
        when (p[0]) {
          "D" -> if (!f.delete() && f.exists()) throw IOException("delete")
          "A" -> {
            val to = File(d, p[2])
            if (from.exists() && f.exists() && !to.exists() && !f.renameTo(to)) throw IOException("move aside")
          }
          "M" -> if (from.exists() && !from.renameTo(f)) throw IOException("move")
        }
        unreadable.remove(f.path)
      }
      syncDir(File(d, IMAGES))
      syncDir(d)
      if (!journal.delete()) throw IOException("journal") // first: without it the rest is only rubbish
    } catch (e: IOException) {
      throw fail("E_VAULT_IO", "The restore will be finished later", e)
    }
    s.deleteRecursively()
  }

  private fun stageDir(ctx: Context, id: Int): File {
    val d = dir(ctx)
    if (id == 0 || id != stage) throw fail("E_VAULT_STAGE", "This restore is over")
    return File(d, STAGE)
  }

  private fun names(d: File) = (d.listFiles() ?: throw fail("E_VAULT_IO", "The restore can't be read"))
    .filter { it.isFile && NAME.matches(it.name) }.map { it.name }.sorted()

  private fun opens(f: File, aad: String) = try {
    open(f, aad) != null
  } catch (e: CodedException) {
    false
  }

  /** Makes renames in [d] survive a power cut. Best effort: not every file system allows it. */
  private fun syncDir(d: File) {
    try {
      val fd = Os.open(d.path, OsConstants.O_RDONLY, 0)
      try {
        Os.fsync(fd)
      } finally {
        Os.close(fd)
      }
    } catch (e: ErrnoException) {
      Log.w(TAG, "sync: ${e.errno}")
    }
  }

  // ---- everything ----

  /** Deletes all entries and their keys (so even a recovered file can't be read). True when nothing is left. */
  fun wipe(ctx: Context): Boolean {
    val root = File(ctx.filesDir, "vault")
    RoomFiles.forget()
    stage = 0
    File(root, COMMIT).delete() // first: a restore must not go on after this
    val filesGone = root.deleteRecursively()
    keys.clear()
    unreadable.clear()
    val keysGone = try {
      val ks = keyStore()
      ks.aliases().toList().filter { it.startsWith(ALIAS) }.forEach { ks.deleteEntry(it) }
      true
    } catch (e: Exception) {
      Log.w(TAG, "wipe keys: ${e.javaClass.simpleName}")
      false
    }
    return filesGone && keysGone
  }

  /** From any other thread: waits for writes already asked for, then wipes, so none of them can bring data back. */
  fun wipeAndWait(ctx: Context): Boolean = try {
    executor.submit(Callable { wipe(ctx) }).get()
  } catch (e: Exception) {
    Log.w(TAG, "wipe: ${e.javaClass.simpleName}")
    false
  }

  // ---- files ----

  private fun checkName(name: String) {
    if (!NAME.matches(name)) throw fail("E_VAULT_NAME", "Use 1 to 100 letters, digits, dots, dashes or underscores")
  }

  private fun dir(ctx: Context): File {
    val d = File(ctx.filesDir, "vault")
    d.mkdirs()
    if (!cleaned) {
      // A write that was cut off (app killed): the entry itself still has its last good version.
      cleaned = true
      listOf(d, File(d, IMAGES)).forEach { p -> p.listFiles()?.filter { it.name.endsWith(TMP) }?.forEach { it.delete() } }
      if (!File(d, COMMIT).exists()) File(d, STAGE).deleteRecursively() // a restore that never got as far as being used
    }
    if (File(d, COMMIT).exists()) finishRestore(d)
    return d
  }

  private fun images(ctx: Context) = File(dir(ctx), IMAGES).apply { mkdirs() }

  /** Deletes an entry and any older copy that was moved aside. */
  private fun remove(f: File) {
    f.parentFile?.listFiles()?.filter { it.name.startsWith(f.name + ASIDE) }?.forEach { it.delete() }
    unreadable.remove(f.path)
    if (!f.delete() && f.exists()) throw fail("E_VAULT_IO", "The entry could not be deleted")
  }

  private fun atomicWrite(f: File, vararg parts: ByteArray) {
    val tmp = File(f.parentFile, f.name + TMP)
    try {
      FileOutputStream(tmp).use { out ->
        parts.forEach { out.write(it) }
        out.fd.sync()
      }
      if (unreadable.contains(f.path) && f.exists()) {
        if (!f.renameTo(File(f.parentFile, f.name + ASIDE + System.currentTimeMillis()))) throw IOException("move aside")
      }
      if (!tmp.renameTo(f)) throw IOException("rename")
      unreadable.remove(f.path)
    } catch (e: IOException) {
      tmp.delete()
      if ((e.cause as? ErrnoException)?.errno == OsConstants.ENOSPC) throw fail("E_VAULT_FULL", "No space left on this phone", e)
      throw fail("E_VAULT_IO", "The entry could not be saved", e)
    }
  }

  // ---- encryption ----

  private fun seal(ctx: Context, f: File, aad: String, plain: ByteArray) {
    var error: Throwable? = null
    val t0 = SystemClock.elapsedRealtime()
    // Twice with the current key (Keystore can fail for a moment), then once with a new one. Old keys are kept.
    for (attempt in 0..2) {
      try {
        val id = currentKey(ctx, fresh = attempt == 2)
        val head = ByteBuffer.allocate(HEAD).put('G'.code.toByte()).put('V'.code.toByte()).put(1).putLong(id).array()
        val c = Cipher.getInstance(TRANSFORM)
        c.init(Cipher.ENCRYPT_MODE, key(id) ?: throw fail("E_VAULT_KEY", "The vault key can't be used"))
        val iv = c.iv
        if (iv.size != IV) throw fail("E_VAULT_KEY", "Unexpected IV size")
        c.updateAAD(head)
        c.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val sealed = c.doFinal(plain)
        atomicWrite(f, head, iv, sealed)
        if (plain.size >= LOG_BYTES) Log.i(TAG, "seal ${plain.size} bytes ${SystemClock.elapsedRealtime() - t0} ms")
        return
      } catch (e: CodedException) {
        if (e.code != "E_VAULT_KEY") throw e
        error = e
      } catch (e: Exception) { // GeneralSecurityException, ProviderException
        error = e
      }
      keys.clear()
    }
    throw fail("E_VAULT_KEY", "The vault key can't be used", error)
  }

  private fun open(f: File, aad: String): ByteArray? {
    if (!f.exists()) return null
    val t0 = SystemClock.elapsedRealtime()
    val raw = try {
      f.readBytes()
    } catch (e: IOException) {
      throw refuse(f, "E_VAULT_IO", "The entry could not be read", e)
    }
    if (raw.size < HEAD + IV + GCM_TAG || raw[0] != 'G'.code.toByte() || raw[1] != 'V'.code.toByte() || raw[2] != 1.toByte()) {
      throw refuse(f, "E_VAULT_CORRUPT", "The entry is damaged", null)
    }
    val id = ByteBuffer.wrap(raw, 3, 8).long
    var error: Throwable? = null
    repeat(2) {
      try {
        val k = key(id) ?: throw refuse(f, "E_VAULT_KEY", "The key of this entry is gone", null)
        val c = Cipher.getInstance(TRANSFORM)
        c.init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(GCM_TAG * 8, raw, HEAD, IV))
        c.updateAAD(raw, 0, HEAD)
        c.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val plain = c.doFinal(raw, HEAD + IV, raw.size - HEAD - IV)
        unreadable.remove(f.path)
        if (plain.size >= LOG_BYTES) Log.i(TAG, "open ${plain.size} bytes ${SystemClock.elapsedRealtime() - t0} ms")
        return plain
      } catch (e: CodedException) {
        throw e
      } catch (e: AEADBadTagException) {
        throw refuse(f, "E_VAULT_CORRUPT", "The entry is damaged", e)
      } catch (e: Exception) {
        error = e
        keys.remove(id)
      }
    }
    throw refuse(f, "E_VAULT_KEY", "The vault key can't be used", error)
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun alias(id: Long) = ALIAS + java.lang.Long.toHexString(id)

  private fun key(id: Long): SecretKey? {
    keys[id]?.let { return it }
    for (attempt in 0..1) {
      val k = try {
        keyStore().getKey(alias(id), null) as? SecretKey
      } catch (e: Exception) {
        Log.w(TAG, "get key: ${e.javaClass.simpleName}")
        null
      }
      if (k != null) {
        keys[id] = k
        return k
      }
      if (attempt == 0) Thread.sleep(60)
    }
    return null
  }

  /**
   * Id of the key to write with. Keystore reports a passing failure the same way as a missing key, so a key is never
   * replaced under its own alias (that would destroy every entry): a new id is made and the old key stays.
   */
  private fun currentKey(ctx: Context, fresh: Boolean): Long {
    val f = File(dir(ctx), KEY_ID)
    if (!fresh) {
      val id = try {
        if (f.exists()) java.lang.Long.parseUnsignedLong(f.readText().trim(), 16) else null
      } catch (e: Exception) {
        null
      }
      if (id != null && key(id) != null) return id
    }
    val id = SecureRandom().nextLong()
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    gen.init(
      KeyGenParameterSpec.Builder(alias(id), KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    keys[id] = gen.generateKey()
    atomicWrite(f, java.lang.Long.toHexString(id).toByteArray(Charsets.US_ASCII))
    return id
  }

  /** Remembers that [f] could not be opened, so the next write keeps the old file (see [atomicWrite]). */
  private fun refuse(f: File, code: String, message: String, cause: Throwable?): CodedException {
    unreadable.add(f.path)
    return fail(code, message, cause)
  }

  private fun fail(code: String, message: String, cause: Throwable? = null): CodedException {
    Log.w(TAG, "$code ${cause?.javaClass?.simpleName ?: ""}")
    return CodedException(code, message, cause)
  }
}
