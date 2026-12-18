// Model management for Settings and the AI card (docs/LLM_SPEC.md §4.4, §5.5, amended by docs/LLM_CRITIQUE.md
// M7, M13, minor 16 and 21).
import { useCallback, useEffect, useState } from 'react';

import Glint, {
  type AiDownloadEvent, type AiGenerateResult, type AiModelId, type AiModelInfo, type AiStatus,
} from '@glint';
import { settings } from '@/lib/settings';
import { buildRequest, coreCheck, spotTemplate, validate } from './core';
import { aiAvailable, explainService, SAMPLING, trace } from './service';
import type { SpotLike, Verdict } from './types';

export const formatMB = (b: number) => `${Math.round(b / 1e6)} MB`;
export const DEV_SIDELOAD_PORT = 8765;

const codeOf = (e: unknown): string | null => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : null;
};

/** An Error with a native-style `code`, so errorText() and callers treat it like a CodedException. */
function coded(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

/** User copy for E_AI_* errors (spec §5.5, critique M7 and M13). */
export function errorText(e: unknown): string {
  const code = typeof e === 'string' && e.startsWith('E_AI_') ? e : codeOf(e);
  const msg = e instanceof Error ? e.message : '';
  switch (code) {
    case 'E_AI_NO_SPACE': {
      const mb = msg.match(/(\d+)\s*MB/i)?.[1];
      return mb
        ? `Not enough free space. Free up about ${mb} MB and try again.`
        : 'Not enough free space. Free up some space and try again.';
    }
    case 'E_AI_CHECKSUM': return 'The download was damaged and was removed. Try again.';
    case 'E_AI_DOWNLOAD': return 'Download stopped. Keep GlintGuard open while it downloads, then tap Resume to continue.';
    case 'E_AI_URL': return 'The download address didn’t work. Check the connection and try again.';
    case 'E_AI_CANCELLED': return 'Paused. Tap Resume to continue.';
    case 'E_AI_UNSUPPORTED': return 'This phone can’t run the on-device model.';
    case 'E_AI_LOW_MEMORY': return 'Not enough free memory right now. Close other apps and try again.';
    case 'E_AI_STUCK': return 'Restart GlintGuard to use the on-device model again.';
    case 'E_AI_BUSY': return 'A download is already running.';
    case 'E_AI_NO_MODEL': return 'The on-device model isn’t on this phone yet.';
    default: return 'Something went wrong with the on-device model.';
  }
}

function readStatus(): AiStatus | null {
  if (!aiAvailable()) return null;
  try { return Glint.aiStatus(); } catch { return null; }
}

/** Live model status: refreshed on download and engine events; `progress` is the latest download event. */
export function useAiStatus(): { status: AiStatus | null; progress: AiDownloadEvent | null; refresh(): void } {
  const [status, setStatus] = useState<AiStatus | null>(readStatus);
  const [progress, setProgress] = useState<AiDownloadEvent | null>(null);
  const refresh = useCallback(() => setStatus(readStatus()), []);
  useEffect(() => {
    if (!aiAvailable()) return undefined;
    const subs = [
      Glint.addListener('onAiDownload', (e) => {
        setProgress(e);
        if (e.state !== 'downloading') refresh();
      }),
      Glint.addListener('onAiState', () => refresh()),
    ];
    refresh();
    return () => subs.forEach((s) => s.remove());
  }, [refresh]);
  return { status, progress, refresh };
}

/** A fixed look-closer spot, the same on every run, so self-test numbers compare across phones. */
const SELFTEST_SPOT: SpotLike = {
  id: 1, band: 'look_closer', reasons: [],
  features: {
    torchGain: 140, driftPx: 1.2, persistence: 0.8, viewsSeen: 4, viewsTotal: 5, areaPx: 9, circularity: 0.82,
    unlitLevel: 22, shape: 0.9, regionPx: 9, peak: 190, isolation: 1, crowd: 0, instability: 0.08,
  },
};

/** Runs the pure-core checks under Hermes and logs GLINT_AI_CORECHECK (critique minor 16). */
export function runCoreCheck(): ReturnType<typeof coreCheck> {
  const r = coreCheck();
  console.log(`GLINT_AI_CORECHECK ok=${r.ok} pass=${r.pass}/${r.total} failed=${r.failed.join(',')}`);
  trace('selftest.core', { ok: r.ok, pass: `${r.pass}/${r.total}`, failed: r.failed.join(',') || 'none' });
  return r;
}

export const aiActions = {
  /** The stored model if the catalog still has it (critique minor 21), else the recommended one, else the first. */
  selectedModel(s: AiStatus): AiModelInfo {
    const id = settings.get().aiModel;
    return (s.models.find((m) => m.id === id) ?? s.models.find((m) => m.recommended) ?? s.models[0]) as AiModelInfo;
  },
  /** Resolves when the file is verified. A cancel is a pause, so E_AI_CANCELLED resolves too (critique minor 21). */
  async download(id: AiModelId, sourceUrl?: string): Promise<void> {
    if (!aiAvailable()) throw coded('E_AI_UNSUPPORTED', 'This build has no on-device model support');
    try {
      await Glint.aiDownload(id, sourceUrl ?? null);
    } catch (e) {
      if (codeOf(e) === 'E_AI_CANCELLED') return;
      throw e;
    }
  },
  cancelDownload(): void {
    if (!aiAvailable()) return;
    try { Glint.aiCancelDownload(); } catch {}
  },
  async remove(id: AiModelId): Promise<void> {
    if (!aiAvailable()) return;
    explainService.cancelAll();
    explainService.clearCache();
    await Glint.aiDelete(id);
  },
  /** Validator and sanitizer checks on the phone's JS engine; logs GLINT_AI_CORECHECK. */
  coreCheck: runCoreCheck,
  /** One generation on a fixed spot; logs GLINT_AI_SELFTEST {json}. Rejects with a coded error. */
  async selfTest(): Promise<{ result: AiGenerateResult; verdict: Verdict }> {
    if (!aiAvailable()) throw coded('E_AI_UNSUPPORTED', 'This build has no on-device model support');
    const st = Glint.aiStatus();
    if (!st.supported) throw coded('E_AI_UNSUPPORTED', 'Not supported on this phone');
    const sel = aiActions.selectedModel(st);
    const m = sel && sel.installed ? sel : st.models.find((x) => x.installed);
    if (!m) throw coded('E_AI_NO_MODEL', 'No model installed');
    explainService.cancelAll();
    const ex = spotTemplate(SELFTEST_SPOT, { source: 'object', objectName: 'Desk lamp', index: 1 });
    const preferGpu = settings.get().aiGpu && m.gpu;
    const result = await Glint.aiGenerate({
      requestId: `selftest-${Date.now().toString(36)}`, modelId: m.id, preferGpu,
      ...buildRequest(ex.facts, m.fewShot), ...SAMPLING,
    });
    const verdict = validate(result.text, ex.facts);
    console.log(`GLINT_AI_SELFTEST ${JSON.stringify({
      model: result.modelId, backend: result.backend, preferGpu, finish: result.finish, loadMs: result.loadMs,
      firstTokenMs: result.firstTokenMs, totalMs: result.totalMs, promptTokens: result.promptTokens,
      outputChunks: result.outputChunks, decodeTokPerSec: result.decodeTokPerSec,
      ok: verdict.ok, ...(verdict.ok ? { repairs: verdict.repairs } : { reason: verdict.reason }), text: result.text,
    })}`);
    trace('selftest.generate', {
      model: result.modelId, backend: result.backend, ok: verdict.ok, first_ms: result.firstTokenMs, total_ms: result.totalMs,
      tps: result.decodeTokPerSec >= 0 ? result.decodeTokPerSec.toFixed(1) : -1, reason: verdict.ok ? 'none' : verdict.reason,
    });
    return { result, verdict };
  },
};
