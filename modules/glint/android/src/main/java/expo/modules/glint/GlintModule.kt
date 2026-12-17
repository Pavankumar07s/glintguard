package expo.modules.glint

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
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

  fun toOptions() = GlintCamera.ScanOptions(
    views = views, stepDeg = stepDeg, runLength = runLength, dropFirst = dropFirst,
    evBias = evBias, maxSeconds = maxSeconds, stableRadPerSec = stableRadPerSec,
    export = export, diagnostic = diagnostic, zoomRatio = zoomRatio.toFloat(),
  )
}

class GlintModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("Glint")

    // JSON-able description of every camera + sensor GlintGuard cares about.
    AsyncFunction("probeCameras") {
      CameraProbe.probe(context)
    }

    // Runs the on-device vision pipeline on a finished scan (background thread).
    AsyncFunction("analyzeScan") { id: String ->
      val scan = ScanStore.get(id) ?: throw CodedException("E_NO_SCAN", "Scan $id is no longer in memory", null)
      if (scan.views.isEmpty()) throw CodedException("E_EMPTY_SCAN", "Scan $id has no views", null)
      val analysis = GlintPipeline.analyze(scan)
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

    // Exported-scan root on this device (for adb push/pull).
    Function("scansDir") { java.io.File(context.getExternalFilesDir(null), "scans").absolutePath }

    // Frames are RAM-only; drop them when the user is done with a result.
    Function("dropScan") { id: String -> ScanStore.drop(id) }
    Function("dropAllScans") { ScanStore.dropAll() }

    View(GlintView::class) {
      Events("onState", "onProgress", "onViewCaptured", "onScanComplete", "onCameraError")

      Prop("active") { view: GlintView, value: Boolean -> view.setActive(value) }

      AsyncFunction("startScan") { view: GlintView, options: ScanOptionsRecord ->
        view.startScan(options.toOptions())
      }
      AsyncFunction("cancelScan") { view: GlintView -> view.cancelScan() }

      OnViewDestroys { view: GlintView -> view.destroy() }
    }
  }
}
