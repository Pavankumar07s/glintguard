// What was checked in other ways than by a room scan: the ticks of "Check by hand", and the lines of a report. Pure: Node runs
// it directly (tools/r3-other.test.mjs).
import type { HandThing, OtherCheck, PlaceRecord, Room } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { CHECKED, HAND } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clock, longDate, zoneAt } from './dates.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { shownAs, type FindShown } from './verdict.ts';

export const HAND_THINGS: readonly HandThing[] = ['alarm', 'clock', 'plug', 'vent', 'picture', 'shelf'];

export type HandTick = {
  checkId: string;
  how: 'camera' | 'eye';
  /** what the close-up made of it, as it stands now. Null = looked at by eye, or that find has been deleted */
  shown: FindShown | null;
  findId: string | null;
};

/** The ticks of today, for the whole place. The newest look at each kind of thing counts. */
export function handToday(rec: PlaceRecord | null, now: number): Partial<Record<HandThing, HandTick>> {
  const out: Partial<Record<HandThing, HandTick>> = {};
  const today = longDate(now, zoneAt(now));
  for (const c of rec?.checks ?? []) {
    if (c.kind !== 'hand' || longDate(c.at, c.zone) !== today) continue;
    const find = c.findId === null ? undefined : rec?.finds.find((f) => f.id === c.findId);
    out[c.thing] = { checkId: c.id, how: c.how, shown: find ? shownAs(find) : null, findId: find?.id ?? null };
  }
  return out;
}

const when = (c: OtherCheck) => `${longDate(c.at, c.zone)}, ${clock(c.at, c.zone)}`;

function said(c: Exclude<OtherCheck, { kind: 'hand' }>): string {
  switch (c.kind) {
    case 'dark': return c.glowed ? CHECKED.glowed : CHECKED.noGlow;
    case 'wifi': return CHECKED.wifi(c.answered, c.hints);
    case 'lightsOff': return CHECKED.lightsOff[c.band];
    default: return CHECKED.twoLight[c.verdict];
  }
}

/**
 * For "What was checked": the newest of each kind for each room, with what it can't say. `roomName` hides what must be hidden.
 * Things checked by hand are one line for each room.
 */
export function checkLines(rec: PlaceRecord, roomName: (r: Room) => string): [string, string][] {
  const newest = new Map<string, OtherCheck>();
  const hand = new Map<string, Map<HandThing, OtherCheck & { kind: 'hand' }>>();
  for (const c of [...(rec.checks ?? [])].sort((a, b) => a.at - b.at)) {
    if (c.kind === 'hand') {
      const things = hand.get(c.roomId ?? '') ?? new Map();
      things.set(c.thing, c);
      hand.set(c.roomId ?? '', things);
    } else newest.set(`${c.kind}/${c.roomId ?? ''}`, c);
  }
  const named = (label: string, roomId: string | null) => {
    const room = rec.rooms.find((r) => r.id === roomId);
    return room ? `${label}, ${roomName(room)}` : label;
  };
  const lines = [...hand].map(([roomId, things]): [string, string] => {
    const by = (how: 'camera' | 'eye') => HAND_THINGS.filter((t) => things.get(t)?.how === how).map((t) => HAND.things[t].name).join(', ');
    return [named(HAND.title, roomId), [by('camera') && CHECKED.closeUp(by('camera')), by('eye') && CHECKED.byEye(by('eye'))].filter(Boolean).join(' ')];
  });
  return [
    ...lines,
    ...[...newest.values()].flatMap((c): [string, string][] => (c.kind === 'hand' ? [] : [[named(CHECKED.names[c.kind], c.roomId), `${said(c)} ${when(c)}.`]])),
  ];
}
