package expo.modules.glint

import android.app.ActivityManager
import android.content.Context
import expo.modules.kotlin.exception.CodedException

/**
 * One downloadable on-device model (docs/LLM_SPEC.md §2.1, amended by docs/LLM_CRITIQUE.md M11/M12, minor 6/17).
 * The catalog is the single source of truth; TS reads it through aiStatus().models.
 */
data class ModelSpec(
  val id: String,
  val name: String,
  val maker: String,
  val file: String,
  /** Commit-pinned Hugging Face URL. The signed CDN URL it redirects to is never stored. */
  val url: String,
  val bytes: Long,
  val sha256: String,
  val license: String,
  val licenseUrl: String,
  /** The prompt builder sends few-shot turns only when true (cheap for 350M, too slow a prefill for 1.2B). */
  val fewShot: Boolean,
  /** The file also runs on the GPU backend (the UI shows the GPU switch only when true). */
  val gpu: Boolean,
  /** EngineConfig.maxNumTokens: prompt + few-shot + output must fit (minor 6: 1536 for both). */
  val maxNumTokens: Int = 1536,
  /** Recreate the Engine for every request (M12: cross-conversation ShortConv state, #3165). Override: pref ai.fresh.<id>. */
  val freshEngine: Boolean = false,
  /** Qwen contingency only: ConversationConfig(thinkingConfig = ThinkingConfig(enableThinking = false)) (minor 17). */
  val thinkingOff: Boolean = false,
)

object ModelCatalog {
  /** Phones reporting at least 9.5 GiB (a 12 GB phone reports ~10.4-11.5 GiB) get the Detailed model by default (M10). */
  const val BIG_RAM = 19L shl 29

  private const val LFM_LICENSE = "LFM Open License v1.0"

  val all: List<ModelSpec> = listOf(
    ModelSpec(
      id = "lfm25-350m-q8",
      name = "LFM2.5 350M",
      maker = "Liquid AI",
      file = "LFM2.5-350M_int8.litertlm",
      url = "https://huggingface.co/litert-community/LFM2.5-350M/resolve/a51120746117f97216916a3302e10987c577170e/LFM2.5-350M_int8.litertlm",
      bytes = 403_734_528L,
      sha256 = "5666ce3b783fe378c5198c3b6bda1c10518713354f125888643c7bffea80d648",
      license = LFM_LICENSE,
      licenseUrl = "https://huggingface.co/litert-community/LFM2.5-350M/blob/main/LICENSE",
      fewShot = true,
      // The card lists the int8 file as running on the GPU with LiteRT-LM 0.20.0; the smoke test guards it anyway.
      gpu = true,
      // Re-exported 2026-12-13 to clear ShortConv state at conversation start; passed the shared-Engine test.
      freshEngine = false,
    ),
    ModelSpec(
      id = "lfm25-1.2b-q4",
      name = "LFM2.5 1.2B",
      maker = "Liquid AI",
      // M11: the _v0200 export runs on CPU and GPU. CPU-only contingency (same commit):
      //   LFM2.5-1.2B-Instruct_int4.litertlm, 736015744 B, sha256 e904729a8a8a0160658cb7cd22992e270a0547c05cc45b08c47ece5c0e29425b
      file = "LFM2.5-1.2B-Instruct_int4_v0200.litertlm",
      url = "https://huggingface.co/litert-community/LFM2.5-1.2B-Instruct/resolve/7a6204d4189f9ee83f20ed380007194866c3b94f/LFM2.5-1.2B-Instruct_int4_v0200.litertlm",
      bytes = 737_427_456L,
      sha256 = "44d1e3d002b84f68fe22ebd5605499d5b4dcfa721f9db0160db1ec7d2519591e",
      license = LFM_LICENSE,
      licenseUrl = "https://huggingface.co/litert-community/LFM2.5-1.2B-Instruct/blob/main/LICENSE",
      fewShot = false,
      gpu = true,
      // M12: the card says "one Engine per conversation" and the shared Engine was never validated for this file.
      // Safe default until T11 shows byte-identical output on a reused Engine (then set false or pref ai.fresh.lfm25-1.2b-q4=0).
      freshEngine = true,
    ),
    // Contingency (not in the UI; AiModelId would need the id too). Apache-2.0.
    // ModelSpec(
    //   id = "qwen3-0.6b-q4", name = "Qwen3 0.6B", maker = "Alibaba Qwen",
    //   file = "Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm",
    //   url = "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/8d42ab5f1db14cad987fac57aeb17d070f9e180d/Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm",
    //   bytes = 343_490_560L, sha256 = "bf1aba9ce8d963124407353c6aa4cbf72eba78db21ae133de983eac672ce83e0",
    //   license = "Apache-2.0", licenseUrl = "https://huggingface.co/litert-community/Qwen3-0.6B",
    //   fewShot = true, gpu = false, thinkingOff = true,
    // ),
  )

  /**
   * Not a language model, so not in [all]: how far things are in a view ([DepthModel]). JS sees it only through depthStatus().
   * bytes and sha256 as Hugging Face states them for this commit; the phone checks both.
   */
  val depth = ModelSpec(
    id = "depth-anything-3-small",
    name = "Depth Anything 3 Small",
    maker = "ByteDance",
    file = "da3_small_gpu_fp16.tflite",
    url = "https://huggingface.co/litert-community/Depth-Anything-3-Small/resolve/73843a93dbbb9fc054358d8307f7d493ee3fd82c/da3_small_gpu_fp16.tflite",
    bytes = 55_035_456L,
    sha256 = "e170369a72ba1bba7486a4d2de555639fccd0595a9bb5b5349f7733ed4aebd1f",
    license = "Apache-2.0",
    licenseUrl = "https://huggingface.co/litert-community/Depth-Anything-3-Small",
    fewShot = false,
    gpu = true,
  )

  fun get(id: String): ModelSpec =
    all.firstOrNull { it.id == id } ?: throw CodedException("E_AI_MODEL_ID", "Unknown model $id", null)

  fun totalRam(ctx: Context): Long {
    val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    return ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }.totalMem
  }

  fun bigRam(ctx: Context): Boolean = totalRam(ctx) >= BIG_RAM

  fun recommendedId(ctx: Context): String = if (bigRam(ctx)) "lfm25-1.2b-q4" else "lfm25-350m-q8"
}
