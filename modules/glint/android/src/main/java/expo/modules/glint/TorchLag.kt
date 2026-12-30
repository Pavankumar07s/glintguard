package expo.modules.glint

/**
 * How many frames after a request the torch really switches.
 *
 * Phones that promise per-frame control still promise it for the sensor, not for the LED, so the lag is always
 * measured. Each candidate lag is scored by how much brighter its "lit" frames are than its "unlit" ones. Several
 * neighbouring lags tie, because [keep] drops the frames next to a switch: 0 wins when it is as good as the best
 * (every scan so far on the A52s), otherwise the middle of the tied run, which is the true lag.
 */
object TorchLag {
  /** A lag this close to the best contrast counts as tied with it. */
  private const val TIED = 0.9f
  /** Below this (mean luma, 0..255) the torch does not visibly change the picture, so there is no lag to measure. */
  const val MIN_CONTRAST = 1.0f

  class Result(val lag: Int, val contrast: Float, val contrastAtZero: Float, val best: Float) {
    val usable get() = best >= MIN_CONTRAST
  }

  /** [samples]: (phase in the burst, mean luma). The first [run] phases of the 2*[run] long burst ask for the torch. */
  fun estimate(samples: List<Pair<Int, Float>>, run: Int, keep: (Int) -> Boolean): Result {
    val period = 2 * run
    val s = FloatArray(period) { contrast(samples, it, run, keep) }
    var b = 0
    for (i in 1 until period) if (s[i] > s[b]) b = i
    val best = s[b]
    val lag = when {
      best < MIN_CONTRAST || s[0] >= TIED * best -> 0
      else -> {
        // lags are circular: period - 1, 0 and 1 are neighbours
        var before = 0
        var after = 0
        while (before + after < period - 1 && s[(b - before - 1 + period) % period] >= TIED * best) before++
        while (before + after < period - 1 && s[(b + after + 1) % period] >= TIED * best) after++
        (b - before + (before + after) / 2 + period) % period
      }
    }
    return Result(lag, s[lag], s[0], best)
  }

  private fun contrast(samples: List<Pair<Int, Float>>, lag: Int, run: Int, keep: (Int) -> Boolean): Float {
    val period = 2 * run
    var on = 0f; var nOn = 0; var off = 0f; var nOff = 0
    for ((p, luma) in samples) {
      val ph = ((p - lag) % period + period) % period
      if (!keep(ph % run)) continue
      if (ph < run) { on += luma; nOn++ } else { off += luma; nOff++ }
    }
    return if (nOn > 0 && nOff > 0) on / nOn - off / nOff else -1e9f
  }
}
