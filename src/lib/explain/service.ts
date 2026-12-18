// Runs explanations on the on-device model (docs/LLM_SPEC.md §4.3, amended by docs/LLM_CRITIQUE.md M6, M9, M13).
// The queue itself lives in engine.ts (pure, tested under Node); this file wires in the native module, AppState,
// settings and the scan store.
import { AppState } from 'react-native';

import Glint from '@glint';
import { settings } from '@/lib/settings';
import { store } from '@/lib/store';
import { buildRequest, cacheKey, hashKey, previewSentences, validate } from './core';
import { createExplainService } from './engine';

export { pickInstalled, SAMPLING } from './engine';

/** False when the JS bundle is newer than the native build (the AI functions are missing). */
export function aiAvailable(): boolean {
  return typeof (Glint as unknown as { aiStatus?: unknown }).aiStatus === 'function';
}

export function trace(step: string, kv: Record<string, string | number | boolean | null | undefined>): void {
  if (!aiAvailable()) return;
  try {
    Glint.aiTrace(step, Object.entries(kv).map(([k, v]) => `${k}=${String(v ?? '').replace(/\s+/g, '_')}`).join(' '));
  } catch {}
}

export const explainService = createExplainService({
  glint: Glint,
  core: { buildRequest, cacheKey, hashKey, previewSentences, validate },
  settings: () => settings.get(),
  onAppActive: (cb) => { AppState.addEventListener('change', (s) => { if (s === 'active') cb(); }); },
  isAppActive: () => AppState.currentState === 'active',
  onSessionCleared: (cb) => {
    store.subscribe(() => {
      const s = store.get();
      if (s.objects.length === 0 && !s.room && !s.network) cb();
    });
  },
});
