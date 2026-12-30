package expo.modules.glint

import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class ScanOptionsRecord : Record {
  @Field val views: Int = 5
  @Field val stepDeg: Double = 4.0
  @Field val runLength: Int = 4
  @Field val dropFirst: Int = 1
  @Field val evBias: Double = -1.0
  @Field val maxSeconds: Double = 20.0
  @Field val stableRadPerSec: Double = 0.15
  @Field val export: Boolean = true
  @Field val diagnostic: Boolean = false
  @Field val zoomRatio: Double = 1.0
  @Field val room: Boolean = false
  @Field val sensitivity: String = "standard"
  @Field val picture: Boolean = false
  @Field val floor: Boolean = false

  fun toOptions() = GlintCamera.ScanOptions(
    views = views, stepDeg = stepDeg, runLength = runLength, dropFirst = dropFirst,
    evBias = evBias, maxSeconds = maxSeconds, stableRadPerSec = stableRadPerSec,
    export = export, diagnostic = diagnostic, zoomRatio = zoomRatio.toFloat(),
    room = room, sensitivity = sensitivity, picture = picture, floor = floor,
  )
}

/** GlintCameraView.findScene */
class FindSceneRecord : Record {
  @Field val pictureId: String = ""
  @Field val bearing: Double = Double.NaN
  @Field val elevation: Double = Double.NaN

  /** Null = nothing to look for. */
  internal fun toScene() = if (pictureId.isEmpty() || !bearing.isFinite() || !elevation.isFinite()) null
  else SceneLock.Scene(pictureId, bearing, elevation.coerceIn(-90.0, 90.0))
}

/** docs/DARK_TRIGGER.md §5 DarkOptions */
class DarkOptionsRecord : Record {
  @Field val stimulus: String = "torch"
  @Field val exposureNs: Double = 20_000_000.0
  @Field val iso: Int = 800
  @Field val afLock: Boolean = true

  fun toOptions() = GlintCamera.DarkOptions(stimulus = stimulus, exposureNs = exposureNs.toLong(), iso = iso, afLock = afLock)
}

/** docs/TWO_LIGHT.md §5 TwoLightOptions */
class TwoLightOptionsRecord : Record {
  @Field val targetCycles: Int = 4
  @Field val maxCycles: Int = 6
  @Field val countdownMs: Int = 3000
  @Field val litMs: Int = 300
  @Field val darkMs: Int = 233
  @Field val evBias: Double = -1.0
  @Field val halfWidthMm: Double = 25.0
  @Field val depthMm: Double = 12.0
  @Field val keepOutMm: Double = 4.0
  @Field val export: Boolean = false
  @Field val diagnostic: Boolean = false

  fun toOptions() = GlintCamera.TwoLightOptions(
    targetCycles = targetCycles, maxCycles = maxCycles, countdownMs = countdownMs, litMs = litMs, darkMs = darkMs,
    evBias = evBias, halfWidthMm = halfWidthMm, depthMm = depthMm, keepOutMm = keepOutMm, export = export, diagnostic = diagnostic,
  )
}

class AnalyzeOptionsRecord : Record {
  /** "low" | "standard" | "high": how readily a spot becomes "look closer". */
  @Field val sensitivity: String = "standard"

  fun toParams(): GlintPipeline.Params = when (sensitivity) {
    "low" -> GlintPipeline.Params(bandLook = 0.78, minPeakLook = 110.0)
    "high" -> GlintPipeline.Params(bandLook = 0.62, minPeakLook = 70.0)
    else -> GlintPipeline.Params()
  }
}

/** docs/LLM_SPEC.md §3.5: one on-device LLM request (shape = TS AiGenerateRequest). */
class AiGenerateRecord : Record {
  @Field val requestId: String = ""
  @Field val modelId: String = ""
  @Field val preferGpu: Boolean = false
  @Field val system: String = ""
  @Field val examples: List<String> = emptyList() // [user, model, user, model, ...]
  @Field val prompt: String = ""
  @Field val maxTokens: Int = 160
  @Field val temperature: Double = 0.3
  @Field val topK: Int = 20
  @Field val topP: Double = 0.9
  @Field val seed: Int = 7
  @Field val repetitionPenalty: Double = 1.05
  @Field val firstTokenTimeoutMs: Int = 20000
  @Field val totalTimeoutMs: Int = 45000

  fun toRequest() = GenRequest(
    requestId, modelId, preferGpu, system, examples, prompt, maxTokens, temperature,
    topK, topP, seed, repetitionPenalty, firstTokenTimeoutMs.toLong(), totalTimeoutMs.toLong(),
  )
}

/** Dev: how roomRebuild goes about it (RoomRebuild.kt; shape = TS RoomRebuildOptions). */
class RoomRebuildRecord : Record {
  @Field val depth: Boolean = true
  @Field val store: Boolean = true
  @Field val debug: Boolean = false
  @Field val ignoreHeat: Boolean = true
  @Field val limitMs: Double = DepthModel.LIMIT_MS.toDouble() // as a real scan
  @Field val views: Int = 0
  @Field val cpu: Boolean = false
  @Field val fp32: Boolean = false
  @Field val eye: Double = 1.5

  internal fun toOptions() = RoomRebuild.Options(depth, store, debug, ignoreHeat, limitMs.toLong(), views, cpu, fp32, eye)
}

/** What restoreBackup does with the backup that is open (shape = TS RestoreOptions). */
class RestoreRecord : Record {
  @Field val mode: String = "merge"
  @Field val prefer: String = "phone"
  @Field val skip: List<String> = emptyList()
  @Field val write: Map<String, String> = emptyMap()
}

private const val DARK_WINDOW_OWNER = "darkWindow"

class GlintModule : Module() {
  // Process-wide AI singletons outlive this module (JS reload): only clear a listener if it is still ours (minor 8).
  private val aiStateListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onAiState", it) }
  private val aiDownloadListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onAiDownload", it) }
  private val depthDownloadListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onDepthDownload", it) }
  private val roomShapeListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onRoomShape", it) }
  // Last "active" prop per camera view, so the LLM reacts only to false -> true transitions (minor 9).
  private val cameraActive = java.util.WeakHashMap<GlintView, Boolean>()

  // Round 3 services (docs/ROUND3.md). Both hold system resources: released in OnDestroy.
  private var fxPlayer: Fx? = null
  private var deviceWatch: DeviceWatch? = null
  // FLAG_SECURE belongs to the window, and a recreated activity starts without it: put back when we return to the front.
  @Volatile private var secure = false

  // Round 3 native services: speech, files, the paused scan
  private var speechIn: SpeechIn? = null // main thread
  @Volatile private var newFile: AppContextActivityResultLauncher<NewFile, Uri?>? = null
  @Volatile private var oldFile: AppContextActivityResultLauncher<NewFile, Uri?>? = null
  private val noticeListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onScanNotice", it) }
  private val onBackup: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onBackup", it) }

  private fun fx(): Fx = synchronized(this) { fxPlayer ?: Fx(context).also { fxPlayer = it } }

  private var orient: OrientationTracker? = null
  private var lastOrientEvent = 0L
  private val prefs
    get() = context.getSharedPreferences("glintguard", android.content.Context.MODE_PRIVATE)

  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun onMain(block: () -> Unit) {
    android.os.Handler(android.os.Looper.getMainLooper()).post(block)
  }

  override fun definition() = ModuleDefinition {
    Name("Glint")

    Events(
      "onNetProgress", "onOrientation", "onAiState", "onAiToken", "onAiDownload", "onDeviceState",
      "onSpeech", "onBackup", "onScanNotice", "onDepthDownload", "onRoomShape",
    )

    RegisterActivityContracts {
      newFile = registerForActivityResult(CreateFileContract())
      oldFile = registerForActivityResult(OpenFileContract())
    }

    // ---- On-device LLM explanations (docs/LLM_SPEC.md §3.5 + docs/LLM_CRITIQUE.md). Errors: CodedException E_AI_*. ----
    OnCreate {
      LlmEngine.listener = aiStateListener
      ModelStore.listener = aiDownloadListener
      ModelStore.depthListener = depthDownloadListener
      RoomLater.listener = roomShapeListener
      RoomFloor.listener = roomShapeListener
      runCatching { RoomFloor.wake(context) } // rooms whose photos still wait (LapKeep.kt)
      ScanNotice.listener = noticeListener
      runCatching { fx() } // decode the sounds before the first button press
      runCatching { ShareFiles.sweep(context) }
    }
    OnDestroy {
      val ours = LlmEngine.listener === aiStateListener
      if (ours) LlmEngine.listener = null
      if (ModelStore.listener === aiDownloadListener) ModelStore.listener = null
      if (ModelStore.depthListener === depthDownloadListener) ModelStore.depthListener = null
      if (RoomLater.listener === roomShapeListener) { RoomLater.listener = null; RoomLater.drop() }
      if (RoomFloor.listener === roomShapeListener) { RoomFloor.listener = null; RoomFloor.drop() }
      // A newer module (JS reload) may already be using the engine: only unload if nobody took over.
      if (ours) LlmEngine.unloadAsync("destroy")
      synchronized(this@GlintModule) { fxPlayer?.release(); fxPlayer = null }
      deviceWatch?.stop()
      deviceWatch = null
      orient?.let { it.stop(); it.listener = null }
      orient = null
      if (ScanNotice.listener === noticeListener) ScanNotice.listener = null
      Backup.cancel()
      onMain {
        speechIn?.cancel()
        speechIn = null
        AppLock.cancel()
      }
      // A light test cut off by a JS reload must not leave the window dimmed.
      appContext.currentActivity?.let { act -> act.runOnUiThread { WindowLight.release(act, DARK_WINDOW_OWNER) } }
    }
    // Downloads keep running; the engine unloads 10 s after the activity pauses unless it comes back (M13).
    OnActivityEntersBackground {
      LlmEngine.onBackground()
      onMain { speechIn?.background() } // the microphone is never on behind another app
      // Home / app switcher: stop the light tests natively and give the window back, even if JS is already suspended
      appContext.currentActivity?.runOnUiThread {
        cameraActive.keys.toList().forEach { it.cancelTwoLight(); it.darkBackground(); it.setPaused(true) }
        WindowLight.release(appContext.currentActivity, DARK_WINDOW_OWNER)
      }
    }
    OnActivityEntersForeground {
      LlmEngine.onForeground()
      runCatching { RoomFloor.wake(context) }
      if (secure) Intents.secure(appContext.currentActivity, true)
      appContext.currentActivity?.runOnUiThread { cameraActive.keys.toList().forEach { it.setPaused(false) } }
    }

    Function("aiStatus") { ModelStore.status(context) }
    // sourceUrl null = pinned Hugging Face URL; http://127.0.0.1:<port>/<file> = dev sideload over adb reverse
    // (works in release builds too; the UI only offers it in the Developer section). Same sha256 check.
    AsyncFunction("aiDownload") Coroutine { modelId: String, sourceUrl: String? ->
      ModelStore.download(context, ModelCatalog.get(modelId), sourceUrl)
    }
    Function("aiCancelDownload") { ModelStore.cancel() }
    AsyncFunction("aiDelete") Coroutine { modelId: String -> ModelStore.delete(context, ModelCatalog.get(modelId)) }
    AsyncFunction("aiLoad") Coroutine { modelId: String, preferGpu: Boolean ->
      val ms = LlmEngine.ensureLoaded(context, ModelCatalog.get(modelId), preferGpu)
      mapOf("backend" to LlmEngine.backend, "loadMs" to ms.toDouble())
    }
    AsyncFunction("aiGenerate") Coroutine { req: AiGenerateRecord ->
      val id = req.requestId
      LlmEngine.generate(context, ModelCatalog.get(req.modelId), req.toRequest()) { text, n ->
        this@GlintModule.sendEvent("onAiToken", mapOf("requestId" to id, "text" to text, "tokens" to n))
      }
    }
    // null = whatever is running; also cancels a request that is still queued or loading.
    Function("aiCancel") { requestId: String? -> LlmEngine.cancel(requestId) }
    AsyncFunction("aiUnload") Coroutine { reason: String -> LlmEngine.unload(reason) }
    Function("aiBudget") { DeviceBudget.read(context) }
    Function("aiTrace") { step: String, data: String -> android.util.Log.i(LlmEngine.TAG, "step=$step $data"); Unit }

    // ---- The depth model: the real shape of a room (docs/ROOM3D.md, DepthModel.kt). Errors as for aiDownload.
    Function("depthStatus") { DepthModel.status(context) + ("pending" to RoomFloor.pending) }
    // sourceUrl as in aiDownload; progress: onDepthDownload
    AsyncFunction("downloadDepth") Coroutine { sourceUrl: String? ->
      val done = ModelStore.download(context, ModelCatalog.depth, sourceUrl)
      DepthModel.forgive(context) // a new file, a new chance
      done
    }
    Function("cancelDepthDownload") { ModelStore.cancel(depth = true) }
    AsyncFunction("deleteDepth") Coroutine { -> ModelStore.delete(context, ModelCatalog.depth) }

    // ---- Lights-off test (docs/DARK_TRIGGER.md §4.2, §5)
    Function("clockMs") { android.os.SystemClock.elapsedRealtimeNanos() / 1e6 }
    // Torch mode only (0.1 + keep on); screen mode's window is owned by ScreenLight. Both go through WindowLight.
    Function("darkWindow") { brightness: Double?, keepOn: Boolean ->
      val act = appContext.currentActivity
      act?.runOnUiThread {
        if (brightness == null && !keepOn) WindowLight.release(act, DARK_WINDOW_OWNER)
        else WindowLight.acquire(act, DARK_WINDOW_OWNER,
          WindowLight.Want(brightness?.toFloat()?.coerceIn(0f, 1f), keepOn, fullScreen = false))
      }
      Unit
    }
    Function("darkLog") { line: String ->
      if (line.length <= 3500) android.util.Log.i(DARK_TAG, line)
      else line.chunked(3500).forEachIndexed { i, p -> android.util.Log.i(DARK_TAG, "part ${i + 1} $p") }
      Unit
    }
    // P1 dev trace (only written when "Save scans on this phone" is on; JS decides)
    Function("writeDarkTrace") { name: String, json: String ->
      val dir = java.io.File(context.getExternalFilesDir(null), "dark").apply { mkdirs() }
      val safe = name.replace(Regex("[^A-Za-z0-9_.-]"), "_").let { if (it.endsWith(".json")) it else "$it.json" }
      val f = java.io.File(dir, safe)
      f.writeText(json)
      f.absolutePath
    }

    // ---- two-light lens test (docs/TWO_LIGHT.md §4); review 25: lines never carry data URIs, long JSON is split
    Function("twoLightTrace") { data: String -> GlintCamera.twoLightLog("decide", data); Unit }

    // Live camera direction for the "find it" screen (absolute bearing, so it matches room scans).
    Function("startOrientation") {
      val o = orient ?: OrientationTracker(context).also { orient = it }
      o.listener = { b, el ->
        val now = System.currentTimeMillis()
        if (now - lastOrientEvent > 50) {
          lastOrientEvent = now
          val r = o.matrix
          this@GlintModule.sendEvent("onOrientation", mapOf(
            "bearing" to b, "elevation" to el,
            "matrix" to (r?.map { it.toDouble() } ?: emptyList<Double>()),
          ))
        }
      }
      o.start()
      mapOf("available" to o.available, "absolute" to o.absolute, "epoch" to o.epoch)
    }
    Function("stopOrientation") { orient?.stop(); Unit }
    Function("orientationEpoch") { OrientationHub.current }

    // Local-network camera check (ONVIF, SSDP, port sweep, RTSP/HTTP probes). Blocks ~15 s on a background queue.
    AsyncFunction("scanNetwork") {
      NetScanner.scan(context) { p -> this@GlintModule.sendEvent("onNetProgress", p.filterValues { it != null }.mapValues { it.value!! }) }
    }

    Function("cancelNetworkScan") { NetScanner.cancel() }

    // JSON-able description of every camera + sensor GlintGuard cares about.
    AsyncFunction("probeCameras") {
      CameraProbe.probe(context)
    }

    // Runs the on-device vision pipeline on a finished scan (background thread).
    AsyncFunction("analyzeScan") { id: String, options: AnalyzeOptionsRecord ->
      val scan = ScanStore.get(id) ?: throw CodedException("E_NO_SCAN", "Scan $id is no longer in memory", null)
      if (scan.views.isEmpty()) throw CodedException("E_EMPTY_SCAN", "Scan $id has no views", null)
      val analysis = GlintPipeline.analyze(scan, options.toParams())
      GlintPipeline.toJs(scan, analysis)
    }

    // Dev/parity: analyse an exported scan folder on disk (e.g. pushed from tools/).
    AsyncFunction("analyzeFolder") { path: String ->
      val scan = ScanStore.load(java.io.File(path))
      val a = GlintPipeline.analyze(scan)
      val js = GlintPipeline.toJs(scan, a)
      ScanStore.drop(scan.id)
      // drop the heavy images for this call; parity only needs positions/scores
      js.filterKeys { it != "overview" && it != "overviewUnlit" } + mapOf(
        "spots" to (js["spots"] as List<*>).map { (it as Map<*, *>).filterKeys { k -> k != "cropLit" && k != "cropUnlit" } },
      )
    }

    // Dev: ground-truth label for an exported scan (lens points in view-0 pixels), saved beside it.
    Function("writeLabel") { scanId: String, json: String ->
      val dir = java.io.File(context.getExternalFilesDir(null), "scans/$scanId")
      dir.mkdirs()
      java.io.File(dir, "label.json").writeText(json)
      true
    }

    // Dev/parity: names of scan folders pushed to files/synth.
    Function("listSynth") {
      (java.io.File(context.getExternalFilesDir(null), "synth").listFiles() ?: emptyArray())
        .filter { it.isDirectory }.map { it.name }.sorted()
    }

    // Dev/QA: names of exported scans on this phone (files/scans/<id>/meta.json).
    Function("listSavedScans") {
      (java.io.File(context.getExternalFilesDir(null), "scans").listFiles() ?: emptyArray())
        .filter { java.io.File(it, "meta.json").exists() }.map { it.name }.sorted().reversed()
    }

    // Dev/QA: re-run the full analysis on an exported scan, as if it was just captured.
    AsyncFunction("analyzeSavedScan") { id: String, options: AnalyzeOptionsRecord ->
      val scan = ScanStore.load(java.io.File(java.io.File(context.getExternalFilesDir(null), "scans"), id))
      GlintPipeline.toJs(scan, GlintPipeline.analyze(scan, options.toParams()))
    }

    // Dev/QA: old and new room analysis side by side over every saved scan, as JSON (RoomProcessor.kt).
    AsyncFunction("roomParity") { RoomProcessor.parity(context) }

    // Dev: the room picture and its distances again, from the raw views of a sweep (RoomRebuild.kt). JSON.
    Function("roomRawList") { RoomRebuild.list(context) }
    AsyncFunction("roomRawDelete") Coroutine { -> withContext(Dispatchers.IO) { RoomRecorder.deleteAll(context) } }
    AsyncFunction("roomRebuild") Coroutine { id: String, options: RoomRebuildRecord ->
      withContext(Dispatchers.IO) { RoomRebuild.run(context, id, options.toOptions()) }
    }

    // The small picture of a stored room, made again (RoomSmall.kt). marks: (rel, elevation) on its picture, degrees; the first `open` of
    // them, the most important one first, decide from which side it is taken. Null = that picture can't be read any more. One at a time; not while a camera is open.
    AsyncFunction("roomThumb") Coroutine { id: String, marks: List<List<Double>>, open: Int ->
      withContext(Dispatchers.IO) {
        try {
          RoomSmall.stored(context, id, marks.filter { it.size == 2 }.map { it.toDoubleArray() }, open.coerceIn(0, marks.size)) { GlintCamera.inUse == null }
            ?.let { mapOf("thumb" to it.thumb, "look" to it.look) }
        } catch (e: RoomSmall.Busy) {
          throw CodedException("E_ROOM_BUSY", e.message, e)
        }
      }
    }

    // Exported-scan root on this device (for adb push/pull).
    Function("scansDir") { java.io.File(context.getExternalFilesDir(null), "scans").absolutePath }

    // Small persisted settings (onboarding done, preferences). Strings only.
    Function("getPref") { key: String -> prefs.getString(key, null) }
    Function("setPref") { key: String, value: String -> prefs.edit().putString(key, value).apply() }

    // Saves an evidence image (data: URI) under files/evidence/ on this phone. Returns its path.
    Function("saveEvidence") { name: String, dataUri: String ->
      val b64 = dataUri.substringAfter("base64,", dataUri)
      val dir = java.io.File(context.getExternalFilesDir(null), "evidence").apply { mkdirs() }
      val safe = name.replace(Regex("[^A-Za-z0-9_.-]"), "_")
      val f = java.io.File(dir, safe)
      f.writeBytes(android.util.Base64.decode(b64, android.util.Base64.DEFAULT))
      f.absolutePath
    }

    // Removes every scan in RAM, every exported scan, label and evidence image, the encrypted vault with its key, and
    // the files made for sharing or on their way into a backup. False = something could not be deleted.
    Function("deleteAllData") {
      Backup.cancel() // it holds the vault's thread, which the wipe waits for
      ScanStore.dropAll()
      val files = listOf("scans", "roomraw", "evidence", "synth", "twolight", "dark").map {
        java.io.File(context.getExternalFilesDir(null), it).deleteRecursively()
      }.all { it }
      val shared = ShareFiles.clear(context)
      val vault = Vault.wipeAndWait(context)
      val backup = Backup.clear(context) // after the vault: nothing writes it any more
      val ctx = context
      ScanNotice.clear(ctx)
      Vault.scope.launch { Widgets.refresh(ctx) } // the name of a place goes from the home screen as well
      files && shared && vault && backup
    }

    // ---- Round 3: sound and touch (Fx.kt). Never throw.
    Function("fxPlay") { files: List<String>, volume: Double, pan: Double ->
      runCatching { fx().play(files, volume, pan) }.getOrDefault(false)
    }
    Function("fxVibrate") { waveform: List<Double>, composition: String? ->
      runCatching { fx().vibrate(waveform, composition) }.getOrDefault(false)
    }
    Function("fxStop") { runCatching { fx().stop() }; Unit }

    // ---- Round 3: encrypted storage (Vault.kt). One queue, so calls take effect in the order JS made them.
    AsyncFunction("vaultRead") { name: String -> Vault.read(context, name) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultWrite") { name: String, text: String -> Vault.write(context, name, text) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultDelete") { name: String -> Vault.delete(context, name) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultList") { prefix: String -> Vault.list(context, prefix) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultPutImage") { dataUri: String -> Vault.putImage(context, dataUri) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultImage") { id: String -> Vault.image(context, id) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultDeleteImage") { id: String -> Vault.deleteImage(context, id) }.runOnQueue(Vault.scope)
    AsyncFunction("vaultWipe") { Vault.wipe(context).also { Widgets.refresh(context) } }.runOnQueue(Vault.scope)

    // ---- Round 3: phone state (DeviceState.kt). The watcher runs only while JS listens.
    Function("deviceState") { DeviceState.read(context) }
    // Only the headphones question, cheap enough to ask before every sound. Unknown counts as no.
    Function("headphonesOn") {
      runCatching { DeviceState.headphones(context.getSystemService(android.content.Context.AUDIO_SERVICE) as android.media.AudioManager) }
        .getOrDefault(false)
    }
    OnStartObserving("onDeviceState") {
      runCatching {
        val w = deviceWatch ?: DeviceWatch(context) { this@GlintModule.sendEvent("onDeviceState", it) }.also { deviceWatch = it }
        w.start()
      }
    }
    OnStopObserving("onDeviceState") { deviceWatch?.stop() }

    // ---- Round 3: Android's own screens (Intents.kt)
    Function("openDialer") { number: String -> Intents.dial(context, appContext.currentActivity, number) }
    Function("openAppSettings") { Intents.appSettings(context, appContext.currentActivity) }
    Function("setSecure") { on: Boolean ->
      secure = on
      Intents.secure(appContext.currentActivity, on)
    }

    // ---- Round 3: report (ReportPdf.kt, ShareFiles.kt)
    AsyncFunction("makeReportPdf") { json: String -> ReportPdf.make(context, json) }.runOnQueue(ReportPdf.scope)
    AsyncFunction("shareFile") { path: String, mime: String, title: String ->
      ShareFiles.share(context, appContext.currentActivity, path, mime, title)
    }.runOnQueue(Queues.MAIN)

    // ---- Round 3: files the user chooses (SaveFiles.kt). Android's own pages; no storage permission.
    AsyncFunction("saveToFile") Coroutine { source: SaveSourceRecord, name: String, mime: String ->
      SaveFiles.save(context, newFile, source, name, mime)
    }
    AsyncFunction("exportFiles") Coroutine { name: String, entries: List<ExportEntryRecord> ->
      SaveFiles.export(context, newFile, name, entries)
    }
    AsyncFunction("openFile") Coroutine { mime: String -> SaveFiles.choose(context, oldFile, mime) }
    AsyncFunction("sharePhoto") Coroutine { imageId: String, name: String, title: String ->
      SaveFiles.sharePhoto(context, { appContext.currentActivity }, imageId, name, title)
    }

    // ---- Round 3: the user's own locked backup file (Backup.kt)
    AsyncFunction("makeBackup") Coroutine { name: String, password: String, dataVersion: Int ->
      val ctx = context
      Backup.make(ctx, password, dataVersion, onBackup) {
        SaveFiles.ask(newFile, NewFile(SaveFiles.fileName(name, "application/octet-stream"), "application/octet-stream"))
      }
    }
    AsyncFunction("openBackup") Coroutine { uri: String, password: String, dataVersion: Int ->
      Backup.open(context, Uri.parse(uri), password, dataVersion, onBackup)
    }
    AsyncFunction("readBackup") Coroutine { name: String -> Backup.peek(context, name) }
    AsyncFunction("restoreBackup") Coroutine { o: RestoreRecord ->
      if (o.mode != "merge" && o.mode != "replace") throw CodedException("E_BACKUP_MODE", "Use merge or replace", null)
      Backup.restore(context, o.mode == "replace", o.prefer == "backup", o.skip.toSet(), o.write)
    }
    AsyncFunction("closeBackup") Coroutine { -> Backup.close(context) }
    Function("cancelBackup") { Backup.cancel() }

    // ---- Round 3: speech in, on this phone only (SpeechIn.kt)
    Function("speechAvailable") { SpeechIn.available(context) }
    AsyncFunction("startListening") { lang: String ->
      val s = speechIn ?: SpeechIn(context) { this@GlintModule.sendEvent("onSpeech", it) }.also { speechIn = it }
      s.start(lang)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopListening") { speechIn?.stop(); Unit }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelListening") { speechIn?.cancel(); Unit }.runOnQueue(Queues.MAIN)

    // ---- Round 3: app lock (AppLock.kt)
    Function("lockAvailable") { AppLock.available(context) }
    AsyncFunction("unlock") { title: String, promise: Promise ->
      AppLock.unlock(appContext.currentActivity, title) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)

    // ---- Round 3: outside the app (ScanNotice.kt, Widgets.kt; the tile needs nothing from JS)
    Function("showScanPaused") { r: ScanPausedRecord -> ScanNotice.show(context, r) }
    Function("hideScanPaused") { ScanNotice.hide(context) }
    Function("takeScanEnded") { ScanNotice.takeEnded(context) }
    AsyncFunction("setWidget") { r: WidgetRecord? -> Widgets.set(context, r) }.runOnQueue(Vault.scope)

    Function("localNetworkPermissionNeeded") { DeviceState.localNetworkPermissionNeeded(context) }

    // Frames are RAM-only; drop them when the user is done with a result.
    Function("dropScan") { id: String -> ScanStore.drop(id) }
    Function("dropAllScans") { ScanStore.dropAll() }

    View(GlintView::class) {
      Events("onState", "onProgress", "onViewCaptured", "onScanComplete", "onCameraError", "onDarkTrigger", "onTwoLightComplete")

      Prop("active") { view: GlintView, value: Boolean ->
        val was = cameraActive.put(view, value) ?: false
        if (value != was) LlmEngine.onCameraActive(context, value || cameraActive.containsValue(true))
        view.setActive(value)
      }
      Prop("facing") { view: GlintView, value: String -> view.setFacing(value) }
      Prop("previewTorch") { view: GlintView, value: Boolean -> view.setPreviewTorch(value) }
      Prop("zoom") { view: GlintView, value: Double -> view.setZoom(value) }
      Prop("irDetect") { view: GlintView, value: Boolean -> view.setIrDetect(value) }
      Prop("findTarget") { view: GlintView, value: String? -> view.setFindTarget(value) }
      Prop("findTargetPos") { view: GlintView, value: List<Double>? -> view.setFindTargetPos(value) }
      Prop("findScene") { view: GlintView, value: FindSceneRecord? -> view.setFindScene(value?.toScene()) }

      AsyncFunction("startScan") { view: GlintView, options: ScanOptionsRecord ->
        view.startScan(options.toOptions())
      }
      AsyncFunction("cancelScan") { view: GlintView -> view.cancelScan() }
      AsyncFunction("finishScan") { view: GlintView -> view.finishScan() }
      AsyncFunction("skipPicture") { view: GlintView, all: Boolean -> view.skipPicture(all) }
      AsyncFunction("dropPicture") { view: GlintView -> view.dropPicture() }
      // the floor lap (FloorLap.kt), after roomFinds said `floor`
      AsyncFunction("startFloor") { view: GlintView, whole: Boolean -> view.startFloor(whole) }
      AsyncFunction("skipFloor") { view: GlintView -> view.skipFloor() }

      // review 3: these add a view to the decor view / set window attributes, which must happen on the main thread
      AsyncFunction("darkStart") { view: GlintView, o: DarkOptionsRecord -> view.darkStart(o.toOptions()) }.runOnQueue(Queues.MAIN)
      AsyncFunction("darkStimulus") { view: GlintView, on: Boolean -> view.darkStimulus(on) }.runOnQueue(Queues.MAIN)
      AsyncFunction("darkScreen") { view: GlintView, on: Boolean -> view.darkScreen(on) }.runOnQueue(Queues.MAIN)
      AsyncFunction("darkStop") { view: GlintView -> view.darkStop() }.runOnQueue(Queues.MAIN)
      AsyncFunction("startTwoLight") { view: GlintView, o: TwoLightOptionsRecord? -> view.startTwoLight((o ?: TwoLightOptionsRecord()).toOptions()) }.runOnQueue(Queues.MAIN)
      AsyncFunction("cancelTwoLight") { view: GlintView -> view.cancelTwoLight() }.runOnQueue(Queues.MAIN)
      AsyncFunction("previewPhoto") { view: GlintView, x: Double, y: Double -> view.previewPhoto(x, y) }.runOnQueue(Queues.MAIN)

      OnViewDestroys { view: GlintView ->
        if (cameraActive.remove(view) == true) LlmEngine.onCameraActive(context, cameraActive.containsValue(true))
        view.destroy()
      }
    }

    // ---- Round 3 drawing (docs/ROUND3.md). The first View above stays the module's default one; these go by name.
    View(GlintLiquidView::class) {
      Name("GlintLiquidView")
      Prop("coverage") { view: GlintLiquidView, v: List<Double>? -> view.setCoverage(v) }
      Prop("startBearing") { view: GlintLiquidView, v: Double? -> view.setStartBearing(v) }
      Prop("amount") { view: GlintLiquidView, v: Double? -> view.setAmount(v) }
      Prop("alarm") { view: GlintLiquidView, v: Double? -> view.setAlarm(v) }
      Prop("wave") { view: GlintLiquidView, v: WaveRecord? -> view.setWave(v) }
      Prop("glint") { view: GlintLiquidView, v: LiquidGlintRecord? -> view.setGlint(v) }
      Prop("focalPx") { view: GlintLiquidView, v: Double? -> view.setFocalPx(v) }
      Prop("frameW") { view: GlintLiquidView, v: Double? -> view.setFrameW(v) }
      Prop("frameH") { view: GlintLiquidView, v: Double? -> view.setFrameH(v) }
      Prop("paused") { view: GlintLiquidView, v: Boolean? -> view.setPaused(v) }
      Prop("still") { view: GlintLiquidView, v: Boolean? -> view.setStill(v) }
      OnViewDestroys { view: GlintLiquidView -> view.destroy() }
    }

    View(GlintRoomView::class) {
      Name("GlintRoomView")
      Events("onProject", "onRoomState", "onLook", "onTap")
      Prop("source") { view: GlintRoomView, v: RoomSourceRecord? -> view.setSource(v) }
      Prop("yaw") { view: GlintRoomView, v: Double? -> view.setYaw(v) }
      Prop("pitch") { view: GlintRoomView, v: Double? -> view.setPitch(v) }
      Prop("distance") { view: GlintRoomView, v: Double? -> view.setDistance(v) }
      Prop("centreY") { view: GlintRoomView, v: Double? -> view.setCentreY(v) }
      Prop("reveal") { view: GlintRoomView, v: Double? -> view.setReveal(v) }
      Prop("outside") { view: GlintRoomView, v: Double? -> view.setOutside(v) }
      Prop("look") { view: GlintRoomView, v: RoomLookRecord? -> view.setLook(v) }
      Prop("layer") { view: GlintRoomView, v: Int? -> view.setLayer(v) }
      Prop("coverage") { view: GlintRoomView, v: List<Double>? -> view.setCoverage(v) }
      Prop("dim") { view: GlintRoomView, v: Double? -> view.setDim(v) }
      Prop("markers") { view: GlintRoomView, v: List<RoomMarkerRecord>? -> view.setMarkers(v) }
      Prop("gestures") { view: GlintRoomView, v: Boolean? -> view.setGestures(v) }
      Prop("still") { view: GlintRoomView, v: Boolean? -> view.setStill(v) }
      // standing inside a sharp picture (docs/ROOMVIEW.md, 5.6)
      Prop("mode") { view: GlintRoomView, v: String? -> view.setMode(v) }
      Prop("insets") { view: GlintRoomView, v: RoomInsetsRecord? -> view.setInsets(v) }
      Prop("motion") { view: GlintRoomView, v: Boolean? -> view.setMotion(v) }
      Prop("selected") { view: GlintRoomView, v: String? -> view.setChosen(v) }
      // On the main thread, as every function of a view; they only post to the drawing thread
      AsyncFunction("lookAt") { view: GlintRoomView, rel: Double, elevation: Double, zoom: Double?, how: String ->
        view.lookAt(rel, elevation, zoom, how)
      }
      AsyncFunction("zoomTo") { view: GlintRoomView, zoom: Double -> view.zoomTo(zoom) }
      AsyncFunction("centre") { view: GlintRoomView -> view.centre() }
      AsyncFunction("reload") { view: GlintRoomView -> view.reload() }
      OnViewDestroys { view: GlintRoomView -> view.destroy() }
    }
  }
}
