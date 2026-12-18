package expo.modules.glint

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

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

  fun toOptions() = GlintCamera.ScanOptions(
    views = views, stepDeg = stepDeg, runLength = runLength, dropFirst = dropFirst,
    evBias = evBias, maxSeconds = maxSeconds, stableRadPerSec = stableRadPerSec,
    export = export, diagnostic = diagnostic, zoomRatio = zoomRatio.toFloat(),
    room = room, sensitivity = sensitivity,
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

class GlintModule : Module() {
  // Process-wide AI singletons outlive this module (JS reload): only clear a listener if it is still ours (minor 8).
  private val aiStateListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onAiState", it) }
  private val aiDownloadListener: (Map<String, Any?>) -> Unit = { this@GlintModule.sendEvent("onAiDownload", it) }
  // Last "active" prop per camera view, so the LLM reacts only to false -> true transitions (minor 9).
  private val cameraActive = java.util.WeakHashMap<GlintView, Boolean>()

  private var orient: OrientationTracker? = null
  private var lastOrientEvent = 0L
  private val prefs
    get() = context.getSharedPreferences("glintguard", android.content.Context.MODE_PRIVATE)

  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("Glint")

    Events("onNetProgress", "onOrientation", "onAiState", "onAiToken", "onAiDownload")

    // ---- On-device LLM explanations (docs/LLM_SPEC.md §3.5 + docs/LLM_CRITIQUE.md). Errors: CodedException E_AI_*. ----
    OnCreate {
      LlmEngine.listener = aiStateListener
      ModelStore.listener = aiDownloadListener
    }
    OnDestroy {
      val ours = LlmEngine.listener === aiStateListener
      if (ours) LlmEngine.listener = null
      if (ModelStore.listener === aiDownloadListener) ModelStore.listener = null
      // A newer module (JS reload) may already be using the engine: only unload if nobody took over.
      if (ours) LlmEngine.unloadAsync("destroy")
    }
    // Downloads keep running; the engine unloads 10 s after the activity pauses unless it comes back (M13).
    OnActivityEntersBackground { LlmEngine.onBackground() }
    OnActivityEntersForeground { LlmEngine.onForeground() }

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

    // Local-network camera check (ONVIF, SSDP, port sweep, RTSP/HTTP probes). Blocks ~15 s on a background queue.
    AsyncFunction("scanNetwork") {
      NetScanner.scan(context) { p -> this@GlintModule.sendEvent("onNetProgress", p.filterValues { it != null }.mapValues { it.value!! }) }
    }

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

    // Removes every scan in RAM and every exported scan, label and evidence image on this phone.
    Function("deleteAllData") {
      ScanStore.dropAll()
      listOf("scans", "evidence", "synth").forEach {
        java.io.File(context.getExternalFilesDir(null), it).deleteRecursively()
      }
      true
    }

    // Frames are RAM-only; drop them when the user is done with a result.
    Function("dropScan") { id: String -> ScanStore.drop(id) }
    Function("dropAllScans") { ScanStore.dropAll() }

    View(GlintView::class) {
      Events("onState", "onProgress", "onViewCaptured", "onScanComplete", "onCameraError")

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

      AsyncFunction("startScan") { view: GlintView, options: ScanOptionsRecord ->
        view.startScan(options.toOptions())
      }
      AsyncFunction("cancelScan") { view: GlintView -> view.cancelScan() }
      AsyncFunction("finishScan") { view: GlintView -> view.finishScan() }

      OnViewDestroys { view: GlintView ->
        if (cameraActive.remove(view) == true) LlmEngine.onCameraActive(context, cameraActive.containsValue(true))
        view.destroy()
      }
    }
  }
}
