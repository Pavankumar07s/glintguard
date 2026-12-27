import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import Glint from '@glint';
import { type Cam, type MatrixSample, pushMatrix } from '@/lib/findRing';

import { headingOf } from '../data';
import type { Heading } from '../data/types';

export type FacingNow = { t: number; bearing: number; elevation: number; matrix: number[] };

/**
 * Which way the phone points, about 20 times a second. One object that is read when something is drawn, so a turn doesn't
 * render the screen. `available` null = not asked yet.
 */
export type Direction = {
  now: FacingNow | null;
  history: MatrixSample[];
  available: boolean | null;
  /** a bearing with the orientation session it belongs to; null = no sensor */
  heading: (bearing: number, epoch?: number) => Heading | null;
};

// The native tracker is one switch for the whole app, and one screen can open before the other has gone.
let users = 0;
let missing = false;
/** This phone was asked, and has no sensor to tell which way it is turning. False also means: not asked yet. */
export const noGyro = () => missing;
function hold(): { info: ReturnType<typeof Glint.startOrientation>; release: () => void } {
  const info = Glint.startOrientation();
  missing = !info.available;
  users++;
  return {
    info,
    release: () => {
      users--;
      if (users === 0) Glint.stopOrientation();
    },
  };
}

/**
 * Follows the phone while `active` and while the app is in front. The native side keeps the session for 15 minutes more, so
 * directions stay comparable over a short interruption.
 */
export function useDirection(active: boolean, onFacing?: (f: FacingNow, d: Direction) => void): Direction {
  const [live] = useState(() => {
    let epoch: number | undefined;
    const d: Direction & { setEpoch: (e: number) => void } = {
      now: null, history: [], available: null,
      heading: (bearing, e = epoch) => headingOf(bearing, e),
      setEpoch: (e) => {
        epoch = e;
      },
    };
    return d;
  });
  const latest = useRef(onFacing);
  useEffect(() => {
    latest.current = onFacing;
  });

  useEffect(() => {
    if (!active) return;
    let stop: (() => void) | null = null;
    const start = () => {
      if (stop) return;
      const { info, release } = hold();
      Object.assign(live, { available: info.available });
      live.setEpoch(info.epoch);
      const sub = Glint.addListener('onOrientation', ({ bearing, elevation, matrix }) => {
        const f: FacingNow = { t: performance.now(), bearing, elevation, matrix };
        Object.assign(live, { now: f, history: pushMatrix(live.history, { t: f.t, m: matrix }) });
        latest.current?.(f, live);
      });
      stop = () => {
        sub.remove();
        release();
        Object.assign(live, { now: null, history: [] });
        stop = null;
      };
    };
    start();
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') start();
      else if (s === 'background') stop?.();
    });
    return () => {
      app.remove();
      stop?.();
    };
  }, [active, live]);
  return live;
}

/**
 * How directions land on the preview at 1x. The native side tells it when a room scan starts; it belongs to the phone, so
 * "Take me there" can use it afterwards. Null = no room was scanned since the app was started.
 */
export const optics: { now: Required<Cam> | null } = { now: null };
