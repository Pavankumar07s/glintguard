// The first minute as a list of steps: what moves on, what back and Skip do, and what is stored at the end.
// Pure: Node runs it directly (tools/r3-intro.test.mjs).
import type { PlaceType, RoomKind } from '../../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { COMMON, ONBOARDING } from '../../data/copy.ts';

export const STEPS = ['logo', 'find', 'found', 'lens', 'spots', 'phone', 'tell', 'where'] as const;
export type Step = (typeof STEPS)[number];

/** How far the ring round the logo is, 0..1. "There it is" is still the second step. */
const NUMBER: Record<Step, number> = { logo: 0, find: 1, found: 1, lens: 2, spots: 3, phone: 4, tell: 5, where: 6 };
export const LAST = 6;
export const numberOf = (s: Step) => NUMBER[s];
export const isAfter = (a: Step, b: Step) => STEPS.indexOf(a) > STEPS.indexOf(b);

/** "Show me around again" ends after "Quietly or out loud": where they are is only asked before a scan. null = it is over. */
export function nextStep(s: Step, again: boolean): Step | null {
  if (again && s === 'tell') return null;
  return STEPS[STEPS.indexOf(s) + 1] ?? null;
}
/** null = nothing before it: leave the app, or the tour. From "There it is" back to looking, and from the lens too. */
export function stepBefore(s: Step): Step | null {
  if (s === 'logo' || s === 'find') return null;
  if (s === 'found' || s === 'lens') return 'find';
  return STEPS[STEPS.indexOf(s) - 1];
}
/** The buttons at the top. Android's own back works in every step. */
export const hasBack = (s: Step) => NUMBER[s] >= 2;
export const hasSkip = (s: Step) => s !== 'logo' && s !== 'found';

/** null = this step moves on by itself. */
export function mainLabel(s: Step, again: boolean): string | null {
  if (s === 'logo' || s === 'found') return null;
  if (s === 'find') return ONBOARDING.find.show;
  if (s === 'where') return ONBOARDING.where.scan;
  return again && s === 'tell' ? COMMON.done : COMMON.cont;
}

export function wordsOf(s: Step, again: boolean): { title: string; text: string } | null {
  switch (s) {
    case 'logo': return null;
    case 'found': return ONBOARDING.found;
    case 'find': return { title: ONBOARDING.find.title, text: ONBOARDING.find.text };
    case 'tell': return { title: ONBOARDING.tell.title, text: again ? ONBOARDING.tell.again : ONBOARDING.tell.text };
    case 'where': return { title: ONBOARDING.where.title, text: ONBOARDING.where.text };
    default: return ONBOARDING[s];
  }
}

/** Milliseconds after a step begins. Only forwards: coming back, everything is there at once. */
export const WORDS_AFTER: Record<Step, number> = { logo: 0, find: 180, found: 100, lens: 1900, spots: 1000, phone: 180, tell: 180, where: 180 };
export const BUTTON_AFTER: Record<Step, number> = { logo: 0, find: 700, found: 0, lens: 1900, spots: 1300, phone: 0, tell: 0, where: 0 };

/** The logo: the halves meet, light runs through the slit, they part, and the words come. */
export const LOGO = { meetAt: 150, lightAt: 1150, partAt: 2000, endAt: 3100, stillFor: 1000 } as const;
/** "There it is": the wave, then the walk. Without animations there is no walk, only time to read it. */
export const FOUND = { walkAt: 1700, stillFor: 2600 } as const;
/** Continue, then this long until the room comes out of the lens. */
export const ROOM_AFTER = 420;
/** The full turn, one more place, and then the find, after Continue. */
export const SPOTS_AT = [2400, 3900, 5400] as const;
/** When the ring is closed. */
export const RING_CLOSED = 1250;

export type Told = 'quiet' | 'loud';
export type Where = 'hotel' | 'house' | 'changing';
/** The place the first scan makes, and which spots it uses. A house starts in a bedroom, like the picture (docs/15 of the handoff). */
export const WHERE: Record<Where, { type: PlaceType; kind: RoomKind; picture: 'bedroom' | 'changing-room' }> = {
  hotel: { type: 'hotel', kind: 'bedroom', picture: 'bedroom' },
  house: { type: 'house', kind: 'bedroom', picture: 'bedroom' },
  changing: { type: 'shop', kind: 'changing', picture: 'changing-room' },
};

/**
 * What leaving stores. "Show me around again" stores nothing. `told` null = never got to that question, so the setting stays
 * what it was: quiet, unless someone changed it.
 */
export function settingsAtEnd(again: boolean, told: Told | null): { onboarded3?: true; sayFinds?: 'never' | 'always' } {
  if (again) return {};
  return { onboarded3: true, ...(told ? { sayFinds: told === 'loud' ? 'always' : 'never' } : {}) };
}
