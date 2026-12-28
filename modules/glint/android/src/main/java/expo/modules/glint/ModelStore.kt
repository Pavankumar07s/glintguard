package expo.modules.glint

import android.content.Context
import android.net.ConnectivityManager
import android.os.StatFs
import android.os.SystemClock
import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.security.MessageDigest

/**
 * Model files in app-private, non-backed-up storage plus a resumable, verified downloader
 * (docs/LLM_SPEC.md §2.2-2.4, §3.2; docs/LLM_CRITIQUE.md M7 and minor 4).
 *
 * Layout: noBackupFilesDir/models/<file> (verified), <file>.part (resumable), <file>.sha256 (marker), cache/ (engine cache).
 *
 * Downloads run in the process-wide [scope], not the Expo module scope, so a JS reload neither kills
 * them half-way nor leaves the mutex held by a zombie. Events go to [listener], which the live module sets.
 *
 * Dev sideload: http://127.0.0.1:<port>/<file> (adb reverse) is read through a raw loopback socket, so it
 * works in release builds without any cleartext network-security exception; https everywhere else.
 * Both paths share the same resume, sha256 check and atomic rename.
 */
object ModelStore {
  private const val UA = "GlintGuard/1.0 (Android)"
  private const val SPACE_MARGIN = 300_000_000L
  private const val BUF = 256 * 1024
  private val RETRY_MS = longArrayOf(2_000L, 5_000L, 10_000L)

  val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  /** GlintModule -> onAiDownload. Set in OnCreate, cleared in OnDestroy only if still ours (minor 8). */
  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null

  /** The same for the depth model: its news never reaches the pages about language models. */
  @Volatile var depthListener: ((Map<String, Any?>) -> Unit)? = null

  /** {modelId, bytes, total} while downloading, else null. */
  @Volatile var current: Map<String, Any?>? = null
    private set

  /** Download errors live here, not in LlmEngine.lastError: aiStatus().lastError is the engine's. */
  @Volatile var lastError: String? = null
    private set
  @Volatile var lastErrorCode: String? = null
    private set

  private class Running(val id: String, val job: Deferred<Map<String, Any?>>) {
    /** Set by [cancel]: the job is unwinding and must not be joined by a Resume tap. Guarded by [lock]. */
    var cancelRequested = false
  }

  private val lock = Any()
  private var running: Running? = null
  @Volatile private var cancelled = false
  @Volatile private var http: HttpURLConnection? = null
  @Volatile private var socket: Socket? = null

  private class DownloadCancelled : Exception("cancelled")

  // ---- layout ----

  fun dir(ctx: Context): File = File(ctx.noBackupFilesDir, "models").apply { mkdirs() }
  fun cacheDir(ctx: Context): File = File(dir(ctx), "cache").apply { mkdirs() }
  fun file(ctx: Context, s: ModelSpec): File = File(dir(ctx), s.file)
  private fun part(ctx: Context, s: ModelSpec) = File(dir(ctx), s.file + ".part")
  private fun marker(ctx: Context, s: ModelSpec) = File(dir(ctx), s.file + ".sha256")

  /** Complete and verified once (length + marker); the file is never re-hashed on launch. */
  fun isInstalled(ctx: Context, s: ModelSpec): Boolean {
    val f = file(ctx, s)
    if (!f.isFile || f.length() != s.bytes) return false
    val m = marker(ctx, s)
    return m.isFile && runCatching { m.readText().trim() }.getOrNull() == s.sha256
  }

  fun partialBytes(ctx: Context, s: ModelSpec): Long = part(ctx, s).let { if (it.isFile) it.length() else 0L }

  /** Of the language models. */
  fun storageBytes(ctx: Context): Long =
    dir(ctx).walkBottomUp().filter { it.isFile && !it.name.startsWith(ModelCatalog.depth.file) }.sumOf { it.length() }

  fun freeBytes(ctx: Context): Long = runCatching { StatFs(dir(ctx).path).availableBytes }.getOrDefault(0L)

  fun metered(ctx: Context): Boolean = runCatching {
    (ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).isActiveNetworkMetered
  }.getOrDefault(false)

  /** True when the engine cache already has files for this model (so a load will not write ~model size). */
  fun hasEngineCache(ctx: Context, s: ModelSpec): Boolean {
    val stem = s.file.substringBeforeLast('.')
    return (cacheDir(ctx).listFiles() ?: emptyArray()).any { it.name.startsWith(stem) && it.length() > 0 }
  }

  // ---- status (shape = TS AiStatus) ----

  fun status(ctx: Context): Map<String, Any?> {
    val rec = ModelCatalog.recommendedId(ctx)
    val models = ModelCatalog.all.map { s ->
      mapOf(
        "id" to s.id, "name" to s.name, "maker" to s.maker, "file" to s.file,
        "bytes" to s.bytes.toDouble(), "sha256" to s.sha256, "license" to s.license, "licenseUrl" to s.licenseUrl,
        "fewShot" to s.fewShot, "gpu" to (s.gpu && !LlmEngine.gpuBad(ctx, s.id)), "installed" to isInstalled(ctx, s),
        "partialBytes" to partialBytes(ctx, s).toDouble(), "recommended" to (s.id == rec),
      )
    }
    val supported = LlmEngine.supported
    val anyInstalled = models.any { it["installed"] == true }
    val state = when {
      !supported -> "unsupported"
      !anyInstalled -> "absent"
      else -> LlmEngine.state
    }
    val cur = current?.takeIf { it["modelId"] != ModelCatalog.depth.id }
    return mapOf(
      "supported" to supported,
      "state" to state,
      "modelId" to LlmEngine.modelId,
      "backend" to LlmEngine.backend,
      "models" to models,
      "downloading" to cur?.let { mapOf("modelId" to it["modelId"], "bytes" to it["bytes"], "total" to it["total"]) },
      "freeBytes" to freeBytes(ctx).toDouble(),
      "storageBytes" to storageBytes(ctx).toDouble(),
      "totalRamBytes" to ModelCatalog.totalRam(ctx).toDouble(),
      "metered" to metered(ctx),
      "stuck" to LlmEngine.stuck,
      "lastError" to LlmEngine.lastError,
      "lastErrorCode" to LlmEngine.lastErrorCode,
    )
  }

  // ---- download ----

  /**
   * Starts (or joins) a download and waits for it. A second call for the model already downloading joins it
   * (useful after a JS reload); a call for another model throws E_AI_BUSY. Cancelling the caller (Expo scope)
   * does not stop the download; only [cancel] does. A job that is still unwinding after [cancel] (Resume tapped
   * right after Pause) is never joined: the call waits for it to end, then starts a fresh job.
   */
  suspend fun download(ctx: Context, s: ModelSpec, sourceUrl: String?): Map<String, Any?> {
    val url = checkUrl(sourceUrl ?: s.url)
    while (true) {
      var unwinding: Deferred<Map<String, Any?>>? = null
      val job = synchronized(lock) {
        val r = running
        when {
          r != null && r.job.isActive && r.cancelRequested -> { unwinding = r.job; null }
          r != null && r.job.isActive && r.id == s.id -> r.job
          r != null && r.job.isActive -> throw fail("E_AI_BUSY", "A download is already running")
          else -> {
            cancelled = false
            scope.async { downloadInternal(ctx.applicationContext, s, url) }.also { running = Running(s.id, it) }
          }
        }
      }
      if (job != null) return job.await()
      unwinding?.join() // join() does not rethrow the old job's E_AI_CANCELLED
    }
  }

  /** Stops the running download, of a language model or ([depth]) of the depth model; the .part file stays so the next one resumes. */
  fun cancel(depth: Boolean = false) {
    val r = synchronized(lock) {
      running?.also {
        if (it.job.isActive && (it.id == ModelCatalog.depth.id) != depth) return
        if (it.job.isActive) it.cancelRequested = true
      }
    }
    if (current == null && r?.job?.isActive != true) return
    cancelled = true
    LlmEngine.log("download.cancel")
    runCatching { http?.disconnect() }
    runCatching { socket?.close() }
  }

  /** Deletes the model file, .part, marker and the engine cache. Unloads the engine if it holds this model. */
  suspend fun delete(ctx: Context, s: ModelSpec): Boolean {
    val r = synchronized(lock) { running }
    if (r != null && r.job.isActive && r.id == s.id) {
      cancel(s.id == ModelCatalog.depth.id)
      withTimeoutOrNull(5_000L) { r.job.join() }
    }
    LlmEngine.unloadIf(s.id, "delete")
    file(ctx, s).delete()
    part(ctx, s).delete()
    marker(ctx, s).delete()
    File(dir(ctx), s.file + ".sha256.tmp").delete()
    // Only this model's engine cache (same stem rule as hasEngineCache): another model may be loaded right now.
    val stem = s.file.substringBeforeLast('.')
    cacheDir(ctx).listFiles()?.filter { it.name.startsWith(stem) }?.forEach { it.deleteRecursively() }
    // No model left: drop anything else in the cache too (files the stem rule does not match would leak).
    if (ModelCatalog.all.none { isInstalled(ctx, it) }) cacheDir(ctx).deleteRecursively()
    LlmEngine.log("model.delete", "model" to s.id)
    return true
  }

  private fun checkUrl(u: String): String {
    val url = runCatching { URL(u) }.getOrNull() ?: throw fail("E_AI_URL", "Bad URL")
    val ok = url.protocol == "https" || (url.protocol == "http" && url.host == "127.0.0.1")
    if (!ok) throw fail("E_AI_URL", "Only https or http://127.0.0.1 are allowed")
    return u
  }

  private fun fail(code: String, msg: String, cause: Throwable? = null): CodedException {
    lastErrorCode = code
    lastError = msg
    return CodedException(code, msg, cause)
  }

  private fun emit(s: ModelSpec, state: String, bytes: Long, extra: Map<String, Any?> = emptyMap()) {
    val m = mapOf("modelId" to s.id, "state" to state, "bytes" to bytes.toDouble(), "total" to s.bytes.toDouble()) + extra
    runCatching { (if (s.id == ModelCatalog.depth.id) depthListener else listener)?.invoke(m) }
  }

  private suspend fun downloadInternal(ctx: Context, s: ModelSpec, url: String): Map<String, Any?> {
    val final = file(ctx, s)
    if (isInstalled(ctx, s)) return done(final, s)
    val part = part(ctx, s)
    val dev = url.startsWith("http://")
    val t0 = SystemClock.elapsedRealtime()
    var partLen = if (part.isFile) part.length() else 0L
    if (partLen > s.bytes) { part.delete(); partLen = 0L }
    current = mapOf("modelId" to s.id, "bytes" to partLen.toDouble(), "total" to s.bytes.toDouble())
    LlmEngine.log("download.start", "model" to s.id, "source" to (if (dev) "dev" else "hf"), "resume" to partLen,
      "total" to s.bytes, "metered" to metered(ctx))
    try {
      // A full-size file without its marker (older builds wrote the marker after the rename): hash it once.
      if (final.isFile && final.length() == s.bytes) {
        emit(s, "verifying", s.bytes)
        if (hashFile(final).digest().joinToString("") { "%02x".format(it) } == s.sha256) {
          writeMarker(ctx, s)
          LlmEngine.log("download.done", "model" to s.id, "bytes" to s.bytes, "ms" to 0, "sha" to "ok", "source" to "recovered")
          emit(s, "done", s.bytes)
          return done(final, s)
        }
        final.delete()
      }
      val free = freeBytes(ctx)
      val need = (s.bytes - partLen) + SPACE_MARGIN
      if (free < need) {
        val mb = (need - free + 999_999) / 1_000_000
        throw fail("E_AI_NO_SPACE", "Not enough free space: need about $mb MB more")
      }
      emit(s, "downloading", partLen)

      var md = hashFile(part)
      // Counts consecutive failures that wrote nothing; an attempt that moved the .part forward resets it.
      var attempt = 0
      while (true) {
        val before = if (part.isFile) part.length() else 0L
        try {
          fetch(s, url, part, md)
          break
        } catch (e: IOException) {
          if (cancelled) throw DownloadCancelled()
          if ((if (part.isFile) part.length() else 0L) > before) attempt = 0
          if (attempt >= RETRY_MS.size) throw fail("E_AI_DOWNLOAD", "Download stopped: ${e.message ?: e.javaClass.simpleName}", e)
          LlmEngine.log("download.retry", "model" to s.id, "attempt" to attempt + 1, "error" to (e.message ?: e.javaClass.simpleName))
          val until = SystemClock.elapsedRealtime() + RETRY_MS[attempt++]
          while (!cancelled && SystemClock.elapsedRealtime() < until) delay(100)
          if (cancelled) throw DownloadCancelled()
          // The .part file and the running hash may have diverged mid-buffer: re-hash what is on disk.
          md = hashFile(part)
        }
      }

      emit(s, "verifying", part.length())
      val len = part.length()
      if (len != s.bytes) {
        part.delete()
        throw fail("E_AI_DOWNLOAD", "Size mismatch: $len of ${s.bytes} bytes")
      }
      val hex = md.digest().joinToString("") { "%02x".format(it) }
      if (hex != s.sha256) {
        part.delete()
        LlmEngine.log("download.error", "model" to s.id, "code" to "E_AI_CHECKSUM", "sha" to hex)
        throw fail("E_AI_CHECKSUM", "The download was damaged and was removed")
      }
      // Marker first, then the atomic rename: a crash in between leaves a complete .part that resumes as "verify only".
      final.delete()
      writeMarker(ctx, s)
      if (!part.renameTo(final)) throw fail("E_AI_DOWNLOAD", "Could not move the finished file into place")
      val ms = SystemClock.elapsedRealtime() - t0
      LlmEngine.log("download.done", "model" to s.id, "bytes" to s.bytes, "ms" to ms, "sha" to "ok", "source" to (if (dev) "dev" else "hf"))
      emit(s, "done", s.bytes)
      return done(final, s)
    } catch (e: DownloadCancelled) {
      val b = partialBytes(ctx, s)
      LlmEngine.log("download.paused", "model" to s.id, "bytes" to b)
      emit(s, "paused", b)
      throw CodedException("E_AI_CANCELLED", "Download paused", null)
    } catch (e: CodedException) {
      LlmEngine.log("download.error", "model" to s.id, "code" to e.code, "error" to e.message)
      emit(s, "error", partialBytes(ctx, s), mapOf("code" to e.code, "error" to e.message))
      throw e
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      val ce = fail("E_AI_DOWNLOAD", "Download failed: ${e.message ?: e.javaClass.simpleName}", e)
      LlmEngine.log("download.error", "model" to s.id, "code" to ce.code, "error" to ce.message)
      emit(s, "error", partialBytes(ctx, s), mapOf("code" to ce.code, "error" to ce.message))
      throw ce
    } finally {
      current = null
      http = null
      socket = null
      cancelled = false
    }
  }

  private fun done(final: File, s: ModelSpec): Map<String, Any?> {
    lastError = null
    lastErrorCode = null
    return mapOf("path" to final.path, "bytes" to s.bytes.toDouble())
  }

  /** Writes the sha256 marker atomically (temp file + rename). */
  private fun writeMarker(ctx: Context, s: ModelSpec) {
    val tmp = File(dir(ctx), s.file + ".sha256.tmp")
    tmp.writeText(s.sha256)
    val m = marker(ctx, s)
    if (!tmp.renameTo(m)) { m.delete(); if (!tmp.renameTo(m)) throw IOException("Could not write ${m.name}") }
  }

  /** SHA-256 of what is already on disk (resume), in 1 MB chunks. */
  private suspend fun hashFile(f: File): MessageDigest {
    val md = MessageDigest.getInstance("SHA-256")
    if (!f.isFile) return md
    FileInputStream(f).use { inp ->
      val buf = ByteArray(1 shl 20)
      while (true) {
        currentCoroutineContext().ensureActive()
        if (cancelled) throw DownloadCancelled()
        val n = inp.read(buf)
        if (n < 0) break
        md.update(buf, 0, n)
      }
    }
    return md
  }

  /** One HTTP attempt from the current .part length. Throws IOException for retryable failures. */
  private suspend fun fetch(s: ModelSpec, url: String, part: File, md: MessageDigest) {
    val partLen = if (part.isFile) part.length() else 0L
    if (partLen == s.bytes) return // already complete; verify
    if (url.startsWith("http://")) return fetchLoopback(s, URL(url), part, md, partLen)

    var u = URL(url)
    var hops = 0
    while (true) {
      val c = u.openConnection() as HttpURLConnection
      http = c
      if (cancelled) { c.disconnect(); throw DownloadCancelled() }
      c.instanceFollowRedirects = false
      c.connectTimeout = 15_000
      c.readTimeout = 30_000
      c.setRequestProperty("User-Agent", UA)
      c.setRequestProperty("Accept-Encoding", "identity")
      if (partLen > 0) c.setRequestProperty("Range", "bytes=$partLen-")
      try {
        val code = c.responseCode
        if (code in intArrayOf(301, 302, 303, 307, 308)) {
          val loc = c.getHeaderField("Location") ?: throw IOException("Redirect without Location")
          val next = URL(u, loc)
          if (next.protocol != "https") throw fail("E_AI_URL", "Redirect to a non-https URL")
          if (++hops > 5) throw IOException("Too many redirects")
          u = next // never persisted: the signed CDN URL expires after about an hour
          continue
        }
        val contentLength = c.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
        val append = handleStatus(s, part, md, partLen, code, c.getHeaderField("Content-Range"), contentLength) ?: return
        c.inputStream.use { body -> stream(s, body, part, md, append, contentLength) }
        return
      } finally {
        c.disconnect()
      }
    }
  }

  /**
   * Dev sideload over adb reverse: a minimal HTTP/1.1 GET on a raw socket to 127.0.0.1, so release builds
   * (cleartext disabled by policy for HttpURLConnection) can use it too. No redirects, no chunked bodies.
   */
  private suspend fun fetchLoopback(s: ModelSpec, u: URL, part: File, md: MessageDigest, partLen: Long) {
    val port = if (u.port > 0) u.port else 80
    val sock = Socket()
    socket = sock
    try {
      if (cancelled) throw DownloadCancelled()
      sock.connect(InetSocketAddress("127.0.0.1", port), 15_000)
      sock.soTimeout = 30_000
      val path = u.file.ifEmpty { "/" }
      val req = buildString {
        append("GET ").append(path).append(" HTTP/1.1\r\n")
        append("Host: 127.0.0.1:").append(port).append("\r\n")
        append("User-Agent: ").append(UA).append("\r\n")
        append("Accept-Encoding: identity\r\n")
        append("Connection: close\r\n")
        if (partLen > 0) append("Range: bytes=").append(partLen).append("-\r\n")
        append("\r\n")
      }
      sock.getOutputStream().apply { write(req.toByteArray(Charsets.US_ASCII)); flush() }
      val inp = BufferedInputStream(sock.getInputStream(), 64 * 1024)
      val statusLine = readLine(inp) ?: throw IOException("No response from 127.0.0.1:$port")
      val code = statusLine.split(' ').getOrNull(1)?.toIntOrNull() ?: throw IOException("Bad status line")
      val headers = HashMap<String, String>()
      while (true) {
        val line = readLine(inp) ?: throw IOException("Truncated headers")
        if (line.isEmpty()) break
        val i = line.indexOf(':')
        if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
      }
      if (headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true) {
        throw fail("E_AI_DOWNLOAD", "The laptop server sent a chunked body; use python3 -m http.server")
      }
      val contentLength = headers["content-length"]?.toLongOrNull() ?: -1L
      val append = handleStatus(s, part, md, partLen, code, headers["content-range"], contentLength) ?: return
      stream(s, inp, part, md, append, contentLength)
    } finally {
      runCatching { sock.close() }
    }
  }

  private fun readLine(inp: InputStream): String? {
    val sb = StringBuilder()
    while (true) {
      val b = inp.read()
      if (b < 0) return if (sb.isEmpty()) null else sb.toString()
      if (b == '\n'.code) return sb.toString().trimEnd('\r')
      if (sb.length > 8192) throw IOException("Header line too long")
      sb.append(b.toChar())
    }
  }

  /**
   * Decides how to write the body. Returns true to append, false to restart from byte 0, or null when there is
   * nothing to read (already complete).
   */
  private fun handleStatus(
    s: ModelSpec, part: File, md: MessageDigest, partLen: Long, code: Int, contentRange: String?, contentLength: Long,
  ): Boolean? = when (code) {
    206 -> {
      val start = contentRange?.let { Regex("""bytes\s+(\d+)-""").find(it)?.groupValues?.get(1)?.toLongOrNull() }
      if (start != partLen) {
        // The server resumed from somewhere else: start over rather than corrupt the file.
        part.delete(); md.reset()
        throw IOException("Content-Range start $start != $partLen")
      }
      if (contentLength >= 0 && contentLength != s.bytes - partLen) throw IOException("Content-Length $contentLength != ${s.bytes - partLen}")
      true
    }
    200 -> {
      // The server ignored Range (python http.server does): restart from 0.
      if (contentLength >= 0 && contentLength != s.bytes) {
        throw fail("E_AI_DOWNLOAD", "The server file is $contentLength bytes, expected ${s.bytes}")
      }
      md.reset()
      RandomAccessFile(part, "rw").use { it.setLength(0) }
      false
    }
    416 -> {
      if (partLen == s.bytes) null
      else { part.delete(); md.reset(); throw IOException("HTTP 416") }
    }
    408, 425, 429 -> throw IOException("HTTP $code")
    in 400..499 -> throw fail("E_AI_DOWNLOAD", "HTTP $code")
    else -> throw IOException("HTTP $code")
  }

  private suspend fun stream(s: ModelSpec, body: InputStream, part: File, md: MessageDigest, append: Boolean, contentLength: Long) {
    val buf = ByteArray(BUF)
    var written = if (append && part.isFile) part.length() else 0L
    val expectedEnd = if (contentLength >= 0) written + contentLength else s.bytes
    var lastEmit = 0L
    BufferedOutputStream(FileOutputStream(part, append), 1 shl 20).use { out ->
      while (written < expectedEnd) {
        currentCoroutineContext().ensureActive()
        if (cancelled) throw DownloadCancelled()
        val n = try {
          body.read(buf, 0, minOf(BUF.toLong(), expectedEnd - written).toInt())
        } catch (e: IOException) {
          if (cancelled) throw DownloadCancelled()
          throw e
        }
        if (n < 0) break
        out.write(buf, 0, n)
        md.update(buf, 0, n)
        written += n
        val now = SystemClock.elapsedRealtime()
        if (now - lastEmit >= 250) {
          lastEmit = now
          current = mapOf("modelId" to s.id, "bytes" to written.toDouble(), "total" to s.bytes.toDouble())
          emit(s, "downloading", written)
        }
      }
    }
    if (cancelled) throw DownloadCancelled()
    current = mapOf("modelId" to s.id, "bytes" to written.toDouble(), "total" to s.bytes.toDouble())
    if (written < expectedEnd) throw IOException("Connection closed at $written of $expectedEnd bytes")
  }
}
