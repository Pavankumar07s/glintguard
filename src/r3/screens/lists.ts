// What the pages of places and rooms decide before anything is drawn: which room to open, what is next, how rooms and places
// are grouped, and what a scan's result may say. Pure: Node runs it directly (tools/r3-places.test.mjs).
import type { FindState } from '../parts/Marker';
import type { Find, PlaceRecord, PlaceType, Room, RoomKind, SpotKey } from '../data/types';
import type { PlaceSummary, Problem, RoomSummary, RoomView } from '../data/records';
import type { RoomStatus, Tone } from '../data/verdict';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { LEAVE, NEW_PLACE, PLACES, RESULT, ROOM, ROOM_NAMES, STATUS } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { dateRange, monthName, zoneAt } from '../data/dates.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { cleanName, placeTime, sameName, searchPlaces, sortRooms, splitPlaces } from '../data/records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { degreesOf, nameOfPlace } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { foundNothing, roomStatus, scansOf, shownAs } from '../data/verdict.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { unmeasured } from '../scan/plan.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { floorLine, NO_WORK, type RoomWork } from '../shell/roomLook.ts';

export type ListedPlace = PlaceSummary & { problem: Problem | null };

// ---- where to go ----

/** The room where something was done last, a scan or a close-up; null = nothing yet, so the empty home. A place that can't be read is not opened by itself. */
export function lastRoom(places: readonly ListedPlace[]): { placeId: string; roomId: string } | null {
  let best: { placeId: string; roomId: string; at: number } | null = null;
  for (const p of places) {
    if (p.problem) continue;
    for (const r of p.rooms) {
      const at = r.status.lastAt ?? r.status.scannedAt;
      if (at !== null && (best === null || at > best.at)) best = { placeId: p.id, roomId: r.id, at };
    }
  }
  return best && { placeId: best.placeId, roomId: best.roomId };
}

export type RoomItem = Room & { status: RoomStatus };
/** The rooms of an open place, in order, each with its status. */
export const roomsOf = (rec: PlaceRecord): RoomItem[] => sortRooms(rec.rooms).map((r) => ({ ...r, status: roomStatus(rec, r.id) }));

type Progress = Pick<RoomSummary, 'id'> & { status: Pick<RoomStatus, 'scannedAt' | 'unfinished'> };
/** Nothing is known about it yet. A close-up can have found something in a room that was never scanned. */
export const isUnseen = (s: Pick<RoomStatus, 'scannedAt' | 'confirmed' | 'look' | 'unsure'>): boolean =>
  s.scannedAt === null && s.confirmed + s.look + s.unsure === 0;
const isLeft = (r: Progress) => r.status.scannedAt === null || r.status.unfinished;

/** The next room to scan: never scanned, or not finished. After `afterId` first, then from the start; never that room itself. */
export function nextRoom<T extends Progress>(rooms: readonly T[], afterId?: string): T | null {
  const at = rooms.findIndex((r) => r.id === afterId);
  return [...rooms.slice(at + 1), ...rooms.slice(0, Math.max(0, at))].find(isLeft) ?? null;
}

/** The camera's parameters for a room: a scan that was left halfway goes on, unless `fresh`. */
export function scanOf(rec: PlaceRecord, roomId: string, fresh = false): { placeId: string; roomId: string; resume?: '1' } {
  const newest = scansOf(rec, roomId)[0];
  return { placeId: rec.place.id, roomId, ...(newest && newest.state !== 'done' && !fresh ? { resume: '1' as const } : {}) };
}

/** In a wide window the places are beside these pages (104). The camera and the rest have the whole window. */
export const hasPlacesBeside = (path: string): boolean => /^\/r3\/(home|places|place\/[^/]+|room\/[^/]+\/[^/]+)\/?$/.test(path);

// ---- places ----

export type PlaceSection = { key: string; title: string; data: ListedPlace[] };
export type PlacePage = {
  /** the large card; none while searching */
  current: ListedPlace | null;
  sections: PlaceSection[];
  /** why there is nothing in it */
  empty: 'none' | 'noMatch' | null;
};

/** By month, newest first. What can't be read, so has no date, comes last without a heading. */
export function placePage(places: readonly ListedPlace[], query: string, now: number): PlacePage {
  const searching = query.trim() !== '';
  const hits = searchPlaces(places, query);
  const split = splitPlaces(hits, now);
  const current = searching || split.current?.problem ? null : split.current;
  const rest = current ? split.rest : [...hits].sort((a, b) => placeTime(b) - placeTime(a) || (a.id < b.id ? -1 : 1));
  const sections: PlaceSection[] = [];
  for (const p of rest) {
    const at = placeTime(p);
    const title = at > 0 ? monthName(at, p.zone ?? zoneAt(at), now) : '';
    const s = sections.find((x) => x.title === title);
    if (s) s.data.push(p);
    else sections.push({ key: title || 'undated', title, data: [p] });
  }
  return { current, sections, empty: hits.length > 0 ? null : searching ? 'noMatch' : 'none' };
}

/** "Room 12, 2 rooms" */
export const placeLine = (unit: string, rooms: number): string => [unit, PLACES.rooms(rooms)].filter(Boolean).join(', ');

/** "12 to 18 Dec"; '' = never scanned */
export const placeDates = (p: Pick<PlaceSummary, 'firstScanAt' | 'lastScanAt' | 'zone'>, now: number): string =>
  p.firstScanAt === null || p.lastScanAt === null ? '' : dateRange(p.firstScanAt, p.lastScanAt, p.zone ?? zoneAt(p.lastScanAt), now);

/** The sign of a room or a place. Colour is never the only sign, so it always goes with words. */
export function badgeOf(tone: Tone, unsure: boolean): FindState {
  if (tone === 'orange') return 'likely';
  if (tone === 'amber') return unsure ? 'unsure' : 'unfinished';
  return foundNothing(tone) ? 'nothing' : 'unseen';
}
export const placeBadge = (p: Pick<PlaceSummary, 'status' | 'rooms'>): FindState => badgeOf(p.status.tone, p.rooms.some((r) => r.status.unsure > 0));

// ---- the rooms of a place ----

export type RoomGroup<T> = { label: string; rooms: T[] };

/** By room number after "I've changed rooms", else by floor, else one group without a name. */
export function groupRooms<T extends Pick<Room, 'unit' | 'floor'>>(rooms: readonly T[], placeUnit: string): RoomGroup<T>[] {
  const by = (labelOf: (r: T) => string): RoomGroup<T>[] => {
    const out: RoomGroup<T>[] = [];
    for (const r of rooms) {
      const label = labelOf(r);
      const g = out.find((x) => x.label === label);
      if (g) g.rooms.push(r);
      else out.push({ label, rooms: [r] });
    }
    return out;
  };
  const units = by((r) => r.unit || placeUnit);
  if (units.length > 1) return units;
  const floors = by((r) => r.floor);
  // rooms without a floor go last, or their heading would look like it was missing
  if (floors.length > 1) return [...floors.filter((g) => g.label !== ''), ...floors.filter((g) => g.label === '')];
  return rooms.length > 0 ? [{ label: floors[0].label, rooms: [...rooms] }] : [];
}

export type TileRow<T> = { label: string; rooms: T[]; /** side of the picture, dp */ size: number };
/** Under a picture: the name. Above a group: its label. dp at normal text size. */
export const TILE = { name: 34, label: 24, min: 88, max: 300, gap: 8 } as const;

/** Rows of at most three pictures (two with large text), as large as the free space allows. Smaller than `min` never: then the page scrolls. */
export function tileRows<T>(groups: readonly RoomGroup<T>[], space: { width: number; height: number }, scale = 1): TileRow<T>[] {
  const named = groups.length > 1;
  const rows = groups.flatMap((g) => {
    const n = g.rooms.length;
    // "Bathroom" under a third of a phone is broken in the middle from about 130% text on
    const across = Math.min(scale > 1.25 ? 2 : 3, named || n > 4 ? 3 : n < 3 ? n : 2);
    const out: Omit<TileRow<T>, 'size'>[] = [];
    for (let i = 0; i < n; i += across) out.push({ label: i === 0 ? g.label : '', rooms: g.rooms.slice(i, i + across) });
    return out;
  });
  const each = space.height / Math.max(1, rows.length);
  return rows.map((r) => {
    const words = (TILE.name + (r.label ? TILE.label : 0)) * scale + TILE.gap;
    const wide = space.width / r.rooms.length;
    return { ...r, size: Math.round(Math.min(TILE.max, wide, Math.max(TILE.min, each - words))) };
  });
}

// ---- names ----

const KINDS = Object.keys(ROOM_NAMES) as RoomKind[];

/** "Bathroom" and "Bathroom 2" say what kind it is; any other name says nothing. */
export function kindOfName(name: string): RoomKind | null {
  const plain = cleanName(name).replace(/ \d+$/, '');
  return KINDS.find((k) => sameName(ROOM_NAMES[k], plain)) ?? Object.values(NEW_PLACE.choices).flat().find((c) => sameName(c.name, plain))?.kind ?? null;
}

/** "Bedroom", or "Bedroom 2" when there is one already. */
export function freeName(kind: RoomKind, taken: readonly string[]): string {
  const base = ROOM_NAMES[kind];
  if (!taken.some((t) => sameName(t, base))) return base;
  let n = 2;
  while (taken.some((t) => sameName(t, `${base} ${n}`))) n++;
  return `${base} ${n}`;
}

/** "12" becomes "Room 12"; anything else stays as it was typed. */
export function unitName(raw: string): string {
  const s = cleanName(raw);
  return /^\d+$/.test(s) ? NEW_PLACE.unitName(s) : s;
}

/** What is ticked when a kind of place is chosen: the first two, as in the design. */
export const firstTicks = (type: PlaceType): boolean[] => NEW_PLACE.choices[type].map((_, i) => i < 2);

// ---- the result of a scan ----

export type SpotLine = { key: SpotKey; name: string; state: 'done' | 'skipped' | 'todo'; /** turned past in part */ begun: boolean; /** the scan asked for it, so nobody need have skipped it */ asked: boolean; /** degrees */ turned: number; /** the torch barely showed there */ weak: boolean };
export type Result = {
  title: string;
  sub: string;
  tone: Tone;
  /** measured, at most three */
  facts: { label: string; value: string }[];
  /** "See it" opens this one */
  first: Find | null;
  /** offer to go on with the scan, instead of calling it a result */
  unfinished: boolean;
  spots: SpotLine[];
};

const turnedWords = (degrees: number) => (degrees >= 355 ? RESULT.allRound : RESULT.degrees(degrees));

const FLOOR_WORDS = { floorComing: RESULT.floor.coming, floorWaits: RESULT.floor.waits, floorUnfit: RESULT.floor.unfit, floorFailed: RESULT.floor.failed } as const;

/** What becomes of the real floor of the room with this picture. Null = nobody turned for it, or that was before the app was started. */
function floorWords(pictureId: string | null, work: RoomWork): string | null {
  const line = floorLine(pictureId, work);
  const there = work.floor?.id === pictureId && work.floor?.state === 'ready'; // from above at least
  if (line === null) return pictureId !== null && work.floor?.id === pictureId ? RESULT.floor.ready : null;
  return there && line === 'floorFailed' ? RESULT.floor.above : FLOOR_WORDS[line];
}

/** What may be said after a scan. "Nothing found" only when at least one spot was finished and none was left halfway. `work`: what the phone still does for room pictures. */
export function resultOf(view: RoomView, work: RoomWork = NO_WORK): Result {
  const r = resultWords(view);
  const scan = view.scans[0];
  const blind = scan?.state === 'done' ? unmeasured(scan.spots[0]) : 0;
  const more = scan?.flat && work.later !== null && work.later === view.room.pictureId ? RESULT.later : scan?.flat ? RESULT.flat[scan.flat] : blind > 0 ? RESULT.unmeasured(blind) : null;
  // The distances come first, and the floor after them
  const ground = more === RESULT.later ? null : floorWords(view.room.pictureId, work);
  // On lines of their own: they are about the room's shape, not about what was found
  return more || ground ? { ...r, sub: [r.sub, more, ground].filter(Boolean).join('\n') } : r;
}

function resultWords(view: RoomView): Result {
  const { status: s, scans, finds, openScan } = view;
  const spots = (scans[0]?.spots ?? []).map((v): SpotLine => ({
    key: v.key, name: nameOfPlace(v), state: v.state, asked: v.asked !== undefined, begun: v.state === 'todo' && degreesOf(v.coverage) > 0, turned: v.state === 'skipped' ? 0 : degreesOf(v.coverage), weak: v.state === 'done' && v.torchWeak === true,
  }));
  const done = spots.filter((v) => v.state === 'done').length;
  const begun = spots.filter((v) => v.begun).length;
  const missed = spots.length - done - begun;
  const widest = Math.max(0, ...spots.map((v) => v.turned));
  const first = finds.find((f) => shownAs(f) !== 'fine') ?? null;

  const unsure = s.unsure > 0 ? RESULT.nThings(s.unsure) : RESULT.none;
  const facts = scans.length === 0 ? [] : [
    { label: RESULT.stoodAt, value: RESULT.nSpots(done + begun) },
    ...(s.look + s.confirmed > 0 ? [{ label: RESULT.notSure, value: unsure }] : []),
    ...(missed > 0 ? [{ label: RESULT.notStoodAt, value: RESULT.nSpots(missed) }] : []),
    ...(widest > 0 ? [{ label: RESULT.turnedPast, value: turnedWords(widest) }] : []),
  ].slice(0, 3);
  const base = { facts, first, spots, unfinished: s.unfinished };

  if (!scans[0]) return { ...base, title: STATUS.notScanned, sub: '', tone: 'grey' };
  if (first && s.look > 0) return { ...base, title: RESULT.title(s.look, s.unsure), sub: RESULT.first(finds.find((f) => shownAs(f) === 'likely')?.label ?? first.label), tone: 'orange' };
  if (first && s.confirmed > 0) return { ...base, title: STATUS.confirmed, sub: first.label, tone: 'orange' };
  if (first) return { ...base, title: RESULT.title(0, s.unsure), sub: RESULT.unsureText, tone: 'amber' };
  if (openScan || done === 0) return { ...base, title: s.words, sub: LEAVE.text(done, spots.filter((v) => v.state === 'todo').length), tone: 'amber' };
  // Not a result: offer to scan again
  if (s.torchWeak) return { ...base, title: s.words, sub: RESULT.torchWeak, tone: 'amber', unfinished: true };
  if (s.partOpen) return { ...base, title: s.words, sub: RESULT.partOpen, tone: 'amber', unfinished: true };
  return { ...base, title: s.words, sub: RESULT.nothingText, tone: 'nothing' };
}

/** A room can have more than fifty (three rounds of up to 20 each). The strongest are first, and nobody checks that many. */
export const FAINT_FIRST = 8;
export type FaintView = 'none' | 'some' | 'all';

/** The fainter glints of a room as listed: behind one row, then the strongest few, then all. `more`: what the next row opens. */
export function faintRows<T>(faint: readonly T[], show: FaintView): { shown: readonly T[]; more: { to: FaintView; title: string; sub?: string } | null; less: boolean } {
  const n = faint.length;
  if (n === 0) return { shown: [], more: null, less: false };
  if (show === 'none') return { shown: [], more: { to: 'some', title: ROOM.faint(n), sub: ROOM.faintWhy }, less: false };
  // Two rows more are not worth a tap
  if (show === 'all' || n <= FAINT_FIRST + 2) return { shown: faint, more: null, less: true };
  return { shown: faint.slice(0, FAINT_FIRST), more: { to: 'all', title: ROOM.faintAll(n) }, less: true };
}

export const spotWords = (v: SpotLine): string => (v.weak ? STATUS.torchWeak : v.state === 'done' ? RESULT.checkedFrom : v.state === 'skipped' && !v.asked ? RESULT.skipped : v.begun ? RESULT.notFinished : RESULT.notStoodAt);
export const spotTurned = (v: SpotLine): string | undefined => (v.turned > 0 ? turnedWords(v.turned) : undefined);
