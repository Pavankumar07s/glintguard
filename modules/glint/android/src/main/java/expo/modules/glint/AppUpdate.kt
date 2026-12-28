package expo.modules.glint

import android.app.Activity
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.os.StatFs
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import androidx.core.content.IntentCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest

/** Shape = TS UpdateOffer: the new version that update.json names. */
class UpdateOfferRecord : Record {
  @Field val versionCode: Double = 0.0
  @Field val minSdk: Double = Double.MAX_VALUE
  @Field val apk: String = ""
  @Field val size: Double = 0.0
  @Field val sha256: String = ""

  internal fun offer() = Offer(versionCode.toLong(), minSdk.toInt(), apk, size.toLong(), sha256)
}

internal data class Offer(val versionCode: Long, val minSdk: Int, val apk: String, val size: Long, val sha256: String)

/**
 * A new version of this app, from its own GitHub releases: the small file that names it, the download, the checks, and the install
 * through a PackageInstaller session. When to do which is decided in src/r3/update/updater.ts.
 *
 * Nothing in update.json is trusted. Whoever could change that file could stop an update, or put wrong words beside a genuine one: the
 * notes are shown once the file has passed the checks here. They can't get anything else installed: an APK must be signed with
 * [RELEASE_CERT], be this app, and be newer. Without a real value there, nothing is even looked for.
 *
 * Files: cache/updates/<sha256>.apk (checked once) and .part (can be carried on). Only one version is kept.
 */
object AppUpdate {
  /**
   * SHA-256 of the owner's release certificate, 64 small hex digits. This is the only place. `tools/release.sh pin` writes it here,
   * and `tools/release.sh make` refuses an APK that has another one inside. Anything else means "not set up": no updates at all.
   */
  private const val RELEASE_CERT = "RELEASE-CERTIFICATE-NOT-SET"

  /** The test app has another name, and never gets updates. */
  private const val PACKAGE = "com.redstring.glintguard"
  private const val NEWS = "https://github.com/Pavankumar07s/glintguard/releases/latest/download/update.json"
  private val APK_ADDRESS =
    Regex("https://github\\.com/Pavankumar07s/glintguard/releases/download/[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*\\.apk")
  private val HOSTS = setOf("github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com")
  private val HEX = Regex("[0-9a-f]{64}")

  private const val TAG = "GLINT_UPDATE"
  /** Set on every request: Android's own would name the phone. */
  private const val UA = "GlintGuard"
  private const val NEWS_MAX = 16 * 1024
  private const val APK_MAX = 300_000_000L
  /** Android copies the APK, and unpacks and compiles parts of it. */
  private const val SPACE_MARGIN = 150_000_000L
  private const val HOPS = 5
  private const val BUF = 128 * 1024
  private val RETRY_MS = longArrayOf(2_000L, 5_000L, 10_000L)

  private const val ACTION = "expo.modules.glint.UPDATE_ANSWER"
  private const val EXTRA_QUIET = "quiet"
  private const val JOB_ID = 7302
  /** "For a while": how long the app must be away before it installs by itself. */
  private const val AWAY_MS = 10 * 60 * 1000L
  private const val PREFS = "glint_update"
  private const val ASKED = "asked"

  internal val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  /** UpdateModule -> onUpdate. Set in OnCreate, cleared in OnDestroy if it is still that module's. */
  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null
  /** Android's question is opened over this one. */
  @Volatile var activity: (() -> Activity?)? = null
  /** The app is in front. False in a process that was started only for [UpdateJob]. */
  @Volatile var inFront = false

  private class Running(val sha: String, val job: Deferred<Unit>)

  private val lock = Any()
  private var running: Running? = null // guarded by lock
  @Volatile private var stopWanted = false
  @Volatile private var http: HttpURLConnection? = null
  @Volatile private var bytes = 0L

  private val installing = Mutex()
  /** The session that was given to Android and has no answer yet. */
  @Volatile private var pending: Int? = null

  // ---- what is there ----

  private fun kind(ctx: Context) = when {
    ctx.packageName != PACKAGE -> "test"
    !HEX.matches(RELEASE_CERT) -> "notSetUp"
    else -> "release"
  }

  private fun installed(ctx: Context): PackageInfo = ctx.packageManager.getPackageInfo(ctx.packageName, 0)

  /** Shape = TS UpdateStatus. */
  fun status(ctx: Context): Map<String, Any?> {
    val me = installed(ctx)
    val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val net = runCatching { cm.getNetworkCapabilities(cm.activeNetwork) }.getOrNull()
    val allowed = allowed(ctx)
    return mapOf(
      "kind" to kind(ctx),
      "package" to ctx.packageName,
      "versionCode" to me.longVersionCode.toDouble(),
      "versionName" to (me.versionName ?: ""),
      "sdk" to Build.VERSION.SDK_INT,
      // VALIDATED: not the sign-in page of a hotel's Wi-Fi
      "online" to (net != null && net.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && net.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)),
      "metered" to metered(ctx),
      "allowed" to allowed,
      // Android 12 and later may install without a question. It can still ask: then it said so, and that is remembered
      "quiet" to (allowed && Build.VERSION.SDK_INT >= 31 && prefs(ctx).getLong(ASKED, -1L) != me.longVersionCode),
      "modelDownload" to (ModelStore.current != null),
      "downloading" to synchronized(lock) { running?.takeIf { it.job.isActive }?.sha },
      "bytes" to bytes.toDouble(),
    )
  }

  private fun metered(ctx: Context) =
    runCatching { (ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).isActiveNetworkMetered }.getOrDefault(true)

  private fun connected(ctx: Context) =
    runCatching { (ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetwork != null }.getOrDefault(true)

  /** "Install unknown apps" for this app. */
  private fun allowed(ctx: Context) = runCatching { ctx.packageManager.canRequestPackageInstalls() }.getOrDefault(false)

  /** Exactly that page of Android's settings, not the list of all apps. */
  fun openSetting(ctx: Context, from: Activity?): Boolean =
    Intents.start(ctx, from, Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", ctx.packageName, null)))

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private fun dir(ctx: Context) = File(ctx.cacheDir, "updates").apply { mkdirs() }
  private fun file(ctx: Context, o: Offer) = File(dir(ctx), "${o.sha256}.apk")
  private fun part(ctx: Context, o: Offer) = File(dir(ctx), "${o.sha256}.part")

  /** How many bytes of it are here; the whole size = it was checked too. */
  internal fun have(ctx: Context, o: Offer): Map<String, Any?> {
    if (!HEX.matches(o.sha256)) return mapOf("ready" to false, "bytes" to 0.0)
    val whole = file(ctx, o).let { it.isFile && it.length() == o.size }
    return mapOf("ready" to whole, "bytes" to (if (whole) o.size else part(ctx, o).length()).toDouble())
  }

  /** Deletes what is left of other versions ([keep] null = of all), and gives up sessions of an earlier run. */
  internal fun tidy(ctx: Context, keep: Offer?) {
    val busy = synchronized(lock) { running?.takeIf { it.job.isActive }?.sha }
    if (installing.isLocked) return
    pending?.let { id -> // Android still has it, unless its answer never came
      if (runCatching { ctx.packageManager.packageInstaller.getSessionInfo(id) }.getOrNull() != null) return
      pending = null
    }
    dir(ctx).listFiles()?.filter { f -> listOfNotNull(keep?.sha256, busy).none { f.name.startsWith("$it.") } }?.forEach { it.delete() }
    dropSessions(ctx)
  }

  private fun dropSessions(ctx: Context) {
    val pi = ctx.packageManager.packageInstaller
    runCatching { pi.mySessions }.getOrDefault(emptyList()).forEach { s -> runCatching { pi.abandonSession(s.sessionId) } }
  }

  // ---- the look ----

  /** What update.json says, unread. Null = there is none (404): no update. */
  suspend fun look(ctx: Context): String? = withContext(Dispatchers.IO) {
    if (kind(ctx) != "release") throw fail("E_UPDATE_OFF", "No updates in this version")
    try {
      val c = connect(NEWS, 0L)
      try {
        val code = c.responseCode
        if (code == 404) return@withContext null
        if (code != 200) throw IOException("HTTP $code")
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        c.inputStream.use { body ->
          while (true) {
            val n = body.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            if (out.size() > NEWS_MAX) throw fail("E_UPDATE_BAD", "update.json is too large")
          }
        }
        out.toString("UTF-8")
      } finally {
        c.disconnect()
      }
    } catch (e: IOException) {
      throw fail("E_UPDATE_NET", "GitHub could not be reached", e)
    }
  }

  /** Follows redirects by hand, so that every step is https and one of [HOSTS]. The caller disconnects. */
  private fun connect(address: String, from: Long): HttpURLConnection {
    var at = URI(address)
    for (hop in 0..HOPS) {
      val ok = at.scheme.equals("https", ignoreCase = true) && at.host?.lowercase() in HOSTS && (at.port == -1 || at.port == 443) && at.rawUserInfo == null
      if (!ok) throw fail("E_UPDATE_BAD", "Not an address of GitHub")
      val c = URL(at.toString()).openConnection() as HttpURLConnection
      try {
        c.instanceFollowRedirects = false
        c.useCaches = false
        c.connectTimeout = 15_000
        c.readTimeout = 30_000
        c.setRequestProperty("User-Agent", UA)
        c.setRequestProperty("Accept-Encoding", "identity")
        if (from > 0) c.setRequestProperty("Range", "bytes=$from-")
        if (c.responseCode !in intArrayOf(301, 302, 303, 307, 308)) return c
        val next = c.getHeaderField("Location") ?: throw IOException("Redirect without an address")
        at = try {
          at.resolve(next)
        } catch (e: IllegalArgumentException) {
          throw IOException("Redirect to a bad address")
        }
      } catch (e: IOException) {
        c.disconnect()
        throw e
      }
      c.disconnect()
    }
    throw IOException("Too many redirects")
  }

  // ---- the download ----

  /** Refuses whatever could not be installed anyway, before a byte of it is downloaded. */
  private fun check(ctx: Context, o: Offer) {
    if (kind(ctx) != "release") throw fail("E_UPDATE_OFF", "No updates in this version")
    if (!APK_ADDRESS.matches(o.apk) || !HEX.matches(o.sha256) || o.size !in 1..APK_MAX) throw fail("E_UPDATE_BAD", "Not a version of this app")
    if (o.versionCode <= installed(ctx).longVersionCode) throw fail("E_UPDATE_OLD", "Not newer than what is installed")
    if (o.minSdk > Build.VERSION.SDK_INT) throw fail("E_UPDATE_SDK", "Needs a newer Android")
  }

  /**
   * Downloads and checks it. Goes on where the last one stopped. One at a time: a second call for the same version waits for the
   * first (after a reload of the pages), another one is refused. [wifiOnly]: stops as soon as the connection may cost money.
   */
  internal suspend fun download(ctx: Context, o: Offer, wifiOnly: Boolean) {
    check(ctx, o)
    val app = ctx.applicationContext
    val job = synchronized(lock) {
      val r = running?.takeIf { it.job.isActive }
      when {
        r == null -> {
          stopWanted = false
          scope.async { fetchAll(app, o, wifiOnly) }.also { running = Running(o.sha256, it) }
        }
        r.sha == o.sha256 && !stopWanted -> r.job
        else -> throw fail("E_UPDATE_BUSY", "A download is running")
      }
    }
    job.await()
  }

  /** What is here stays, and the next download goes on from it. */
  fun stop() {
    val active = synchronized(lock) { (running?.job?.isActive == true).also { if (it) stopWanted = true } }
    if (active) runCatching { http?.disconnect() }
  }

  private class Stopped : Exception("stopped")

  private suspend fun fetchAll(ctx: Context, o: Offer, wifiOnly: Boolean) {
    val whole = file(ctx, o)
    val part = part(ctx, o)
    try {
      tidy(ctx, o)
      if (whole.isFile) {
        inspect(ctx, whole, o)
        return
      }
      if (part.length() > o.size) part.delete()
      bytes = part.length()
      val free = runCatching { StatFs(dir(ctx).path).availableBytes }.getOrDefault(0L)
      if (free < (o.size - bytes) + o.size + SPACE_MARGIN) throw fail("E_UPDATE_SPACE", "Not enough free space")
      emit("downloading", o)
      var attempt = 0
      while (part.length() < o.size) {
        val before = part.length()
        try {
          fetch(ctx, o, part, wifiOnly)
        } catch (e: IOException) {
          goOn(ctx, wifiOnly)
          if (part.length() > before) attempt = 0
          if (attempt >= RETRY_MS.size) throw fail("E_UPDATE_NET", "The download stopped", e)
          val until = SystemClock.elapsedRealtime() + RETRY_MS[attempt++]
          while (SystemClock.elapsedRealtime() < until) {
            delay(100)
            if (stopWanted) throw Stopped()
          }
        }
      }
      emit("checking", o)
      inspect(ctx, part, o)
      if (!part.renameTo(whole)) throw IOException("rename")
    } catch (e: Stopped) {
      throw CodedException("E_UPDATE_STOPPED", "The download was stopped", null)
    } catch (e: CancellationException) {
      throw e
    } catch (e: CodedException) {
      Log.w(TAG, "download: ${e.code}")
      throw e
    } catch (e: Exception) {
      throw fail("E_UPDATE_NET", "The download failed", e)
    } finally {
      http = null
    }
  }

  private fun goOn(ctx: Context, wifiOnly: Boolean) {
    if (stopWanted) throw Stopped()
    // Without any network Android says "metered" too. Then it isn't mobile data: the request fails, and is tried again
    if (wifiOnly && connected(ctx) && metered(ctx)) throw fail("E_UPDATE_WIFI", "The Wi-Fi is gone")
  }

  private suspend fun fetch(ctx: Context, o: Offer, part: File, wifiOnly: Boolean) {
    goOn(ctx, wifiOnly)
    var at = part.length()
    val c = connect(o.apk, at)
    http = c
    try {
      goOn(ctx, wifiOnly)
      val length = c.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
      when (val code = c.responseCode) {
        206 -> if (c.getHeaderField("Content-Range")?.trim() != "bytes $at-${o.size - 1}/${o.size}") {
          part.delete()
          throw IOException("Another part than was asked for")
        }
        200 -> {
          if (length >= 0 && length != o.size) throw fail("E_UPDATE_FILE", "The file has another size")
          at = 0L
        }
        416 -> {
          part.delete()
          throw IOException("HTTP 416")
        }
        408, 429 -> throw IOException("HTTP $code")
        in 400..499 -> throw fail("E_UPDATE_NET", "HTTP $code")
        else -> throw IOException("HTTP $code")
      }
      val buf = ByteArray(BUF)
      var told = 0L
      var asked = SystemClock.elapsedRealtime()
      FileOutputStream(part, at > 0).use { out ->
        c.inputStream.use { body ->
          while (at < o.size) { // never more than was promised, whatever comes
            currentCoroutineContext().ensureActive()
            if (stopWanted) throw Stopped()
            val n = body.read(buf, 0, minOf(BUF.toLong(), o.size - at).toInt())
            if (n < 0) throw IOException("The connection closed")
            out.write(buf, 0, n)
            at += n
            bytes = at
            val now = SystemClock.elapsedRealtime()
            if (now - asked >= 2_000) {
              asked = now
              goOn(ctx, wifiOnly)
            }
            if (now - told >= 300) {
              told = now
              emit("downloading", o)
            }
          }
        }
      }
    } finally {
      c.disconnect()
    }
  }

  // ---- the checks ----

  /** Everything that must be true of the file before it is installed. If anything isn't, the file is deleted and this throws. */
  private suspend fun inspect(ctx: Context, f: File, o: Offer) {
    fun no(code: String, why: String): Nothing {
      f.delete()
      throw fail(code, why)
    }
    if (f.length() != o.size || copy(f, null) != o.sha256) no("E_UPDATE_FILE", "The file is damaged")
    val info = archive(ctx, f) ?: no("E_UPDATE_FILE", "The file is not an app")
    if (info.packageName != ctx.packageName) no("E_UPDATE_PACKAGE", "The file is another app")
    if (info.longVersionCode != o.versionCode || info.longVersionCode <= installed(ctx).longVersionCode) no("E_UPDATE_OLD", "Not the version that was promised, or not newer")
    if ((info.applicationInfo?.minSdkVersion ?: Int.MAX_VALUE) > Build.VERSION.SDK_INT) no("E_UPDATE_SDK", "Needs a newer Android")
    // The one that signed it now. Not signingCertificateHistory: the old key in there is public, anyone can sign with it
    val signer = info.signingInfo?.takeIf { !it.hasMultipleSigners() }?.apkContentsSigners?.singleOrNull()
    if (signer == null || hex(MessageDigest.getInstance("SHA-256").digest(signer.toByteArray())) != RELEASE_CERT) no("E_UPDATE_SIGNER", "Not signed by the maker")
  }

  /**
   * GET_SIGNATURES is there only because Android 10 reads no certificate of a file without it, also when GET_SIGNING_CERTIFICATES
   * is asked for (PackageManager.getPackageArchiveInfo, android10-release). Its own answer, `signatures`, is never used.
   */
  @Suppress("DEPRECATION")
  private fun archive(ctx: Context, f: File): PackageInfo? =
    ctx.packageManager.getPackageArchiveInfo(f.path, PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES)

  /** SHA-256 of the bytes of [f], and of exactly those that went into [out]. */
  private suspend fun copy(f: File, out: java.io.OutputStream?): String {
    val md = MessageDigest.getInstance("SHA-256")
    FileInputStream(f).use { inp ->
      val buf = ByteArray(1 shl 18)
      while (true) {
        currentCoroutineContext().ensureActive()
        val n = inp.read(buf)
        if (n < 0) break
        out?.write(buf, 0, n)
        md.update(buf, 0, n)
      }
    }
    return hex(md.digest())
  }

  private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

  // ---- the install ----

  /**
   * Hands the checked file to Android. Returns when Android has it: what comes of it is told by onUpdate, or the app is closed and
   * replaced. [quiet]: from [UpdateJob], with nobody looking. Then nothing is ever shown, and it gives up when Android wants to ask.
   */
  internal suspend fun install(ctx: Context, o: Offer, quiet: Boolean) = withContext(Dispatchers.IO) {
    installing.withLock {
      check(ctx, o)
      val f = file(ctx, o)
      if (!f.isFile) throw fail("E_UPDATE_GONE", "The file is gone")
      if (!allowed(ctx)) throw fail("E_UPDATE_ALLOW", "Installing is not allowed yet")
      inspect(ctx, f, o)
      val pi = ctx.packageManager.packageInstaller
      pending = null
      dropSessions(ctx)
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      params.setAppPackageName(ctx.packageName)
      params.setSize(o.size)
      params.setInstallReason(PackageManager.INSTALL_REASON_USER)
      if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
      var id = -1
      try {
        id = pi.createSession(params)
        pi.openSession(id).use { s ->
          // The file was checked a moment ago. This makes sure that what Android gets are the same bytes
          val sha = s.openWrite("base.apk", 0, o.size).use { out -> copy(f, out).also { s.fsync(out) } }
          if (sha != o.sha256) {
            f.delete()
            throw fail("E_UPDATE_FILE", "The file is damaged")
          }
          if (quiet && inFront) throw fail("E_UPDATE_BUSY", "The app is in use")
          pending = id
          s.commit(answerTo(ctx, id, quiet))
        }
      } catch (e: Exception) {
        pending = null
        if (id >= 0) runCatching { pi.abandonSession(id) }
        if (e is CodedException || e is CancellationException) throw e
        throw fail(if (e is IOException) "E_UPDATE_SPACE" else "E_UPDATE_INSTALL", "Android did not take the file", e)
      }
    }
  }

  /** Android writes its answer into this intent, so from Android 12 on it must say that it may. It can only reach [UpdateReceiver]. */
  private fun answerTo(ctx: Context, id: Int, quiet: Boolean): IntentSender {
    val to = Intent(ctx, UpdateReceiver::class.java).setAction(ACTION).putExtra(EXTRA_QUIET, quiet)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
    return PendingIntent.getBroadcast(ctx, id, to, flags).intentSender
  }

  internal fun answered(ctx: Context, intent: Intent) {
    if (intent.action != ACTION) return
    val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
    if (id < 0 || id != pending) return // an older one, which was given up
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    Log.i(TAG, "install: $status")
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      val quiet = intent.getBooleanExtra(EXTRA_QUIET, false)
      // This phone asks after all: with this version only when the person is there
      if (quiet) prefs(ctx).edit().putLong(ASKED, installed(ctx).longVersionCode).commit()
      val question = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
      val from = activity?.invoke()
      if (!quiet && inFront && from != null && question != null && Intents.start(ctx, from, question)) {
        told("asking")
      } else {
        giveUp(ctx)
        told("cancelled")
      }
      return
    }
    pending = null
    if (status == PackageInstaller.STATUS_SUCCESS) {
      dir(ctx).deleteRecursively()
      return
    }
    // Android 16 and later: its check of who made the app said no, or could not be done
    val unknownMaker = intent.hasExtra("android.content.pm.extra.DEVELOPER_VERIFICATION_FAILURE_REASON")
    told(
      when {
        unknownMaker || status == PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
        status == PackageInstaller.STATUS_FAILURE_ABORTED -> "cancelled"
        status == PackageInstaller.STATUS_FAILURE_STORAGE -> "space"
        else -> "refused"
      },
    )
  }

  /** Android wants to ask, and nobody is there or the question can't be opened. */
  private fun giveUp(ctx: Context) {
    val id = pending ?: return
    pending = null
    runCatching { ctx.packageManager.packageInstaller.abandonSession(id) }
  }

  // ---- by itself ----

  /** The app was put away with nothing running (updater.ts knows): install when it has been away for a while. */
  internal fun arm(ctx: Context, o: Offer): Boolean {
    if (Build.VERSION.SDK_INT < 31 || kind(ctx) != "release") return false
    val extras = PersistableBundle().apply {
      putLong("versionCode", o.versionCode)
      putInt("minSdk", o.minSdk)
      putString("apk", o.apk)
      putLong("size", o.size)
      putString("sha256", o.sha256)
    }
    val job = JobInfo.Builder(JOB_ID, ComponentName(ctx, UpdateJob::class.java)).setMinimumLatency(AWAY_MS).setRequiresBatteryNotLow(true).setExtras(extras).build()
    return runCatching { jobs(ctx).schedule(job) == JobScheduler.RESULT_SUCCESS }.getOrDefault(false)
  }

  fun cameToFront(ctx: Context) {
    inFront = true
    runCatching { jobs(ctx).cancel(JOB_ID) }
  }

  private fun jobs(ctx: Context) = ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler

  internal suspend fun installAway(ctx: Context, x: PersistableBundle) {
    if (inFront || ModelStore.current != null) return
    install(ctx, Offer(x.getLong("versionCode"), x.getInt("minSdk"), x.getString("apk") ?: "", x.getLong("size"), x.getString("sha256") ?: ""), quiet = true)
  }

  // ---- telling ----

  private fun emit(state: String, o: Offer) {
    runCatching { listener?.invoke(mapOf("state" to state, "bytes" to bytes.toDouble(), "total" to o.size.toDouble())) }
  }

  private fun told(result: String) {
    runCatching { listener?.invoke(mapOf("state" to "install", "result" to result)) }
  }

  private fun fail(code: String, message: String, cause: Throwable? = null) = CodedException(code, message, cause)
}

/** Android's answer to an install. Not exported: only the PendingIntent of [AppUpdate] can reach it. */
class UpdateReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = AppUpdate.answered(context.applicationContext, intent)
}

/** "Install by itself". It is taken back when the app comes to the front. */
class UpdateJob : JobService() {
  private var work: Job? = null

  override fun onStartJob(params: JobParameters): Boolean {
    work = AppUpdate.scope.launch {
      try {
        AppUpdate.installAway(applicationContext, params.extras)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        Log.w("GLINT_UPDATE", "away: ${(e as? CodedException)?.code ?: e.javaClass.simpleName}") // the app says it when it is opened
      } finally {
        jobFinished(params, false)
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    work?.cancel()
    return false
  }
}
