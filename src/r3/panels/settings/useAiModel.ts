import { useEffect, useRef, useState } from 'react';

import Glint, { type AiDownloadEvent, type AiModelId, type AiModelInfo } from '@glint';
import { aiActions, aiAvailable, errorText, useAiStatus } from '@/lib/explain';
import { settings, useSettings } from '@/lib/settings';

import { type AiView, aiView, codeOf } from './states';

/** Asked when it is pressed: the status can be older than a change from Wi-Fi to mobile data. */
function meteredNow(fallback: boolean): boolean {
  try {
    return Glint.aiStatus().metered;
  } catch {
    return fallback;
  }
}

export type AiModel = {
  view: AiView;
  models: readonly AiModelInfo[];
  /** true = on a connection that may cost money: ask first */
  metered: () => boolean;
  /** Goes on when the panel closes, and shows here again when it opens. */
  download: () => void;
  cancel: () => void;
  /** the model, or half of one */
  remove: (half: boolean) => void;
};

/** The model of the on-device AI, as in the old Settings (src/app/settings.tsx): its state and what can be done with it. */
export function useAiModel(): AiModel {
  const { aiModel, aiExplain } = useSettings();
  const { status, progress, refresh } = useAiStatus();
  const [starting, setStarting] = useState<AiModelId | null>(null);
  const [failed, setFailed] = useState<{ modelId: AiModelId; e: unknown } | null>(null);
  /** the last event the user has moved past: its error is no longer news */
  const [seen, setSeen] = useState<AiDownloadEvent | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (progress && progress.state !== 'downloading') refresh();
  }, [progress, refresh]);
  // A stored choice the app no longer has
  useEffect(() => {
    if (status && aiModel !== null && !status.models.some((m) => m.id === aiModel)) settings.set({ aiModel: null });
  }, [status, aiModel]);

  const told = progress?.state === 'error' && progress !== seen
    ? { modelId: progress.modelId, text: errorText(Object.assign(new Error(progress.error ?? ''), { code: progress.code })) } : null;
  const view = aiView({
    available: aiAvailable(), status, chosen: aiModel, explain: aiExplain, progress, starting,
    error: failed ? { modelId: failed.modelId, text: errorText(failed.e) } : told,
  });
  const id = view.model?.id;

  const download = async () => {
    if (!id || busy.current) return;
    busy.current = true;
    setFailed(null);
    setSeen(progress);
    setStarting(id);
    try {
      await aiActions.download(id);
    } catch (e) {
      if (codeOf(e) !== 'E_AI_CANCELLED') setFailed({ modelId: id, e }); // cancelled is only paused
    } finally {
      busy.current = false;
      setStarting(null);
      refresh();
    }
  };
  const remove = async (half: boolean) => {
    if (!id) return;
    setFailed(null);
    setSeen(progress);
    try {
      // Half a file is not a model: the explanations that are there stay
      if (half) await Glint.aiDelete(id);
      else await aiActions.remove(id);
    } catch (e) {
      setFailed({ modelId: id, e });
    }
    refresh();
  };
  return {
    view, models: status?.models ?? [], metered: () => meteredNow(!!status?.metered), download: () => void download(), cancel: () => aiActions.cancelDownload(), remove: (half) => void remove(half),
  };
}
