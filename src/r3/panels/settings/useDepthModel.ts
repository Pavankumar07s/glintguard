import { useCallback, useEffect, useRef, useState } from 'react';

import Glint from '@glint';
import { errorText } from '@/lib/explain';

import { codeOf, type DepthDownload, type DepthStatus, depthView } from './states';
import type { AiModel } from './useAiModel';

const available = typeof Glint.depthStatus === 'function';
function read(): DepthStatus | null {
  try {
    return available ? Glint.depthStatus() : null;
  } catch {
    return null;
  }
}

export type DepthModel = Omit<AiModel, 'models'>;

/** The depth model (docs/ROOM3D.md), with the steps and the rules of useAiModel. The phone downloads one file at a time, of either. */
export function useDepthModel(): DepthModel {
  const [status, setStatus] = useState(read);
  const [progress, setProgress] = useState<DepthDownload | null>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  /** the last event the user has moved past: its error is no longer news */
  const [seen, setSeen] = useState<DepthDownload | null>(null);
  const busy = useRef(false);
  const refresh = useCallback(() => setStatus(read()), []);

  useEffect(() => {
    if (!available) return undefined;
    const sub = Glint.addListener('onDepthDownload', (e) => {
      setProgress(e);
      if (e.state !== 'downloading') refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  const told = progress?.state === 'error' && progress !== seen ? errorText(Object.assign(new Error(progress.error ?? ''), { code: progress.code })) : null;
  const view = depthView({ available, status, progress, starting, error: failed ? errorText(failed) : told });

  const download = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailed(null);
    setSeen(progress);
    setStarting(true);
    try {
      await Glint.downloadDepth(null);
    } catch (e) {
      if (codeOf(e) !== 'E_AI_CANCELLED') setFailed(e); // cancelled is only paused
    } finally {
      busy.current = false;
      setStarting(false);
      refresh();
    }
  };
  const remove = async () => {
    setFailed(null);
    setSeen(progress);
    try {
      await Glint.deleteDepth();
    } catch (e) {
      setFailed(e);
    }
    refresh();
  };
  return {
    view, metered: () => read()?.metered ?? !!status?.metered, download: () => void download(), remove: () => void remove(),
    cancel: () => {
      try {
        Glint.cancelDepthDownload();
      } catch { /* it ended by itself */ }
    },
  };
}
