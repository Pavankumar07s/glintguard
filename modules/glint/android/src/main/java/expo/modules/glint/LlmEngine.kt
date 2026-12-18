package expo.modules.glint

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.util.Log
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.LogSeverity
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.RepetitionPenaltyConfig
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

data class GenRequest(
  val requestId: String, val modelId: String, val preferGpu: Boolean, val system: String,
  val examples: List<String>, val prompt: String, val maxTokens: Int, val temperature: Double,
  val topK: Int, val topP: Double, val seed: Int, val repetitionPenalty: Double,
  val firstTokenTimeoutMs: Long, val totalTimeoutMs: Long,
)

/**
 * Process-wide LiteRT-LM engine (survives JS reloads, so two engines never coexist).
 * docs/LLM_SPEC.md §3.4, with docs/LLM_CRITIQUE.md M1-M6, M10, M12 and minor 3, 5, 7, 9, 10, 11, 18.
 *
 * Threading: every engine/conversation operation runs on the single "glint-llm" thread under [mutex], inside
 * the engine-owned [scope] (never the Expo module scope, M4). [cancel] may come from any thread and only
 * touches the live conversation under [convLock] (M3). Native stream callbacks arrive on a native thread.
 *
 * The model only rewrites facts the app already measured; nothing here decides detection.
 */
object LlmEngine {
  const val TAG = "GlintAI"
  const val IDLE_UNLOAD_MS = 60_000L
  const val BACKGROUND_UNLOAD_MS = 10_000L
  private const val CANCEL_GRACE_MS = 5_000L
  private const val LOAD_HEADROOM = 900_000_000L
  private const val CPU_THREADS = 4
  /** Cancel reason when the GPU streams only special tokens; never returned to JS (the request retries on CPU). */
  private const val GPU_GARBAGE = "gpu_garbage"
  private const val GARBAGE_CHECK_CHUNKS = 12
  private val SPECIAL_TOKENS = Regex("<\\|[^|<>]{0,40}\\|>|</?(?:start_of_turn|end_of_turn|bos|eos|s|pad)>")

  private val exec = Executors.newSingleThreadExecutor { r -> Thread(r, "glint-llm") }
  private val dispatcher = exec.asCoroutineDispatcher()
  private val timers = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "glint-llm-timer").apply { isDaemon = true } }
  val scope = CoroutineScope(SupervisorJob() + dispatcher)
  private val mutex = Mutex() // every engine/conversation op holds it -> never close while streaming
  private val convLock = Any() // guards active/activeRequestId/cancelReason vs. close (M3)
  private val timerLock = Any()
  private val idsLock = Any()

  // Guarded by mutex (glint-llm thread); @Volatile for readers on other threads.
  @Volatile private var engine: Engine? = null
  private var engineUses = 0
  @Volatile var state = "unloaded"; private set // unloaded | loading | ready | busy | error
  @Volatile var modelId: String? = null; private set
  @Volatile var backend: String? = null; private set // "CPU" | "GPU"
  @Volatile var lastError: String? = null; private set
  @Volatile var lastErrorCode: String? = null; private set
  @Volatile var nativeBroken = false; private set
  /** A generation would not stop (M5). The zombie engine is freed when its stream finally ends. */
  @Volatile var stuck = false; private set
  @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null // GlintModule -> onAiState
  @Volatile private var cameraOn = false

  @Volatile private var active: Conversation? = null
  @Volatile private var activeRequestId: String? = null
  @Volatile private var cancelReason: String? = null
  @Volatile private var lastUsedAt = 0L


  /** Ids that are queued, loading or running (so a cancel during load is not lost, M6). Guarded by idsLock. */
  private val pending = HashSet<String>()
  /** Ids cancelled before or during their run. Bounded, oldest dropped. Guarded by idsLock. */
  private val cancelled = LinkedHashSet<String>()

  private var idleTask: ScheduledFuture<*>? = null
  private var backgroundTask: ScheduledFuture<*>? = null

  val supported: Boolean
    get() = !nativeBroken && Build.SUPPORTED_ABIS.any { it == "arm64-v8a" || it == "x86_64" }

  // ---------------------------------------------------------------- logging

  /** `step=<name> k=v ...` lines under tag GlintAI: the auditable "AI agent steps" (HackTracker). */
  fun log(step: String, vararg kv: Pair<String, Any?>) {
    val sb = StringBuilder("step=").append(step)
    for ((k, v) in kv) {
      val s = v?.toString() ?: "null"
      sb.append(' ').append(k).append('=').append(if (s.any { it == ' ' || it == '\n' }) "\"" + s.replace('\n', ' ').replace("\"", "'") + "\"" else s)
    }
    Log.i(TAG, sb.toString())
  }

  fun recordError(code: String, msg: String?) {
    lastErrorCode = code
    lastError = msg
  }

  /** A load or generation succeeded: aiStatus() must not keep reporting an old engine error. */
  private fun clearError() {
    lastErrorCode = null
    lastError = null
  }

  private fun fail(code: String, msg: String, cause: Throwable? = null): CodedException {
    recordError(code, msg)
    return CodedException(code, msg, cause)
  }

  private fun setState(s: String, reason: String? = null) {
    state = s
    val m = mapOf("state" to s, "modelId" to modelId, "backend" to backend, "reason" to reason)
    runCatching { listener?.invoke(m) }
  }

  private fun memInfo(ctx: Context): ActivityManager.MemoryInfo {
    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    return ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
  }

  private fun pref(ctx: Context, key: String): String? =
    runCatching { ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).getString(key, null) }.getOrNull()

  /**
   * YNNPACK (M2): LiteRT-LM 0.21.0 turns its experimental YNNPACK CPU path on for supported models
   * (ExperimentalFlags.enableYnnpack = null means "runtime default"). LFM was validated up to 0.20.x without it,
   * so GlintGuard forces it OFF by default. Dev switch (next load): Glint.setPref('ai.ynnpack', '1' | '0' | 'auto').
   */
  private fun ynnpack(ctx: Context): Boolean? = when (pref(ctx, "ai.ynnpack")) {
    "1" -> true
    "auto" -> null
    else -> false
  }

  /** Text with the model's special tokens (<|pad|>, <|im_end|>, <eos>...) removed. */
  private fun readable(s: CharSequence): String =
    SPECIAL_TOKENS.replace(s, " ").trim()

  /**
   * Some GPUs (Adreno 642L / A52s) run the model but emit only <|pad|>. Once seen, this phone uses the CPU for
   * that model from then on; the GPU switch hides itself (ModelStore reports gpu=false).
   */
  fun gpuBad(ctx: Context, id: String): Boolean = pref(ctx, "ai.gpuBad.$id") == "1"

  private fun markGpuBad(ctx: Context, id: String) {
    runCatching { ctx.getSharedPreferences("glintguard", Context.MODE_PRIVATE).edit().putString("ai.gpuBad.$id", "1").apply() }
  }

  private fun freshEngine(ctx: Context, spec: ModelSpec): Boolean = when (pref(ctx, "ai.fresh.${spec.id}")) {
    "1" -> true
    "0" -> false
    else -> spec.freshEngine
  }

  // ---------------------------------------------------------------- 0.21-only API shim (M1)
  // Every use of Message.finishReason / executorStats is here. On the 0.20.1 / 0.16.1 fallback rungs,
  // make both bodies return null.

  private fun finishOf(m: Message): String? = m.finishReason

  private fun statsOf(m: Message): Map<String, Double>? = m.executorStats?.let { st ->
    val out = LinkedHashMap<String, Double>()
    fun walk(s: com.google.ai.edge.litertlm.ExecutorStats, prefix: String) {
      val p = if (s.moduleName.isNotEmpty()) "$prefix${s.moduleName}." else prefix
      for ((k, v) in s.metrics) out[p + k] = v
      for (sub in s.substats) walk(sub, p)
    }
    walk(st, "")
    out
  }

  // ---------------------------------------------------------------- cancel

  private fun isCancelled(id: String) = synchronized(idsLock) { id in cancelled }

  /**
   * Cancels a request (null = everything queued, loading or running). Never takes [mutex].
   * Records the id first so a request still waiting or loading stops before it generates (M6).
   */
  fun cancel(requestId: String?, why: String = "user") {
    synchronized(idsLock) {
      if (requestId == null) cancelled.addAll(pending) else cancelled.add(requestId)
      while (cancelled.size > 64) cancelled.remove(cancelled.first())
    }
    synchronized(convLock) {
      val c = active
      if (c != null && c.isAlive && (requestId == null || requestId == activeRequestId)) {
        if (cancelReason == null) cancelReason = "cancelled"
        log("generate.cancel", "id" to activeRequestId, "why" to why)
        runCatching { c.cancelProcess() }
      }
    }
  }

  /** Timer cancel for one request: the finish becomes the timeout reason. */
  private fun cancelWith(requestId: String, reason: String) {
    synchronized(convLock) {
      val c = active
      if (c != null && c.isAlive && requestId == activeRequestId) {
        if (cancelReason == null) cancelReason = reason
        log("generate.cancel", "id" to requestId, "why" to reason)
        runCatching { c.cancelProcess() }
      }
    }
  }

  // ---------------------------------------------------------------- load / unload

  private fun isNativeLoadError(t: Throwable): Boolean {
    var c: Throwable? = t
    var depth = 0
    while (c != null && depth++ < 8) {
      if (c is UnsatisfiedLinkError || c is ExceptionInInitializerError || c is NoClassDefFoundError) return true
      c = c.cause
    }
    return false
  }

  /** Loads [spec] unless it is already loaded (and reusable). Returns load ms (0 when reused). Under mutex. */
  @OptIn(ExperimentalApi::class)
  private fun loadLocked(ctx: Context, spec: ModelSpec, preferGpu: Boolean, fresh: Boolean): Long {
    cancelIdle()
    if (stuck) throw fail("E_AI_STUCK", "Restart GlintGuard to use the on-device model again")
    if (!supported) throw fail("E_AI_UNSUPPORTED", "On-device AI is not supported on this phone")
    if (engine != null && modelId == spec.id && !fresh) return 0L
    if (engine != null) closeLocked(if (modelId == spec.id) "fresh" else "switch")
    if (!ModelStore.isInstalled(ctx, spec)) throw fail("E_AI_NO_MODEL", "The model ${spec.id} is not on this phone")
    val mi = memInfo(ctx)
    if (mi.availMem < spec.bytes + LOAD_HEADROOM) {
      log("model.load_refused", "model" to spec.id, "availMem" to mi.availMem, "need" to spec.bytes + LOAD_HEADROOM)
      throw fail("E_AI_LOW_MEMORY", "Not enough free memory right now")
    }
    // Minor 5: the first load writes an engine cache of up to about the model size.
    if (!ModelStore.hasEngineCache(ctx, spec) && ModelStore.freeBytes(ctx) < spec.bytes) {
      val mb = (spec.bytes - ModelStore.freeBytes(ctx) + 999_999) / 1_000_000
      throw fail("E_AI_NO_SPACE", "Not enough free space: need about $mb MB more")
    }

    modelId = spec.id
    backend = null
    setState("loading")
    val t0 = SystemClock.elapsedRealtime()
    val path = ModelStore.file(ctx, spec).path
    val cache = ModelStore.cacheDir(ctx).path
    val ynn = ynnpack(ctx)
    val coldCache = !ModelStore.hasEngineCache(ctx, spec)
    try {
      Engine.setNativeMinLogSeverity(LogSeverity.WARNING)
      ExperimentalFlags.enableYnnpack = ynn
      var eng: Engine? = null
      var be = "CPU"
      if (preferGpu && gpuBad(ctx, spec.id)) {
        log("model.gpu_fallback", "model" to spec.id, "why" to "gpu_bad_output")
      } else if (preferGpu && spec.gpu && !cameraOn) {
        eng = tryGpu(spec, path, cache, reinit = freshEngine(ctx, spec))
        if (eng != null) be = "GPU"
      } else if (preferGpu) {
        log("model.gpu_fallback", "model" to spec.id, "why" to (if (!spec.gpu) "cpu_only_file" else "camera_open"))
      }
      if (eng == null) {
        eng = Engine(EngineConfig(path, Backend.CPU(threadCount = CPU_THREADS), maxNumTokens = spec.maxNumTokens, cacheDir = cache))
        eng.initialize()
      }
      engine = eng
      engineUses = 0
      backend = be
      val ms = SystemClock.elapsedRealtime() - t0
      val after = memInfo(ctx)
      log("model.load", "model" to spec.id, "backend" to be, "ynnpack" to (ynn ?: "auto"), "threads" to CPU_THREADS,
        "maxNumTokens" to spec.maxNumTokens, "fresh" to freshEngine(ctx, spec), "coldCache" to coldCache, "loadMs" to ms,
        "totalMem" to mi.totalMem, "availMem" to mi.availMem, "availMemAfter" to after.availMem,
        "bigRam" to (mi.totalMem >= ModelCatalog.BIG_RAM))
      clearError()
      setState("ready")
      return ms
    } catch (t: Throwable) {
      engine = null
      modelId = null
      backend = null
      val ce = if (isNativeLoadError(t)) {
        nativeBroken = true
        fail("E_AI_UNSUPPORTED", "The on-device AI runtime is missing on this phone", t)
      } else {
        fail("E_AI_LOAD", "Could not load the model: ${t.message ?: t.javaClass.simpleName}", t)
      }
      log("model.load_error", "model" to spec.id, "code" to ce.code, "error" to (t.message ?: t.javaClass.name))
      setState("error", ce.code)
      throw ce
    }
  }

  /**
   * GPU engine plus a smoke test (issues #1860, #5149). Null -> fall back to CPU. Display may freeze ~2 s (#4996).
   * [reinit]: the model needs a fresh Engine per conversation (M12, #3165), so the engine that ran the smoke
   * conversation is closed and a clean one (warm GPU cache now) is returned instead.
   */
  private fun tryGpu(spec: ModelSpec, path: String, cache: String, reinit: Boolean): Engine? {
    var e: Engine? = null
    try {
      e = Engine(EngineConfig(path, Backend.GPU(), maxNumTokens = spec.maxNumTokens, cacheDir = cache))
      e.initialize()
      val out = e.createConversation(ConversationConfig(samplerConfig = SamplerConfig(1, 1.0, 0.0), maxOutputToken = 8)).use {
        it.sendMessage("Reply with the word OK.").toString()
      }
      // special tokens like <|pad|> contain letters too: judge only the readable part
      if (Regex("\\b[A-Za-z]{2,}\\b").containsMatchIn(readable(out)) && !out.contains('\uFFFD')) {
        if (!reinit) return e
        val smoked: Engine = e
        e = null
        runCatching { smoked.close() }
        e = Engine(EngineConfig(path, Backend.GPU(), maxNumTokens = spec.maxNumTokens, cacheDir = cache))
        e.initialize()
        return e
      }
      log("model.gpu_fallback", "model" to spec.id, "why" to "smoke", "out" to out.take(40))
    } catch (t: Throwable) {
      if (isNativeLoadError(t)) throw t
      log("model.gpu_fallback", "model" to spec.id, "why" to (t.message ?: t.javaClass.simpleName).take(120))
    }
    runCatching { e?.close() }
    return null
  }

  /** Closes the engine. Under mutex, so no conversation is streaming. */
  private fun closeLocked(reason: String) {
    val e = engine ?: return
    val id = modelId
    engine = null
    engineUses = 0
    modelId = null
    backend = null
    runCatching { e.close() }.onFailure { log("model.close_error", "error" to it.message) }
    log("model.unload", "model" to id, "reason" to reason)
    setState("unloaded", reason)
  }

  suspend fun ensureLoaded(ctx: Context, spec: ModelSpec, preferGpu: Boolean): Long {
    val job = scope.async {
      mutex.withLock {
        try {
          loadLocked(ctx.applicationContext, spec, preferGpu, fresh = false)
        } finally {
          lastUsedAt = SystemClock.elapsedRealtime()
          if (engine != null) scheduleIdle()
        }
      }
    }
    return job.await()
  }

  /**
   * Unloads the engine. The idle timer must not cancel a fresh request and skips if the engine was used
   * within IDLE_UNLOAD_MS (minor 7).
   */
  suspend fun unload(reason: String, cancelRunning: Boolean = reason != "idle") {
    if (cancelRunning) cancel(null, reason)
    withContext(dispatcher) {
      mutex.withLock {
        if (reason == "idle" && SystemClock.elapsedRealtime() - lastUsedAt < IDLE_UNLOAD_MS - 1_000L) return@withLock
        if (reason == "idle" && synchronized(idsLock) { pending.isNotEmpty() }) return@withLock
        closeLocked(reason)
      }
    }
  }

  /**
   * Records the cancel on the caller's thread first: glint-llm may be blocked in a native load for seconds, and a
   * cancel queued behind it would land only after the stream had started beside the camera (M6, M13, minor 9).
   * cancel() never takes the mutex, so this is safe from any thread.
   */
  fun unloadAsync(reason: String) {
    val cancelRunning = reason != "idle"
    if (cancelRunning) cancel(null, reason)
    scope.launch { runCatching { unload(reason, cancelRunning = false) } }
  }

  /** Unloads only if [id] is the loaded model (model deletion). */
  suspend fun unloadIf(id: String, reason: String) {
    if (modelId != id) return
    cancel(null, reason)
    withContext(dispatcher) { mutex.withLock { if (modelId == id) closeLocked(reason) } }
  }

  private fun scheduleIdle() {
    synchronized(timerLock) {
      idleTask?.cancel(false)
      idleTask = timers.schedule({ unloadAsync("idle") }, IDLE_UNLOAD_MS, TimeUnit.MILLISECONDS)
    }
  }

  private fun cancelIdle() {
    synchronized(timerLock) { idleTask?.cancel(false); idleTask = null }
  }

  /** Activity paused: unload after a short delay (M13), so a Share sheet round trip keeps the model. */
  fun onBackground() {
    synchronized(timerLock) {
      backgroundTask?.cancel(false)
      backgroundTask = timers.schedule({
        if (engine != null || synchronized(idsLock) { pending.isNotEmpty() }) unloadAsync("background")
      }, BACKGROUND_UNLOAD_MS, TimeUnit.MILLISECONDS)
    }
  }

  fun onForeground() {
    synchronized(timerLock) { backgroundTask?.cancel(false); backgroundTask = null }
  }

  /**
   * Camera view became active (false -> true transition) or inactive. Small-RAM phones and GPU engines unload;
   * big-RAM phones only cancel the running request (M10, minor 9). The LLM never runs beside the camera on 8 GB phones.
   */
  fun onCameraActive(ctx: Context, active: Boolean) {
    cameraOn = active
    if (!active) return
    val busy = engine != null || synchronized(idsLock) { pending.isNotEmpty() }
    if (!busy) return
    if (!ModelCatalog.bigRam(ctx) || backend == "GPU") unloadAsync("camera") else cancel(null, "camera")
  }

  // ---------------------------------------------------------------- generate

  private fun cancelledResult(req: GenRequest, loadMs: Long, t0: Long): Map<String, Any?> {
    log("generate.done", "id" to req.requestId, "finish" to "cancelled", "stage" to "before_stream")
    return mapOf(
      "requestId" to req.requestId, "text" to "", "finish" to "cancelled", "modelId" to req.modelId,
      "backend" to (backend ?: "CPU"), "loadMs" to loadMs.toDouble(), "firstTokenMs" to -1.0,
      "totalMs" to (SystemClock.elapsedRealtime() - t0).toDouble(), "promptTokens" to -1.0, "outputChunks" to 0.0,
      "decodeTokPerSec" to -1.0,
    )
  }

  /**
   * Thin waiter (M4): the work runs in the engine scope. If the Expo coroutine is cancelled (JS reload,
   * host destroy), only the request is cancelled; the conversation is closed after its stream ends.
   */
  suspend fun generate(ctx: Context, spec: ModelSpec, req: GenRequest, onPartial: (String, Int) -> Unit): Map<String, Any?> {
    synchronized(idsLock) { pending.add(req.requestId) }
    val job = scope.async { generateInternal(ctx.applicationContext, spec, req, onPartial) }
    try {
      return job.await()
    } catch (e: CancellationException) {
      if (!job.isCompleted) cancel(req.requestId, "caller_gone")
      throw e
    }
  }

  private suspend fun generateInternal(ctx: Context, spec: ModelSpec, req: GenRequest, onPartial: (String, Int) -> Unit): Map<String, Any?> {
    val id = req.requestId
    val t0 = SystemClock.elapsedRealtime()
    try {
      return mutex.withLock {
        try {
          if (isCancelled(id)) return@withLock cancelledResult(req, 0L, t0)
          val fresh = freshEngine(ctx, spec) && engineUses > 0
          val loadMs = loadLocked(ctx, spec, req.preferGpu, fresh)
          if (isCancelled(id)) return@withLock cancelledResult(req, loadMs, t0)
          val res = runLocked(spec, req, loadMs, t0, onPartial)
          val unreadable = res["backend"] == "GPU" &&
            (res["finish"] == GPU_GARBAGE || ((res["outputChunks"] as? Double ?: 0.0) > 0 && readable(res["text"] as? String ?: "").isEmpty()))
          if (!unreadable) return@withLock res
          // The GPU produced only special tokens: remember it, then answer this request on the CPU.
          markGpuBad(ctx, spec.id)
          log("model.gpu_fallback", "model" to spec.id, "why" to "bad_output", "id" to id)
          closeLocked("gpu_bad")
          if (isCancelled(id)) return@withLock cancelledResult(req, 0L, t0)
          val cpuLoad = loadLocked(ctx, spec, preferGpu = false, fresh = false)
          if (isCancelled(id)) return@withLock cancelledResult(req, cpuLoad, t0)
          runLocked(spec, req, loadMs + cpuLoad, t0, onPartial)
        } finally {
          lastUsedAt = SystemClock.elapsedRealtime()
          if (engine != null) {
            if (state == "busy") setState("ready")
            scheduleIdle()
          }
        }
      }
    } finally {
      synchronized(idsLock) { pending.remove(id); cancelled.remove(id) }
    }
  }

  /** Per-request stream state shared between the glint-llm thread and the native callback thread. */
  private class Run(val id: String, val conv: Conversation, val eng: Engine) {
    val sb = StringBuilder()
    var chunks = 0
    var tFirst = -1L
    var tEnd = -1L
    var lastEmit = 0L
    var nativeFinish: String? = null
    var metrics: Map<String, Double>? = null
    val done = CompletableDeferred<Unit>()
    // Guarded by synchronized(this): the stream ended / the run was abandoned as a zombie (M5).
    var finished = false
    var zombie = false
  }

  /** The abandoned run whose native stream has not ended yet (at most one: loads are refused while stuck). */
  @Volatile private var zombieRun: Run? = null

  /** One request on a fresh Conversation (KV state is not rolled back after a cancel, b/450903294). Under mutex. */
  private suspend fun runLocked(spec: ModelSpec, req: GenRequest, loadMs: Long, t0: Long, onPartial: (String, Int) -> Unit): Map<String, Any?> {
    val id = req.requestId
    val eng = engine ?: throw fail("E_AI_LOAD", "The model is not loaded")
    setState("busy")
    val maxTokens = req.maxTokens.coerceIn(1, spec.maxNumTokens / 2)
    val conv: Conversation = try {
      eng.createConversation(ConversationConfig(
        systemInstruction = Contents.of(req.system),
        initialMessages = req.examples.chunked(2).filter { it.size == 2 }.flatMap { listOf(Message.user(it[0]), Message.model(it[1])) },
        samplerConfig = SamplerConfig(req.topK.coerceAtLeast(1), req.topP.coerceIn(0.0, 1.0), req.temperature.coerceAtLeast(0.0), req.seed),
        maxOutputToken = maxTokens,
        thinkingConfig = if (spec.thinkingOff) ThinkingConfig(enableThinking = false) else null,
      ))
    } catch (t: Throwable) {
      log("generate.error", "id" to id, "stage" to "conversation", "error" to (t.message ?: t.javaClass.name))
      throw fail("E_AI_GENERATE", "Could not start the model: ${t.message ?: t.javaClass.simpleName}", t)
    }
    engineUses++
    val run = Run(id, conv, eng)

    val callback = object : MessageCallback {
      override fun onMessage(message: Message) {
        try {
          val fin = finishOf(message)
          if (fin != null) {
            val st = statsOf(message)
            synchronized(run) { run.nativeFinish = fin; run.metrics = st }
            return // the end-of-turn message carries no content
          }
          val piece = message.toString()
          if (piece.isEmpty()) return
          var emitText: String? = null
          var garbage = false
          var n = 0
          var first = false
          val now = SystemClock.elapsedRealtime()
          synchronized(run) {
            if (run.tFirst < 0) { run.tFirst = now; first = true }
            run.sb.append(piece)
            run.chunks++
            if (run.chunks == GARBAGE_CHECK_CHUNKS && backend == "GPU" && readable(run.sb).isEmpty()) garbage = true
            if (now - run.lastEmit >= 100) {
              run.lastEmit = now
              emitText = run.sb.toString()
              n = run.chunks
            }
          }
          if (first) log("generate.first_token", "id" to id, "ms" to now - t0)
          if (garbage) { cancelWith(id, GPU_GARBAGE); return }
          emitText?.let { onPartial(it, n) }
        } catch (_: Throwable) {
          // Never throw on the native callback thread.
        }
      }

      override fun onDone() = settle(null)

      override fun onError(throwable: Throwable) =
        settle(if (throwable is java.util.concurrent.CancellationException) null else throwable)

      private fun settle(error: Throwable?) {
        val wasZombie = synchronized(run) {
          run.tEnd = SystemClock.elapsedRealtime()
          run.finished = true
          run.zombie
        }
        if (error == null) run.done.complete(Unit) else run.done.completeExceptionally(error)
        if (wasZombie) reapZombie(run)
      }
    }

    synchronized(convLock) {
      active = conv
      activeRequestId = id
      cancelReason = null
    }
    log("generate.start", "id" to id, "model" to spec.id, "backend" to backend, "maxTokens" to maxTokens,
      "examples" to req.examples.size / 2, "promptChars" to req.prompt.length, "systemChars" to req.system.length)
    var streamStarted = false
    var leaked = false
    var firstTimer: ScheduledFuture<*>? = null
    var totalTimer: ScheduledFuture<*>? = null
    val tStream = SystemClock.elapsedRealtime()
    try {
      // A cancel that arrived while the conversation was being created (M6).
      if (isCancelled(id)) synchronized(convLock) { if (cancelReason == null) cancelReason = "cancelled" }
      if (synchronized(convLock) { cancelReason } == null) {
        firstTimer = timers.schedule({
          if (synchronized(run) { run.tFirst } < 0) cancelWith(id, "timeout_first")
        }, req.firstTokenTimeoutMs, TimeUnit.MILLISECONDS)
        totalTimer = timers.schedule({ cancelWith(id, "timeout_total") }, req.totalTimeoutMs, TimeUnit.MILLISECONDS)
        // Callback overload, not the Flow one: Flow uses trySend and drops chunks when it falls behind.
        conv.sendMessageStream(
          req.prompt, callback,
          repetitionPenaltyConfig = RepetitionPenaltyConfig(repetitionPenalty = req.repetitionPenalty.coerceAtLeast(1.0).toFloat()),
        )
        streamStarted = true
        // A cancel between the check above and the start of the native process hit an idle conversation: repeat it.
        if (isCancelled(id) || synchronized(convLock) { cancelReason } != null) {
          synchronized(convLock) {
            if (cancelReason == null) cancelReason = "cancelled"
            if (conv.isAlive) runCatching { conv.cancelProcess() }
          }
        }
        // Suspends (frees glint-llm); the mutex still blocks unload/close.
        var ok = withTimeoutOrNull(req.totalTimeoutMs + CANCEL_GRACE_MS) { run.done.await(); true }
        if (ok == null) {
          cancelWith(id, "timeout_total")
          ok = withTimeoutOrNull(CANCEL_GRACE_MS) { run.done.await(); true }
        }
        if (ok == null && becomeZombie(run)) {
          leaked = true
          throw fail("E_AI_STUCK", "Restart GlintGuard to use the on-device model again")
        }
        run.done.await() // rethrows a native error
      }

      val reason = synchronized(convLock) { cancelReason }
      val text: String
      val n: Int
      val first: Long
      val end: Long
      val nf: String?
      val mt: Map<String, Double>?
      synchronized(run) {
        text = run.sb.toString(); n = run.chunks; first = run.tFirst
        end = if (run.tEnd > 0) run.tEnd else SystemClock.elapsedRealtime()
        nf = run.nativeFinish; mt = run.metrics
      }
      // M1 + minor 10: 0.21 reports "stop" for maxOutputToken too; unknown native reasons become "other".
      val finish = when {
        reason != null -> reason
        n >= maxTokens - 1 -> "max_tokens"
        else -> when (nf ?: "stop") {
          "stop" -> "stop"
          "max_tokens" -> "max_tokens"
          else -> "other"
        }
      }
      // Minor 11: -1 when unknown; executorStats (via the M1 shim) preferred for the decode rate.
      val totalTokens = if (streamStarted) runCatching { conv.getTokenCount() }.getOrDefault(-1) else -1
      val promptTokens = if (totalTokens >= 0) maxOf(0, totalTokens - n) else -1
      val firstTokenMs = if (first > 0) first - t0 else -1L
      val decodeFromMetrics = mt?.entries?.firstOrNull { (k, v) ->
        val l = k.lowercase()
        v > 0 && "decode" in l && ("per_sec" in l || "tok_s" in l || "tokens_per" in l || "speed" in l)
      }?.value
      val decodeTps = decodeFromMetrics ?: if (n > 1 && first > 0 && end > first) n / ((end - first) / 1000.0) else -1.0
      val totalMs = SystemClock.elapsedRealtime() - t0
      log("generate.done", "id" to id, "model" to spec.id, "backend" to backend, "finish" to finish, "nativeFinish" to nf,
        "loadMs" to loadMs, "firstTokenMs" to firstTokenMs, "streamMs" to (SystemClock.elapsedRealtime() - tStream),
        "totalMs" to totalMs, "promptTokens" to promptTokens, "outputChunks" to n,
        "decodeTokPerSec" to String.format(java.util.Locale.US, "%.1f", decodeTps), "chars" to text.length)
      clearError()
      if (!mt.isNullOrEmpty()) {
        log("generate.stats", "id" to id, "metrics" to mt.entries.joinToString(",") { "${it.key}:${String.format(java.util.Locale.US, "%.2f", it.value)}" })
      }
      return mapOf(
        "requestId" to id, "text" to text, "finish" to finish, "modelId" to spec.id, "backend" to (backend ?: "CPU"),
        "loadMs" to loadMs.toDouble(), "firstTokenMs" to firstTokenMs.toDouble(), "totalMs" to totalMs.toDouble(),
        "promptTokens" to promptTokens.toDouble(), "outputChunks" to n.toDouble(), "decodeTokPerSec" to decodeTps,
      )
    } catch (e: CodedException) {
      throw e
    } catch (e: CancellationException) {
      throw e
    } catch (t: Throwable) {
      log("generate.error", "id" to id, "error" to (t.message ?: t.javaClass.name))
      throw fail("E_AI_GENERATE", "The model stopped with an error: ${t.message ?: t.javaClass.simpleName}", t)
    } finally {
      firstTimer?.cancel(false)
      totalTimer?.cancel(false)
      if (!leaked && streamStarted && !run.done.isCompleted) {
        // Never close a conversation under a live stream (M4): cancel, then give native a grace period.
        withContext(NonCancellable) {
          synchronized(convLock) { if (conv.isAlive) runCatching { conv.cancelProcess() } }
          withTimeoutOrNull(CANCEL_GRACE_MS) { run.done.await() }
        }
        if (!run.done.isCompleted && becomeZombie(run)) leaked = true
      }
      // M3: clear the live pointer before close, so cancel() never touches a freed conversation.
      synchronized(convLock) {
        if (active === conv) { active = null; activeRequestId = null }
      }
      if (!leaked) runCatching { conv.close() }
    }
  }

  // ---------------------------------------------------------------- zombie (M5)

  /**
   * The native stream would not stop. Keep its conversation and engine (closing either under a running stream
   * can crash) and refuse loads with E_AI_STUCK, so two engines never coexist. The stream's own onDone/onError
   * frees them later. Returns false if the stream ended in the meantime (the normal close path then runs).
   */
  private fun becomeZombie(run: Run): Boolean {
    synchronized(run) {
      if (run.finished) return false
      run.zombie = true
    }
    zombieRun = run
    synchronized(convLock) {
      if (active === run.conv) { active = null; activeRequestId = null }
    }
    engine = null
    engineUses = 0
    stuck = true
    log("generate.stuck", "id" to run.id, "model" to modelId)
    recordError("E_AI_STUCK", "A generation would not stop")
    setState("error", "stuck")
    return true
  }

  private fun reapZombie(run: Run) {
    scope.launch {
      mutex.withLock {
        if (zombieRun !== run) return@withLock
        zombieRun = null
        runCatching { run.conv.close() }
        runCatching { run.eng.close() }
        stuck = false
        if (lastErrorCode == "E_AI_STUCK") clearError()
        if (engine == null) { modelId = null; backend = null }
        log("model.unload", "reason" to "zombie_reaped", "id" to run.id)
        setState("unloaded", "zombie_reaped")
      }
    }
  }
}
