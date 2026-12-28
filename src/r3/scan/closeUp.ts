// Object mode: the close-up of one thing, in a few small steps to the side (docs/ROUND3.md, decision 7), its analysis and
// its answer. The verdict comes from closeUpVerdict through glintOfCloseUp. No React: Node tests it (tools/r3-camera.test.mjs).
import type { AnalysisResult, ProgressEvent, ScanCompleteEvent, ViewCapturedEvent } from '@glint';

import type { Db } from '../data/db';
import type { Find } from '../data/types';
import type { FxName } from '../tokens';
import type { Say } from './roomScan';
import type { SweepCamera } from './sweepDriver';
import type { Target, TargetStore } from './target';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { CLOSE_UP, FIND, SCAN } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { glintOfCloseUp, type NewGlint } from '../data/glints.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { findWords, type FindShown, glowed, shownAs } from '../data/verdict.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { createSweepDriver } from './sweepDriver.ts';

/** Fewer views can't be compared at all (the Round 2 rule). */
export const MIN_VIEWS = 2;

export type CloseUpAnswer = {
  scanId: string;
  /** null = couldn't tell */
  glint: NewGlint | null;
  /** null = not stored: couldn't tell, or the store refused */
  findId: string | null;
  /** nothing is missing on the phone; false = say so */
  saved: boolean;
  /** the torch hardly changed the picture, so finding nothing is no answer */
  torchWeak: boolean;
  analysis: AnalysisResult;
  /** the thing gave off light in the dark sweep: a look without a shine doesn't take that back */
  glowed?: boolean;
};

export type CloseUpState = {
  phase: 'ready' | 'holding' | 'moving' | 'checking' | 'answer';
  views: number;
  total: number;
  slow: boolean;
  /** why the last try gave nothing */
  hint: string | null;
  answer: CloseUpAnswer | null;
};

export type CloseUpDeps = {
  db: Db;
  target: TargetStore;
  /** the find that is looked at again; null = something new */
  findId: string | null;
  /** what a new thing is called, when the user has said it ("Check by hand"). Left out: "Glint 1" */
  label?: string;
  /** an answer about a thing was stored */
  kept?: (t: Target, findId: string) => void;
  camera: (views: number) => SweepCamera;
  views: () => number;
  analyse: (scanId: string) => Promise<AnalysisResult>;
  /** frees the frames */
  drop: (scanId: string) => void;
  after: (ms: number, run: () => void) => () => void;
  fx: (name: FxName, about: 'find' | 'other') => void;
  say: Say;
};

export type CloseUpScan = ReturnType<typeof createCloseUp>;

export function createCloseUp(deps: CloseUpDeps) {
  const { db, target } = deps;
  let s: CloseUpState = { phase: 'ready', views: 0, total: deps.views(), slow: false, hint: null, answer: null };
  const listeners = new Set<() => void>();
  let over = false;
  /** goes up when the user stops, so an analysis that is still running is not shown */
  let turn = 0;
  /** the native side measured that the torch does next to nothing in this scan */
  let weak = false;
  /** what the next answer belongs to: "Check again" is about the same thing */
  let about = deps.findId;
  function put(patch: Partial<CloseUpState>) {
    s = { ...s, ...patch };
    if (!over) [...listeners].forEach((l) => l());
  }
  const back = (hint: string | null) => put({ phase: 'ready', views: 0, slow: false, hint });

  const driver = createSweepDriver({
    metering: () => {
      put({ phase: 'holding' });
      deps.say(SCAN.hold, 'other');
    },
    started: () => {
      put({ phase: 'moving' });
      deps.say(CLOSE_UP.go, 'other');
    },
    lost: () => {
      back(CLOSE_UP.stopped);
    },
  }, deps.after);

  /** The answer is stored before it is shown. */
  function store(g: NewGlint | null): Pick<CloseUpAnswer, 'findId' | 'saved'> {
    if (!g) return { findId: null, saved: true };
    if (about) {
      const t = target.get();
      const ok = t !== null && db.addCloseUp(t.placeId, about, g) !== null;
      if (ok) deps.kept?.(t, about);
      return { findId: ok ? about : null, saved: ok };
    }
    const t = db.getPlaces().state === 'ready' ? target.ensure() : null;
    const made = t && db.addFinds(t.placeId, t.roomId, { scanId: null, spotKey: null, label: deps.label }, [g]);
    const findId = made?.findIds[0] ?? null;
    if (t && findId) deps.kept?.(t, findId);
    return { findId, saved: findId !== null };
  }

  async function check(scanId: string) {
    const mine = turn;
    put({ phase: 'checking' });
    try {
      const analysis = await deps.analyse(scanId);
      if (mine !== turn || over) return;
      const seen = glintOfCloseUp(analysis);
      // Without a torch that shows, no lens could have shone back: that is not "No lens seen"
      const glint = weak && seen?.verdict === 'fine' ? null : seen;
      const seenBefore = about ? db.getPlace(target.get()?.placeId ?? '').rec?.observations.filter((o) => o.findId === about) : undefined;
      put({ phase: 'answer', answer: { scanId, glint, analysis, torchWeak: weak, glowed: !!seenBefore && glowed(seenBefore), ...store(glint) } });
      if (!glint) deps.fx('no', 'other');
      else if (glint.verdict === 'fine') deps.fx('done', 'other');
      else deps.fx('found', 'find');
    } catch {
      if (mine === turn && !over) {
        deps.fx('no', 'other');
        back(CLOSE_UP.failed);
      }
    } finally {
      deps.drop(scanId); // the pictures we show are copies
    }
  }

  return {
    get: () => s,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    start() {
      if (s.phase !== 'ready' && s.phase !== 'answer') return;
      turn++;
      weak = false;
      const total = deps.views();
      put({ phase: 'holding', views: 0, total, slow: false, hint: null, answer: null });
      driver.start(deps.camera(total));
    },
    /** Back, or the button, while it runs: nothing was checked and nothing is kept. */
    stop() {
      if (s.phase === 'ready' || s.phase === 'answer') return;
      turn++;
      driver.cancel();
      back(CLOSE_UP.stopped);
    },
    /** Back to the camera for another look at the same thing. */
    again() {
      about = s.answer?.findId ?? about;
      put({ phase: 'ready', answer: null, hint: null, views: 0 });
    },

    onState: (x: string) => driver.state(x),
    onError: () => driver.error(),
    onView(v: ViewCapturedEvent) {
      if (s.phase !== 'moving') return;
      put({ views: v.count, slow: false });
      deps.fx('drop', 'other');
    },
    onProgress(p: ProgressEvent) {
      if (p.warning && (s.phase === 'holding' || s.phase === 'moving')) weak = true;
      if (s.phase !== 'moving') return;
      if (p.steady !== undefined && p.steady === s.slow) {
        put({ slow: !p.steady });
        if (!p.steady) deps.fx('slow', 'other');
      }
      if (p.warning) deps.say(CLOSE_UP.torchWeak, 'other');
    },
    onComplete(e: ScanCompleteEvent) {
      if (!driver.complete()) return deps.drop(e.scanId);
      if (e.views < MIN_VIEWS) {
        deps.drop(e.scanId);
        deps.fx('no', 'other');
        return back(CLOSE_UP.few);
      }
      void check(e.scanId);
    },
    interrupt: () => driver.tell(),
    dispose() {
      over = true;
      turn++;
      driver.dispose();
      listeners.clear();
    },
  };
}

/** The pill while a close-up runs. */
export function closeUpPill(s: CloseUpState): { text: string; warn: boolean } {
  if (s.phase === 'checking') return { text: CLOSE_UP.checking, warn: false };
  if (s.phase === 'holding') return { text: SCAN.hold, warn: true };
  if (s.phase === 'moving' && s.slow) return { text: SCAN.slow, warn: true };
  // The first view is taken where they are; from then on each needs a step.
  if (s.phase === 'moving') return s.views === 0 ? { text: SCAN.hold, warn: true } : { text: CLOSE_UP.step(Math.min(s.views + 1, s.total), s.total), warn: false };
  return { text: '', warn: false };
}

/**
 * The words of the answer. A find that was there before keeps what it was called for in all its looks, and what the user
 * decided always wins: so this reads the stored find, not only the last look.
 */
export function answerWords(a: Pick<CloseUpAnswer, 'glint'> & Partial<Pick<CloseUpAnswer, 'torchWeak' | 'glowed'>>, find: Pick<Find, 'verdict' | 'userVerdict'> | null): { title: string; text: string; state: FindShown | null } {
  if (!a.glint) return { title: FIND.couldNotTell, text: a.torchWeak ? CLOSE_UP.torchWeak : '', state: null };
  const f = find ?? { verdict: a.glint.verdict, userVerdict: 'none' as const };
  const state = shownAs(f);
  const text = f.userVerdict !== 'none' ? '' : state === 'likely' ? FIND.because : state === 'unsure' ? (a.glowed && a.glint.band === 'none' ? CLOSE_UP.glowStays : FIND.unsureText) : a.glint.otherShine ? FIND.otherShine : FIND.fineText;
  return { title: findWords(f), text, state };
}
