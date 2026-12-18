// React hook over explainService (docs/LLM_SPEC.md §4.4, signature from docs/LLM_CRITIQUE.md M9).
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';

import { useSettings } from '@/lib/settings';
import { factsKey, hashKey } from './core';
import { explainService } from './service';
import type { ExplainState, Explained } from './types';

const EMPTY: ExplainState = {
  text: '', template: '', source: 'template', status: 'off', modelName: null, modelId: null, detail: null, errorCode: null,
};

/**
 * The explanation for whatever `make` builds. `make` runs on every render (it is cheap); the request is keyed by
 * the facts, so a rename or new data starts a new one (critique M9). Runs while the screen is focused and is
 * cancelled on blur or unmount. `scope` only labels the trace. `make` returning null gives an empty state.
 */
export function useExplanation(make: () => Explained | null, scope?: string): ExplainState {
  const ex = make();
  // the facts decide the model's text; the template may also differ (the caveat varies by spot id)
  const key = ex ? `${factsKey(ex.facts)}|${hashKey(ex.text)}` : null;
  const exRef = useRef(ex);
  exRef.current = ex;
  const { aiExplain, aiModel, aiGpu } = useSettings();
  const conf = `${aiExplain}|${aiModel}|${aiGpu}`;

  const initial = useMemo(() => (exRef.current ? explainService.peek(exRef.current) : EMPTY), [key, conf]);
  const [live, setLive] = useState<{ key: string; s: ExplainState } | null>(null);

  useFocusEffect(
    useCallback(() => {
      const e = exRef.current;
      if (!e || !key) return undefined;
      const k = `${key}|${conf}`;
      return explainService.request(e, (s) => setLive({ key: k, s }), scope);
    }, [key, conf, scope]),
  );

  return live && live.key === `${key}|${conf}` ? live.s : initial;
}
