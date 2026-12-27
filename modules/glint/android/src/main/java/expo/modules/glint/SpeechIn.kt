package expo.modules.glint

import android.Manifest
import android.annotation.TargetApi
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.exception.CodedException

/**
 * Speech to text on the phone itself (Android 12+). There is no other way in here on purpose: without an on-device
 * recogniser the answer is "not available", never a recogniser that may use the network. Words are only sent to JS, never logged.
 *
 * One turn = startListening until one 'final' or one 'error'; the microphone is let go after both.
 * Everything runs on the main thread, as SpeechRecognizer demands.
 */
class SpeechIn(context: Context, private val emit: (Map<String, Any?>) -> Unit) {
  companion object {
    private const val READY_MS = 6000L
    private const val RESULT_MS = 6000L
    private const val TURN_MS = 60_000L
    private val LANG = Regex("[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*")

    fun available(ctx: Context): Boolean =
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx) }.getOrDefault(false)
  }

  private val app = context.applicationContext
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var turn = 0
  private val tooLong = Runnable { end("error", "code" to "timeout") }

  /** [lang]: such as en-IN; "" = the phone's language. */
  fun start(lang: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !available(app)) {
      throw CodedException("E_SPEECH_UNAVAILABLE", "This phone can't turn speech into text by itself", null)
    }
    if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      throw CodedException("E_SPEECH_PERMISSION", "The microphone is not allowed", null)
    }
    if (lang.isNotEmpty() && !LANG.matches(lang)) throw CodedException("E_SPEECH_LANGUAGE", "Not a language", null)
    cancel()
    val mine = ++turn
    val ask = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
      .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
    if (lang.isNotEmpty()) ask.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang.replace('_', '-'))
    try {
      recognizer = create().also {
        it.setRecognitionListener(Listener(mine))
        it.startListening(ask)
      }
    } catch (e: RuntimeException) { // UnsupportedOperationException, SecurityException
      release()
      throw CodedException("E_SPEECH_UNAVAILABLE", "This phone can't turn speech into text by itself", e)
    }
    main.postDelayed(tooLong, READY_MS)
  }

  @TargetApi(Build.VERSION_CODES.S)
  private fun create(): SpeechRecognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(app)

  /** The user has finished: what was said so far becomes the 'final' (or an 'error'). */
  fun stop() {
    val r = recognizer ?: return
    runCatching { r.stopListening() }
    main.removeCallbacks(tooLong)
    main.postDelayed(tooLong, RESULT_MS)
  }

  /** Lets go of the microphone and throws the words away; nothing more is sent. */
  fun cancel() {
    val r = recognizer ?: return
    runCatching { r.cancel() }
    release()
  }

  /** The app left the screen while listening. */
  fun background() {
    if (recognizer == null) return
    runCatching { recognizer?.cancel() }
    end("error", "code" to "stopped")
  }

  private fun release() {
    turn++ // late callbacks of the old recogniser are ignored
    main.removeCallbacks(tooLong)
    val r = recognizer ?: return
    recognizer = null
    main.post { runCatching { r.destroy() } } // not inside one of its own callbacks
  }

  private fun end(kind: String, vararg more: Pair<String, Any?>) {
    release()
    emit(mapOf("kind" to kind, *more))
  }

  private fun texts(b: Bundle?): List<String> =
    b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.filterNotNull()?.filter { it.isNotBlank() } ?: emptyList()

  private inner class Listener(private val mine: Int) : RecognitionListener {
    private inline fun now(block: () -> Unit) {
      if (mine == turn) block()
    }

    override fun onReadyForSpeech(params: Bundle?) = now {
      main.removeCallbacks(tooLong) // the recogniser itself gives up when nobody speaks; this is only if it never answers
      main.postDelayed(tooLong, TURN_MS)
      emit(mapOf("kind" to "ready"))
    }

    override fun onBeginningOfSpeech() {}

    // Decibels without a fixed range; about -2 (quiet) to 10 (loud) in practice. Only for the moving shape.
    override fun onRmsChanged(rmsdB: Float) = now {
      if (rmsdB.isFinite()) emit(mapOf("kind" to "level", "level" to ((rmsdB + 2f) / 12f).coerceIn(0f, 1f).toDouble()))
    }

    override fun onBufferReceived(buffer: ByteArray?) {}

    override fun onEndOfSpeech() = now {
      main.removeCallbacks(tooLong)
      main.postDelayed(tooLong, RESULT_MS)
      emit(mapOf("kind" to "end"))
    }

    override fun onPartialResults(partialResults: Bundle?) = now {
      texts(partialResults).firstOrNull()?.let { emit(mapOf("kind" to "partial", "text" to it)) }
      Unit
    }

    override fun onResults(results: Bundle?) = now {
      val all = texts(results)
      if (all.isEmpty()) end("error", "code" to "no-match") else end("final", "text" to all.first(), "alternatives" to all.drop(1))
    }

    override fun onError(error: Int) = now { end("error", "code" to codeOf(error)) }

    override fun onEvent(eventType: Int, params: Bundle?) {}
  }

  private fun codeOf(error: Int): String = when (error) {
    SpeechRecognizer.ERROR_NO_MATCH -> "no-match"
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-speech"
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
    SpeechRecognizer.ERROR_AUDIO -> "microphone"
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> "busy"
    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "language"
    else -> "failed"
  }
}
