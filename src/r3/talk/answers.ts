// The answer to a question, out of the real state of the scan and nothing else. Pure: Node runs it (tools/r3-device.test.mjs).
import type { About } from '../fxRules';
import type { PlaceRecord } from '../data/types';
import type { RoomScanState } from '../scan/roomScan';
import type { Intent } from './intents';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { SCAN } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { TALK } from '../data/copyDevice.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { openPart, type Phase } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { currentFinds, fainterFinds, shownAs } from '../data/verdict.ts';

export type Scene = {
  phase: Phase;
  /** the sweep has ended and is being checked */
  checking: boolean;
  /** what the next spot's card says: "Now stand beside the bed." */
  go: string;
  /** the green arrow has somewhere to lead */
  arrow: boolean;
  /** glints marked from where they stand: the orange arrow leads to them */
  marks: number;
  /** things this scan has stored, that nobody has called harmless */
  kept: number;
  torchWeak: boolean;
};

/** `turned`: degrees from the spot's 0 to where the phone points; null = not known. */
export function sceneOf(scan: Pick<RoomScanState, 'machine' | 'sweep' | 'marks'>, rec: PlaceRecord | null, at: { roomId: string; scanId: string } | null, turned: number | null): Scene {
  const m = scan.machine;
  const mine = rec && at ? [...currentFinds(rec, at.roomId), ...fainterFinds(rec, at.roomId)].filter((f) =>
    shownAs(f) !== 'fine' && (f.firstSeenScanId === at.scanId || rec.observations.some((o) => o.findId === f.id && o.scanId === at.scanId))) : [];
  return {
    phase: m.phase, checking: scan.sweep === 'finishing' || scan.sweep === 'analysing', go: m.spots[m.at]?.go ?? '',
    arrow: m.phase === 'scanning' && turned !== null && openPart(m, turned) !== null, marks: scan.marks.length, kept: mine.length,
    torchWeak: m.visits.some((v) => v.torchWeak === true),
  };
}

export type Answer = { text: string; about: About; /** what to do as well */ act?: 'pause' };

/**
 * Whatever depends on a find is 'find', also when there is none: if only "nothing" were said aloud, the silence would tell the
 * rest. The words are on the screen either way.
 */
export function answerTo(intent: Intent, s: Scene): Answer {
  const A = TALK.answers;
  const other = (text: string): Answer => ({ text, about: 'other' });
  const find = (text: string): Answer => ({ text, about: 'find' });
  switch (intent) {
    case 'check':
      return other(s.phase === 'paused' ? A.checkLater : s.phase === 'moving' || s.checking ? A.checkNext : A.check);
    case 'why':
      return other(A.why);
    case 'recording':
      return find(s.marks + s.kept > 0 ? A.recordingFound : A.recording);
    case 'where':
      if (s.phase === 'moving') return other(s.go);
      if (s.phase === 'paused') return other(A.wherePaused);
      if (s.phase === 'lost') return other(SCAN.lost);
      if (s.phase === 'holdStill') return find(SCAN.hold);
      if (s.checking) return other(A.whereWait);
      return other(s.arrow ? A.whereArrow : A.whereTurn);
    case 'found':
      if (s.phase === 'holdStill') return find(A.foundHold);
      if (s.kept > 0) return find(A.foundSome(s.kept));
      if (s.marks > 0) return find(A.foundMark);
      return find(s.torchWeak ? A.foundWeak : A.foundNone);
    case 'far':
      return find(s.marks > 0 && s.phase === 'scanning' ? A.farArrow : A.far);
    case 'stop':
      return { ...other(A.stop), act: 'pause' };
  }
}
