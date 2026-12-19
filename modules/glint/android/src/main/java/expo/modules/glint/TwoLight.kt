package expo.modules.glint

import kotlin.random.Random

/**
 * Two-light lens test: the plan, frame labels and latency fit (docs/TWO_LIGHT.md §4). Pure logic, mirrored by
 * tools/twolight.py. The OpenCV analysis of the finished cycles lives in TwoLightAnalyzer.kt.
 */

/** One planned screen state. cycle -1 = SYNC. role 'N' near, 'F' far, 'D' dark. */
data class TlStep(val light: TlLight, val holdMs: Int, val cycle: Int, val role: Char)

/** Clean frame record (luma and gyro), used for the latency fit, luma checks and the export. */
data class TlFrame(val ts: Long, val spanNs: Long, val meanLin: Float, val speed: Double, val ax: Double, val ay: Double,
                   val az: Double = 0.0)

data class LatencyFit(val latencyNs: Long, val contrast: Float, val litMean: Float, val darkMean: Float, val plateauMs: IntArray)

/**
 * Means over one cycle's clean frames, linear light ×4 (ShortArray, sensor orientation, work size).
 * dark1 / dark2 are the cycle's two dark steps, kept apart so a light on in only one of them still counts (review 23).
 * gyroShiftPx = [dx, dy]: the gyro-predicted shift that moves the F mean onto the N mean (position in N minus
 * position in F), work px, sensor axes, the same sign as the registration shift in tools/twolight.py (review 5).
 * The sign is derived from the geometry, not yet measured on a phone.
 */
class TlCycle(val index: Int, val near: ShortArray, val far: ShortArray, val dark1: ShortArray, val dark2: ShortArray,
              val nN: Int, val nF: Int, val nD: Int, val gyroDeg: Double, val gyroShiftPx: FloatArray)

object TwoLightPlan {
  const val SYNC_STEPS = 3

  /** SYNC (BLACK 300, NEAR 300, BLACK 500), then maxCycles cycles N D F D, odd cycles F D N D. Dark steps get a
   *  random 0-60 ms extra each (review 23), so a ~1 Hz blinker can't phase-lock with the near steps. */
  fun steps(o: GlintCamera.TwoLightOptions, rnd: Random = Random(System.nanoTime())): List<TlStep> {
    val out = ArrayList<TlStep>()
    out.add(TlStep(TlLight.BLACK, 300, -1, 'D'))
    out.add(TlStep(TlLight.NEAR, 300, -1, 'N'))
    out.add(TlStep(TlLight.BLACK, 500, -1, 'D'))
    for (c in 0 until o.maxCycles) {
      val first = if (c % 2 == 0) TlLight.NEAR else TlLight.FAR
      val second = if (c % 2 == 0) TlLight.FAR else TlLight.NEAR
      out.add(TlStep(first, o.litMs, c, if (first == TlLight.NEAR) 'N' else 'F'))
      out.add(TlStep(TlLight.BLACK, o.darkMs + rnd.nextInt(0, 61), c, 'D'))
      out.add(TlStep(second, o.litMs, c, if (second == TlLight.NEAR) 'N' else 'F'))
      out.add(TlStep(TlLight.BLACK, o.darkMs + rnd.nextInt(0, 61), c, 'D'))
    }
    return out
  }

  /** 0..3 inside its cycle (1 = first dark step D1, 3 = D2); -1 for SYNC. */
  fun posInCycle(step: Int): Int = if (step < SYNC_STEPS) -1 else (step - SYNC_STEPS) % 4
}

object TwoLightLabel {
  /**
   * The step a frame belongs to, or -1. Span [ts, ts + spanNs] (spanNs = skew + exposure) must sit inside
   * [c_i + L + M, end_i + L - M], with end_i = min(c_i + hold_i, next recorded change). The planned hold is a safe
   * upper bound (Choreographer is only ever late); the next change bounds a step cut short by finishSequence.
   * [changes] must be in time order; holds (step -1) only count as "next change".
   */
  fun label(ts: Long, spanNs: Long, changes: List<TlChange>, steps: List<TlStep>, latencyNs: Long, marginNs: Long): Int {
    var k = -1
    for (j in changes.indices) {
      val c = changes[j]
      if (c.tNs + latencyNs <= ts - marginNs) k = j else break
    }
    if (k < 0) return -1
    val c = changes[k]
    if (c.step < 0 || c.step >= steps.size) return -1
    var end = c.tNs + steps[c.step].holdMs * 1_000_000L
    if (k + 1 < changes.size) end = minOf(end, changes[k + 1].tNs)
    return if (ts + spanNs + marginNs <= end + latencyNs) c.step else -1
  }

  /**
   * contrast(L) = mean(meanLin of frames labelled N) - mean(frames labelled D), each needing >= 2 frames, for L from
   * fromMs to toMs in 4 ms steps. Returns the middle of the plateau within 2% of the maximum.
   */
  fun fitLatency(frames: List<TlFrame>, changes: List<TlChange>, steps: List<TlStep>, marginNs: Long, fromMs: Int, toMs: Int): LatencyFit {
    val ls = ArrayList<Int>(); val cs = ArrayList<Float>(); val lit = ArrayList<Float>(); val dk = ArrayList<Float>()
    var L = fromMs
    while (L <= toMs) {
      var sn = 0.0; var nn = 0; var sd = 0.0; var nd = 0
      for (f in frames) {
        val s = label(f.ts, f.spanNs, changes, steps, L * 1_000_000L, marginNs)
        if (s < 0) continue
        when (steps[s].role) { 'N' -> { sn += f.meanLin; nn++ }; 'D' -> { sd += f.meanLin; nd++ } }
      }
      ls.add(L)
      if (nn >= 2 && nd >= 2) { cs.add((sn / nn - sd / nd).toFloat()); lit.add((sn / nn).toFloat()); dk.add((sd / nd).toFloat()) }
      else { cs.add(Float.NEGATIVE_INFINITY); lit.add(0f); dk.add(0f) }
      L += 4
    }
    var best = -1
    for (i in cs.indices) if (cs[i].isFinite() && (best < 0 || cs[i] > cs[best])) best = i
    if (best < 0) return LatencyFit(0L, 0f, 0f, 0f, intArrayOf(0, 0))
    val thr = cs[best] - 0.02f * kotlin.math.abs(cs[best])
    var a = best; var b = best
    while (a > 0 && cs[a - 1] >= thr) a--
    while (b < cs.size - 1 && cs[b + 1] >= thr) b++
    val mid = (a + b) / 2
    return LatencyFit(ls[mid] * 1_000_000L, cs[mid], lit[mid], dk[mid], intArrayOf(ls[a], ls[b]))
  }

  /**
   * Mirrors tools/twolight.py refine_latency: inside the SYNC plateau [fit.plateauMs], the L (1 ms grid) whose
   * two-level model D + (N - D)·litFraction best explains every SYNC frame, including the ones that straddle a change.
   * The plain plateau middle is only good to about half a frame interval (±17 ms at 30 fps), which would trip the
   * review 16 refit check. exposureNs is the locked exposure; each frame's skew is its span minus that.
   * Returns the input fit unchanged when it can't refine.
   */
  fun refineLatency(fit: LatencyFit, frames: List<TlFrame>, changes: List<TlChange>, steps: List<TlStep>, exposureNs: Long): LatencyFit {
    if (fit.litMean <= fit.darkMean || exposureNs <= 0L) return fit
    val sync = steps.indices.filter { steps[it].cycle == -1 }
    if (sync.isEmpty()) return fit
    fun changeOf(step: Int) = changes.indexOfFirst { it.step == step }
    fun endOf(k: Int, step: Int) = if (k + 1 < changes.size) changes[k + 1].tNs else changes[k].tNs + steps[step].holdMs * 1_000_000L
    val k0 = changeOf(sync.first()); val kl = changeOf(sync.last())
    if (k0 < 0 || kl < 0) return fit
    val tFirst = changes[k0].tNs
    val tEnd = endOf(kl, sync.last())
    val lit = sync.filter { steps[it].role == 'N' }.mapNotNull { s ->
      val k = changeOf(s); if (k < 0) null else changes[k].tNs to endOf(k, s)
    }
    if (lit.isEmpty()) return fit
    val e = exposureNs.toDouble()
    var bestL = Int.MIN_VALUE; var bestErr = Double.MAX_VALUE
    for (L in fit.plateauMs[0]..fit.plateauMs[1]) {
      val ln = L * 1_000_000L
      var err = 0.0; var n = 0
      for (f in frames) {
        if (f.ts < tFirst + ln || f.ts + f.spanNs > tEnd + ln) continue
        val skew = (f.spanNs - exposureNs).coerceAtLeast(0L).toDouble()
        // share of the central 50% rows' exposure ([ts + r·skew, +E], r in 0.25..0.75) inside the lit steps
        var tot = 0.0
        for (r in doubleArrayOf(0.25, 0.375, 0.5, 0.625, 0.75)) {
          val a = f.ts + r * skew
          for ((t0, t1) in lit) tot += maxOf(0.0, minOf(a + e, (t1 + ln).toDouble()) - maxOf(a, (t0 + ln).toDouble())) / e
        }
        val pred = fit.darkMean + (fit.litMean - fit.darkMean) * (tot / 5)
        err += (f.meanLin - pred) * (f.meanLin - pred)
        n++
      }
      if (n > 0 && err < bestErr) { bestErr = err; bestL = L }
    }
    return if (bestL == Int.MIN_VALUE) fit else fit.copy(latencyNs = bestL * 1_000_000L)
  }
}
