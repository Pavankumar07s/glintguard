import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';

import Glint from '@glint';

import type { CameraStatus } from './words';

/** How long the camera stays closed before "Restart camera" opens it again. */
const REST_MS = 300;
/** Opening takes about a second. After this long without a word something went wrong: offer "Restart camera". */
const SILENT_MS = 8000;

export type CameraLink = {
  status: CameraStatus;
  /** for GlintCameraView */
  active: boolean;
  onState: (state: string) => void;
  onError: (e: { closed?: boolean; retrying?: boolean }) => void;
  /** from scratch, for when it could not be reopened by itself (the native side tries twice) */
  restart: () => void;
};

/** Whether the camera is there. `wanted`: this screen is in front and needs it. `lens`: another one has to be opened first. */
export function useCamera(wanted: boolean, lens: 'back' | 'front' = 'back'): CameraLink {
  const [status, setStatus] = useState<CameraStatus>('starting');
  const [resting, setResting] = useState(false);
  const [was, setWas] = useState({ wanted, lens });
  if (was.wanted !== wanted || was.lens !== lens) {
    setWas({ wanted, lens });
    setStatus('starting'); // it was closed, or will be: not ready until it says so
  }
  useEffect(() => {
    if (!resting) return;
    const t = setTimeout(() => setResting(false), REST_MS);
    return () => clearTimeout(t);
  }, [resting]);
  useEffect(() => {
    // The native side closes the camera with the app, and opens it again by itself
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') setStatus('starting');
    });
    return () => sub.remove();
  }, []);
  // The clock runs only while the app is in front, because that is the only time the camera may open
  const waiting = wanted && !resting && status === 'starting';
  useEffect(() => {
    if (!waiting) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const follow = (s: string | null | undefined) => {
      clearTimeout(t);
      if (s === 'active') t = setTimeout(() => setStatus((x) => (x === 'starting' ? 'lost' : x)), SILENT_MS);
    };
    follow(AppState.currentState);
    const sub = AppState.addEventListener('change', follow);
    return () => {
      clearTimeout(t);
      sub.remove();
    };
  }, [waiting]);
  const onState = useCallback((state: string) => {
    if (state === 'ready') setStatus('ready');
  }, []);
  const onError = useCallback(({ closed, retrying }: { closed?: boolean; retrying?: boolean }) => {
    if (closed) setStatus(retrying ? 'retrying' : 'lost');
  }, []);
  const restart = useCallback(() => {
    setStatus('starting');
    setResting(true);
  }, []);
  return useMemo(() => ({ status, active: wanted && !resting, onState, onError, restart }), [onError, onState, restart, resting, status, wanted]);
}

/** Keeps the screen on while something runs that needs no touch. */
export function useAwake(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const hold = () => {
      try {
        Glint.darkWindow(null, true);
      } catch {
        // the screen may go off by itself: the scan is paused and saved then
      }
    };
    hold();
    // Going to the background lets go of it (GlintModule)
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') hold();
    });
    return () => {
      sub.remove();
      try {
        Glint.darkWindow(null, false);
      } catch {
        // nothing was held
      }
    };
  }, [on]);
}
