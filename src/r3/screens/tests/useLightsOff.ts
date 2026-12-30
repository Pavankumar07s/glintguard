import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import Glint, { type DarkEvent, type GlintCameraViewRef } from '@glint';
import {
  abort, type Action, analyze, DT, type EndReason, guardsFor, liveSites, type Phase, REASONS, type Run, startRun, step, type StepInput, type Verdict,
} from '@/lib/darkTrigger';

import { TESTS } from '../../data/copy';
import { buzz, fx } from '../../fx';
import { sayAbout, stopTalking } from '../../voice';
import { curly } from './TestFrame';

export type LightsOffStep = { kind: 'intro' } | { kind: 'run'; phase: Phase; already: boolean } | { kind: 'answer'; verdict: Verdict } | { kind: 'stopped'; why: string };
type Point = { x: number; y: number };

const HAPTIC = { tick: 'tick', step: 'detent', done: 'done' } as const;
const quietly = (run: () => void) => {
  try {
    run();
  } catch {
    // the window could not be changed: the test measures its own light anyway
  }
};

/**
 * Runs the lights-off test of docs/DARK_TRIGGER.md. When what happens, and what it means, is decided in lib/darkTrigger and
 * nowhere else, exactly as in the older screen (src/app/dark-trigger.tsx); this passes events in and carries the actions out.
 */
export function useLightsOff(mode: 'torch' | 'screen', onVerdict: (v: Verdict) => void) {
  const cam = useRef<GlintCameraViewRef>(null);
  const [ui, setUi] = useState<LightsOffStep>({ kind: 'intro' });
  const [rings, setRings] = useState<Point[]>([]);
  const run = useRef<Run | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const message = useRef<string | null>(null);
  const answered = useRef(onVerdict);
  useEffect(() => {
    answered.current = onVerdict;
  });

  /** Every way out goes through here. Safe to call twice. */
  const cleanup = useCallback((m: 'torch' | 'screen') => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    cam.current?.darkStop().catch(() => {});
    if (m === 'torch') quietly(() => Glint.darkWindow(null, false));
    setRings([]);
  }, []);

  const finished = useCallback((r: Run, reason: EndReason) => {
    cleanup(r.trace.mode);
    if (reason === 'done') {
      const verdict = analyze(r.trace);
      answered.current(verdict);
      setUi({ kind: 'answer', verdict });
      // A result can give a camera away: only aloud when finds may be
      if (!sayAbout(`Test done. You can turn the lights on. ${verdict.title}`, 'find')) sayAbout(`${TESTS.doneQuiet} ${TESTS.lightsBack}`, 'other');
      return;
    }
    if (reason === 'blur' || reason === 'background') stopTalking();
    else fx('no', { about: 'other' });
    setUi({ kind: 'stopped', why: reason === 'no_dark' ? curly(REASONS.no_dark) : reason === 'error' ? (message.current ?? '') : '' });
  }, [cleanup]);

  /** In order: the last two are always "our light off", then "finish". */
  const exec = useCallback((r: Run, actions: Action[], before: Phase) => {
    for (const a of actions) {
      if (a.a === 'say') sayAbout(a.text, 'other');
      else if (a.a === 'haptic') buzz(HAPTIC[a.kind]);
      else if (a.a === 'stim') (r.trace.mode === 'torch' ? cam.current?.darkStimulus(a.on) : cam.current?.darkScreen(a.on))?.catch(() => {});
      else return finished(r, a.reason);
    }
    if (r.phase !== before) setUi({ kind: 'run', phase: r.phase, already: r.trace.events.some((x) => x.kind === 'baseline' && x.alreadyDark) });
  }, [finished]);

  const feed = useCallback((i: Omit<StepInput, 'now'>) => {
    const r = run.current;
    if (!r || r.phase === 'done' || r.phase === 'stopped') return;
    const before = r.phase;
    exec(r, step(r, { now: Glint.clockMs(), ...i }).actions, before);
  }, [exec]);

  const stop = useCallback((reason: 'user' | 'blur' | 'background' | 'error') => {
    const r = run.current;
    if (r) exec(r, abort(r, reason, Glint.clockMs()).actions, r.phase); // nothing, once it is done or stopped
  }, [exec]);

  const onDark = useCallback((ev: DarkEvent) => {
    const r = run.current;
    if (!r) return;
    switch (ev.kind) {
      case 'ready': return feed({ ready: { t: ev.t, exposure: ev.exposure, perFrame: ev.perFrame, exposureNs: ev.exposureNs, iso: ev.iso } });
      case 'lux': return feed({ lux: ev.s });
      case 'torch': case 'screen': return feed({ ack: { on: ev.on, t: ev.t } });
      case 'stopped':
        message.current = null; // the native words are for the log
        return feed({ stopped: { reason: ev.reason, message: ev.message } });
      case 'samples': {
        feed({ samples: ev.s });
        // Live rings: with the torch, and only while it is dark and our light is not about to change
        if (r.trace.mode !== 'torch') return;
        const dark = (r.phase === 'D1' || r.phase === 'D2' || r.phase === 'D3') && !r.pendingStim && r.winChange !== null;
        const last = r.phase === 'D1' ? undefined : r.trace.events.findLast((x) => x.kind === 'stim');
        const next = dark ? liveSites(r.trace.samples.slice(-30), r.winChange! + guardsFor(last).after) : [];
        setRings((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
      }
    }
  }, [feed]);

  const start = async () => {
    const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
    message.current = null;
    run.current = startRun({ mode, exposure: 'manual', perFrame: true, seed, now: Glint.clockMs() });
    setUi({ kind: 'run', phase: 'arming', already: false });
    // A bright screen would light the room; the other mode's window belongs to the native screen light
    if (mode === 'torch') quietly(() => Glint.darkWindow(0.1, true));
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(() => feed({}), 100);
    try {
      if (!cam.current) throw new Error('E_NOT_READY');
      await cam.current.darkStart({ stimulus: mode, exposureNs: DT.EXPOSURE_NS, iso: DT.ISO, afLock: true });
    } catch (e) {
      message.current = String(e).includes('E_NOT_READY') ? TESTS.two.notReady : TESTS.two.notStarted;
      feed({ stopped: { reason: 'error', message: message.current } });
    }
  };

  useFocusEffect(useCallback(() => () => stop('blur'), [stop]));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') stop('background');
    });
    return () => {
      sub.remove();
      if (timer.current) clearInterval(timer.current);
    };
  }, [stop]);

  return { cam, ui, rings, start, onDark, stop: () => stop('user'), reset: () => setUi({ kind: 'intro' }) };
}
