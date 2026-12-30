// What the panel of a find may say and offer: its measured facts, the standard words, the facts for the AI on the phone, and
// the buttons. Everything comes from what was stored; what wasn't measured is left out. Pure: Node runs it directly
// (tools/r3-find.test.mjs).
import type { ExplainState, Explained } from '@/lib/explain/types';

import type { FindView } from '../../data/records';
import type { Observation } from '../../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { spotTemplate } from '../../../lib/explain/core.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { AI, defaultFindName, FIND, REPORT } from '../../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { photoLabel } from '../../data/records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { glowed, isDismissal, shownAs } from '../../data/verdict.ts';

const shone = (o: Observation) => o.band !== 'none';

/** The looks with the torch at this find. What glowed in the dark was not one, and neither was a shine that may be another thing's. */
const torchLooks = <V extends Pick<FindView, 'observations'>>(v: V): V => ({ ...v, observations: v.observations.filter((o) => o.source !== 'dark' && !o.elsewhere) });

/** The look the photos on the panel are from, or the newest one that was measured. */
export function lookOf(v: Pick<FindView, 'observations' | 'torchOn'>): Observation | null {
  const { observations: all, torchOn } = v;
  return (torchOn && all.find((o) => o.torchOnPhotoId === torchOn.id)) || all.find((o) => o.features !== null) || all[0] || null;
}

/** It shone back once, and did not when it was looked at last. `v`: torchLooks. */
const missedLast = (v: Pick<FindView, 'observations'>) => v.observations.length > 0 && !shone(v.observations[0]) && v.observations.some(shone);

/** In the last look something did shine back, but not like a lens. Then neither "No" nor "Sometimes" is true. */
const otherLast = (v: Pick<FindView, 'observations'>) => v.observations[0]?.otherShine === true;

/** null = not to be said in one word */
function shinesBack(v: Pick<FindView, 'observations' | 'torchOn'>): string | null {
  const looks = v.observations;
  if (!looks.some(shone)) return looks.some((o) => o.otherShine) ? null : FIND.no;
  if (missedLast(v)) return otherLast(v) ? null : FIND.sometimes;
  const gain = lookOf(v)?.features?.torchGain;
  return gain !== undefined && gain < CLEAR_GAIN ? FIND.faintly : FIND.yes;
}

/** Brightness the torch added, of 255: the same step as "clearly brighter" in lib/explain. */
const CLEAR_GAIN = 60;

/** Under the photos, when they are not from the look in which it was marked. Null = they are. */
export function laterWords(v: Pick<FindView, 'observations' | 'photos' | 'torchOn' | 'torchOff'>): string | null {
  const p = v.torchOn ?? v.torchOff;
  return p && photoLabel(v, p) !== REPORT.photoKinds[p.kind] ? REPORT.later : null;
}

/** No distance, no size, no light level: none of them is measured or kept. */
export function factsOf(all: Pick<FindView, 'observations' | 'torchOn'>): { label: string; value: string }[] {
  const v = torchLooks(all);
  const looks = v.observations;
  const dark = glowed(all.observations) ? [{ label: FIND.glowed, value: FIND.yes }] : [];
  if (looks.length === 0) return dark;
  const found = shinesBack(v);
  // "No" would be too much: more than one thing shone back there, and it may have been one of them
  const shines = found === FIND.no && all.observations.some((o) => o.elsewhere === 'several') ? null : found;
  return [
    ...dark,
    ...(shines ? [{ label: FIND.shines, value: shines }] : []),
    // Whether a second look was from another side isn't known (docs/ROUND3.md, decision 5), only that there was one
    looks.length === 1 ? { label: FIND.seenFrom, value: FIND.sides(1) } : { label: FIND.looked, value: FIND.times(looks.length) },
  ];
}

/** The words under the facts. '' = nothing to add. */
export function standardText(v: Pick<FindView, 'find' | 'observations'>): string {
  const state = shownAs(v.find);
  if (v.find.userVerdict !== 'none') return '';
  if (state === 'likely') return FIND.because;
  if (state === 'unsure') return glowed(v.observations) ? FIND.glowText : FIND.unsureText;
  if (v.observations.some(shone)) return '';
  return v.observations.some((o) => o.otherShine) ? FIND.otherShine : FIND.fineText;
}

const isDefaultName = (label: string) => label === defaultFindName(Number(label.match(/\d+$/)?.[0] ?? 0));

/** What was measured in the look on the panel, as sentences for the AI. Null = nothing was measured. */
export function measuredLines(v: FindView): Explained | null {
  const o = lookOf(v);
  if (!o?.features || !shone(o) || o.source === 'dark') return null;
  const room = o.source === 'room';
  // Without the direction: it was to their left then, not now
  const made = spotTemplate(
    { id: 1, band: v.find.verdict === 'likely' ? 'look_closer' : 'uncertain', reasons: o.reasons, features: o.features, windows: o.windows ?? undefined },
    { source: o.source, objectName: room || isDefaultName(v.find.label) ? undefined : v.find.label, index: 1 },
  );
  return { ...made, facts: { ...made.facts, lines: made.facts.lines.filter((l: string) => !l.startsWith('The direction is approximate')) } };
}

/**
 * The standard words, with the facts from which the AI may write better ones. It never gets the score, and the facts say what
 * the panel says: "Not sure" is never called more than that.
 */
export function explainFind(all: FindView): Explained | null {
  const text = standardText(all);
  const v = torchLooks(all);
  const state = shownAs(v.find);
  // About a glow there is nothing measured to put into other words
  if (!text || text === FIND.glowText || (state !== 'likely' && state !== 'unsure')) return null;
  const made = measuredLines(v);
  if (!made) return null;
  const missed = missedLast(v);
  const rank = state === 'likely' ? null
    : missed ? (otherLast(v) ? 'Marked NOT SURE: it looked like a lens in one look, and not in the last one.' : 'Marked NOT SURE: it shone back in one look, and not in the last one.')
      : lookOf(v)?.source === 'room' ? 'Marked NOT SURE: it was only seen while turning round in the room, not from close up.'
        : 'Marked NOT SURE: it has some signs of a lens, but not enough of them.';
  const lines = made.facts.lines.map((l) => (rank && /^Ranked /.test(l) ? rank : l));
  const next = state === 'likely' ? 'Look at it closely from a few angles, without touching it.' : 'Look at it again up close, a little from the side.';
  return { text, facts: { ...made.facts, lines, next, min: 40, max: 70 } };
}

// ---- the AI ----

export type AiNote = { text: string; busy: boolean; retry: boolean };

/** The quiet line under the text. Null = the standard words need no remark: the AI is off, not on this phone, or had nothing better. */
export function aiNote(s: Pick<ExplainState, 'status' | 'source' | 'detail' | 'errorCode'>): AiNote | null {
  if (s.source === 'model') return { text: AI.wrote, busy: false, retry: false };
  switch (s.status) {
    case 'queued': case 'loading': case 'writing': return { text: AI.writing, busy: true, retry: false };
    case 'skipped': return { text: s.detail ? AI.resting(s.detail) : AI.stopped, busy: false, retry: true };
    case 'paused': return { text: AI.stopped, busy: false, retry: true };
    // Only a restart of the app helps then
    case 'error': return s.errorCode === 'E_AI_STUCK' || s.errorCode === 'E_AI_UNSUPPORTED' ? null : { text: AI.failed, busy: false, retry: true };
    default: return null;
  }
}

// ---- the buttons ----

export type FindAction = 'take' | 'side' | 'camera' | 'fine' | 'again' | 'wrong' | 'what' | 'report' | 'lightsOff' | 'twoLight';

/**
 * `tiles`: at most three, the first is green. `rows`: under the photos. `way`: its direction still means something, so "Take
 * me there" can lead to it. `readOnly`: an earlier stay, where nothing can be changed. `tests`: the experimental ones to offer
 * while it is open.
 */
export function actionsOf(v: Pick<FindView, 'find' | 'case'>, o: { way: boolean; readOnly: boolean; tests?: ('lightsOff' | 'twoLight')[] }): { tiles: FindAction[]; rows: FindAction[] } {
  const state = shownAs(v.find);
  const closed = v.case !== null && v.case.closedAt !== null && isDismissal(v.find.userVerdict);
  if (o.readOnly) return { tiles: state === 'confirmed' || closed ? ['report'] : [], rows: [] };
  if (state === 'confirmed') return { tiles: ['what', 'report', 'fine'], rows: o.way ? ['take'] : [] };
  if (state === 'fine') return { tiles: ['again', ...(closed ? ['report' as const] : []), 'wrong'], rows: [] };
  // Always the same buttons in the same places: without a direction "Take me there" is greyed out and says why
  return { tiles: ['take', 'camera', 'fine'], rows: ['side', ...(o.tests ?? [])] };
}
