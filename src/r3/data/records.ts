// Pure functions over one place's record: reading it safely, taking things out of it, and what the screens show of it.
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { currentFinds, fainterFinds, type PlaceStatus, placeStatus, type RoomStatus, roomStatus, scansOf, shownAs } from './verdict.ts';
// @ts-ignore TS5097
import { REPORT } from './copy.ts';
// @ts-ignore TS5097
import { addLayout } from '../scan/plan.ts';
// @ts-ignore TS5097
import { offsetOf, short } from './scanMachine.ts';
// @ts-ignore TS5097
import { type StageData, stageOf } from '../shell/stage.ts';
import type { RoomShapeEvent } from '@glint';
import type { Case, Find, KeepFor, Observation, OtherCheck, Photo, Place, PlaceRecord, Report, Room, Scan, SpotKey, ThumbLook, Zone } from './types';

/** Raise it when PlaceRecord changes, and add the step from the old number to MIGRATIONS. */
export const SCHEMA = 1;
export type Migration = (old: Record<string, unknown>) => Record<string, unknown>;
/** MIGRATIONS[n] turns version n into n + 1. */
export const MIGRATIONS: Record<number, Migration> = {};

/** damaged = can't be read; newer = written by a newer version of the app. Both are left alone on the phone. */
export type Problem = 'damaged' | 'newer';

const LISTS = ['rooms', 'scans', 'finds', 'observations', 'photos', 'cases', 'reports'] as const;

export function parseRecord(text: string, id: string, migrations = MIGRATIONS, schema = SCHEMA): PlaceRecord | Problem {
  try {
    let raw = JSON.parse(text) as Record<string, unknown>;
    if (raw === null || typeof raw !== 'object' || typeof raw.v !== 'number') return 'damaged';
    if (raw.v > schema) return 'newer';
    while ((raw.v as number) < schema) {
      const from = raw.v as number;
      const step = migrations[from];
      if (!step) return 'damaged';
      raw = { ...step(raw), v: from + 1 };
    }
    const place = raw.place as Place | undefined;
    if (place?.id !== id || typeof place.name !== 'string' || LISTS.some((k) => !Array.isArray(raw[k]))) return 'damaged';
    return raw as unknown as PlaceRecord;
  } catch {
    return 'damaged';
  }
}

export const emptyRecord = (place: Place): PlaceRecord => ({
  v: SCHEMA, place, rooms: [], scans: [], finds: [], observations: [], photos: [], cases: [], reports: [],
});

/** Vault ids of every picture in a record. */
export const picturesOf = (rec: Pick<PlaceRecord, 'rooms' | 'photos'>): string[] => [
  ...rec.photos.map((p) => p.pictureId), ...rec.rooms.flatMap((r) => [r.pictureId, r.thumbId].filter((id) => !!id) as string[]),
];

// ---- taking things out ----

/** A record that never had the list stays without it. */
const withChecks = (rec: PlaceRecord, checks: OtherCheck[]): Pick<PlaceRecord, 'checks'> => (rec.checks || checks.length > 0 ? { checks } : {});

/** A room with everything that belongs to it, and the record without it. */
export function takeRoom(rec: PlaceRecord, roomId: string): { rest: PlaceRecord; taken: PlaceRecord } {
  const finds = new Set(rec.finds.filter((f) => f.roomId === roomId).map((f) => f.id));
  const cases = new Set(rec.cases.filter((c) => finds.has(c.findId)).map((c) => c.id));
  const mine = {
    rooms: (r: Room) => r.id === roomId,
    scans: (s: Scan) => s.roomId === roomId,
    finds: (f: Find) => finds.has(f.id),
    observations: (o: Observation) => finds.has(o.findId),
    photos: (p: Photo) => p.roomId === roomId,
    cases: (c: Case) => cases.has(c.id),
    // "What was checked" is about the whole place and stays
    reports: (r: Report) => (r.findId !== null && finds.has(r.findId)) || (r.caseId !== null && cases.has(r.caseId)),
  };
  const split = <T>(list: T[], is: (x: T) => boolean): [T[], T[]] => [list.filter((x) => !is(x)), list.filter(is)];
  const [rooms, tRooms] = split(rec.rooms, mine.rooms);
  if (tRooms.length === 0) return { rest: rec, taken: { ...emptyRecord(rec.place) } };
  const [scans, tScans] = split(rec.scans, mine.scans);
  const [fs, tFinds] = split(rec.finds, mine.finds);
  const [observations, tObs] = split(rec.observations, mine.observations);
  const [photos, tPhotos] = split(rec.photos, mine.photos);
  const [cs, tCases] = split(rec.cases, mine.cases);
  const [reports, tReports] = split(rec.reports, mine.reports);
  // Wi-Fi is about the whole place (roomId null) and stays
  const [checks, tChecks] = split(rec.checks ?? [], (c: OtherCheck) => c.roomId === roomId);
  return {
    rest: { ...rec, rooms, scans, finds: fs, observations, photos, cases: cs, reports, ...withChecks(rec, checks) },
    taken: { ...rec, rooms: tRooms, scans: tScans, finds: tFinds, observations: tObs, photos: tPhotos, cases: tCases, reports: tReports, ...withChecks(rec, tChecks) },
  };
}

/** Moves a room and all of it to another place: its case and report go with it. */
export function moveRoomBetween(from: PlaceRecord, to: PlaceRecord, roomId: string): { from: PlaceRecord; to: PlaceRecord } {
  const { rest, taken } = takeRoom(from, roomId);
  if (taken.rooms.length === 0 || to.rooms.some((r) => r.id === roomId)) return { from: rest, to };
  const order = 1 + Math.max(-1, ...to.rooms.map((r) => r.order));
  return {
    from: rest,
    to: {
      ...to,
      rooms: [...to.rooms, ...taken.rooms.map((r) => ({ ...r, order, unit: '' }))],
      scans: [...to.scans, ...taken.scans], finds: [...to.finds, ...taken.finds],
      observations: [...to.observations, ...taken.observations], photos: [...to.photos, ...taken.photos],
      cases: [...to.cases, ...taken.cases], reports: [...to.reports, ...taken.reports],
      ...withChecks(to, [...(to.checks ?? []), ...(taken.checks ?? [])].sort((a, b) => a.at - b.at)),
    },
  };
}

/** A photo, with the blurred copy made from it or the original it was made from: deleting one must not leave the other. */
export function photoFamily(rec: PlaceRecord, photoId: string): Photo[] {
  const p = rec.photos.find((x) => x.id === photoId);
  if (!p) return [];
  const root = p.blurredFrom ?? p.id;
  return rec.photos.filter((x) => x.id === root || x.blurredFrom === root);
}

export function withoutPhotos(rec: PlaceRecord, gone: ReadonlySet<string>): PlaceRecord {
  if (gone.size === 0) return rec;
  const keep = (id: string | null) => (id !== null && gone.has(id) ? null : id);
  return {
    ...rec,
    photos: rec.photos.filter((p) => !gone.has(p.id)),
    observations: rec.observations.map((o) =>
      gone.has(o.torchOnPhotoId ?? '') || gone.has(o.torchOffPhotoId ?? '')
        ? { ...o, torchOnPhotoId: keep(o.torchOnPhotoId), torchOffPhotoId: keep(o.torchOffPhotoId) }
        : o),
  };
}

/** A scan and the finds that were first seen in it (Discard). A find the user decided about stays. */
export function withoutScan(rec: PlaceRecord, scanId: string): PlaceRecord {
  const cased = new Set(rec.cases.map((c) => c.findId));
  const gone = new Set(
    rec.finds.filter((f) => f.firstSeenScanId === scanId && f.userVerdict === 'none' && !cased.has(f.id)).map((f) => f.id),
  );
  return { ...withoutFinds(rec, gone), scans: rec.scans.filter((s) => s.id !== scanId) };
}

/**
 * For a spot that was turned past again in another orientation session: its earlier part found the same things, but those
 * directions can't be compared with the new ones and mean nothing now, so each would be listed twice. Stays: what the user
 * decided, what has a case or a report, and what was looked at in any other way.
 */
export function withoutOldLook(rec: PlaceRecord, scanId: string, spotKey: SpotKey, session: string): PlaceRecord {
  const used = new Set([...rec.cases.map((c) => c.findId), ...rec.reports.map((r) => r.findId)]);
  const gone = new Set(rec.finds.filter((f) => {
    if (f.firstSeenScanId !== scanId || f.userVerdict !== 'none' || used.has(f.id)) return false;
    const seen = rec.observations.filter((o) => o.findId === f.id);
    return seen.length > 0 && seen.every((o) => o.scanId === scanId && o.spotKey === spotKey && o.direction?.heading?.session !== session);
  }).map((f) => f.id));
  return gone.size > 0 ? withoutFinds(rec, gone) : rec;
}

/** See db.takeBackSpots. */
export function withoutVisit(rec: PlaceRecord, was: Scan, findIds: readonly string[]): PlaceRecord {
  const now = rec.scans.find((s) => s.id === was.id);
  if (!now) return rec;
  const old = new Map(was.spots.map((v) => [v.key, v]));
  // A place that this visit asked for, and nobody finished, was not there before
  const spots = now.spots.flatMap((v) => (v.state === 'done' ? [v] : old.has(v.key) ? [old.get(v.key)!] : []));
  const more = spots.some((v) => v.state === 'done' && old.get(v.key)?.state !== 'done');
  const left = spots.some((v) => v.state === 'todo');
  // Nothing got done: exactly as it was
  const scan: Scan = !more ? { ...was, spots } : left ? { ...now, spots, state: 'paused', pausedWhy: 'saved', endedAt: null }
    : { ...now, spots, state: 'done', pausedWhy: null, endedAt: Math.max(...spots.map((v) => v.endedAt ?? 0)) };
  const used = new Set([...rec.cases.map((c) => c.findId), ...rec.reports.map((r) => r.findId)]);
  const open = new Set(spots.filter((v) => v.state !== 'done').map((v) => v.key));
  const mine = new Set(findIds);
  const gone = new Set(rec.finds.filter((f) => mine.has(f.id) && f.userVerdict === 'none' && !used.has(f.id)
    && rec.observations.filter((o) => o.findId === f.id).every((o) => o.scanId === was.id && o.spotKey !== null && open.has(o.spotKey))).map((f) => f.id));
  return { ...withoutFinds(rec, gone), scans: rec.scans.map((s) => (s.id === was.id ? scan : s)) };
}

/** See db.shapeRoom. Null = no room here has that picture. */
export function withShape(rec: PlaceRecord, e: Pick<RoomShapeEvent, 'pictureId' | 'layout' | 'spots'>): PlaceRecord | null {
  const from = rec.rooms.find((r) => r.pictureId === e.pictureId)?.pictureFrom;
  const { layout } = e;
  if (!from || !layout) return null;
  const visit = rec.scans.find((s) => s.id === from.scanId)?.spots.find((v) => v.key === from.spotKey);
  if (!visit) return null;
  const offset = offsetOf(visit, from.heading);
  const turn = offset ?? 0; // as glintsOfSweep: without a comparable heading the sweep's own start is the 0
  const scans = rec.scans.map((s) => {
    if (s.id !== from.scanId) return s;
    const { flat: _, ...rest } = s;
    // Only the first place has distances to plan with (scanMachine visitWith)
    return { ...rest, spots: s.spots.map((v, i) => {
      const all = i === 0 && v.key === from.spotKey ? addLayout(offset === null ? null : (v.layout ?? null), layout, turn) : null;
      return all ? { ...v, layout: short(all) } : v;
    }) };
  });
  const apart = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
  const observations = rec.observations.map((o) => {
    if (o.scanId !== from.scanId || o.spotKey !== from.spotKey || !o.onPicture) return o;
    const { rel, elevation } = o.onPicture.band ?? o.onPicture;
    const s = e.spots.find((x) => apart(x.picRel + turn, rel) < 0.01 && Math.abs(x.picElevation - elevation) < 0.01);
    return s && s.metres !== null && layout.sure !== false ? { ...o, onPicture: { ...o.onPicture, metres: s.metres } } : o;
  });
  return { ...rec, scans, observations };
}

/** Of a picture made again the places are not quite the same. Two finds that near each other move alike. */
const SAME_PLACE = 0.5;

/**
 * The photos of a floor lap came into a room (event onRoomShape with `floor`), and show some of its finds a little elsewhere. Null = none
 * of them is in it, or all stand there already.
 */
export function withMoved(rec: PlaceRecord, e: Pick<RoomShapeEvent, 'pictureId' | 'spots'>): PlaceRecord | null {
  const from = rec.rooms.find((r) => r.pictureId === e.pictureId)?.pictureFrom;
  const visit = from && rec.scans.find((s) => s.id === from.scanId)?.spots.find((v) => v.key === from.spotKey);
  if (!from || !visit) return null;
  const turn = offsetOf(visit, from.heading) ?? 0; // as withShape
  const side = (a: number, b: number) => ((((a - b + 180) % 360) + 360) % 360) - 180;
  let any = false;
  const observations = rec.observations.map((o) => {
    if (o.scanId !== from.scanId || o.spotKey !== from.spotKey || !o.onPicture) return o;
    const { rel, elevation } = o.onPicture;
    const band = o.onPicture.band ?? { rel, elevation };
    const near = e.spots.flatMap((s) => (s.was ? [{ s, d: Math.hypot(side(s.was[0] + turn, band.rel), s.was[1] - band.elevation) }] : [])).sort((a, b) => a.d - b.d)[0];
    if (!near || !(near.d < SAME_PLACE)) return o;
    const to = { rel: side(near.s.picRel + turn, 0), elevation: near.s.picElevation };
    if (Math.abs(side(to.rel, rel)) < 0.01 && Math.abs(to.elevation - elevation) < 0.01) return o;
    any = true;
    return { ...o, onPicture: { ...o.onPicture, ...to, band } };
  });
  return any ? { ...rec, observations } : null;
}

function withoutFinds(rec: PlaceRecord, gone: ReadonlySet<string>): PlaceRecord {
  return {
    ...rec,
    finds: rec.finds.filter((f) => !gone.has(f.id)),
    observations: rec.observations.filter((o) => !gone.has(o.findId)),
    photos: rec.photos.filter((p) => p.findId === null || !gone.has(p.findId)),
  };
}

/** A confirmed camera or an open case: nothing here is ever removed by itself. */
export const isGuarded = (rec: PlaceRecord) =>
  rec.finds.some((f) => f.userVerdict === 'confirmed') || rec.cases.some((c) => c.closedAt === null);

/**
 * "Keep scans for": without the old scans in which nothing was found. Null = the whole place can go. A scan with a likely or
 * "Not sure" find stays, however old, and so does one with a time in the future (the clock was changed).
 */
export function withoutOld(rec: PlaceRecord, keepFor: KeepFor, now: number): PlaceRecord | null {
  if (keepFor === 'always' || isGuarded(rec)) return rec;
  const limit = now - keepFor * 86_400_000;
  const open = new Set(rec.finds.filter((f) => shownAs(f) !== 'fine').map((f) => f.id));
  const kept = new Set(rec.finds.filter((f) => open.has(f.id)).map((f) => f.firstSeenScanId));
  for (const o of rec.observations) if (open.has(o.findId)) kept.add(o.scanId);
  const old = rec.scans.filter((s) => s.state !== 'running' && (s.endedAt ?? s.startedAt) < limit && !kept.has(s.id));
  // things checked one by one, without a scan
  const loose = new Set(rec.finds.filter((f) => f.firstSeenScanId === null && !open.has(f.id) && f.at < limit).map((f) => f.id));
  // Other checks go when they are old, unless something in the dark was found by one and is still open
  const checks = (rec.checks ?? []).filter((c) => c.at >= limit || (c.kind === 'dark' && c.glowed && open.size > 0));
  if (old.length === 0 && loose.size === 0) return checks.length === (rec.checks?.length ?? 0) ? rec : { ...rec, checks };
  const oldIds = new Set(old.map((s) => s.id));
  const goneFinds = new Set(rec.finds.filter((f) => !open.has(f.id) && (loose.has(f.id) || oldIds.has(f.firstSeenScanId ?? ''))).map((f) => f.id));
  const scans = rec.scans.filter((s) => !oldIds.has(s.id));
  const finds = rec.finds.filter((f) => !goneFinds.has(f.id));
  // A room that was scanned and has nothing left goes too. One that was never scanned is still on the user's list.
  const used = new Set([...scans.map((s) => s.roomId), ...finds.map((f) => f.roomId), ...checks.flatMap((c) => c.roomId ?? [])]);
  const had = new Set([...old.map((s) => s.roomId), ...rec.finds.filter((f) => goneFinds.has(f.id)).map((f) => f.roomId)]);
  const rooms = rec.rooms.filter((r) => used.has(r.id) || !had.has(r.id));
  if (used.size === 0 && !rooms.some((r) => r.createdAt >= limit)) return null;
  const roomIds = new Set(rooms.map((r) => r.id));
  return {
    ...rec, rooms, scans, finds, ...withChecks(rec, checks),
    observations: rec.observations.filter((o) => !goneFinds.has(o.findId)),
    photos: rec.photos.filter((p) => roomIds.has(p.roomId) && !(p.findId !== null && goneFinds.has(p.findId))),
    cases: rec.cases.filter((c) => !goneFinds.has(c.findId)),
    reports: rec.reports.filter((r) => r.findId === null || !goneFinds.has(r.findId)),
  };
}

/** Scans that were running when the app was killed. */
export function pauseCutOff(rec: PlaceRecord): PlaceRecord {
  if (!rec.scans.some((s) => s.state === 'running')) return rec;
  return { ...rec, scans: rec.scans.map((s) => (s.state === 'running' ? { ...s, state: 'paused', pausedWhy: 'closed' } : s)) };
}

// ---- views ----

/** RoomSmall.VERSION: small room pictures with a lower one, or none, are made again once (shell/smallPictures.ts). */
export const SMALL_PICTURE = 4;
/** After so many failures the old one stays for good. */
export const SMALL_TRIES = 3;
function smallDone(rec: PlaceRecord, r: Room): boolean {
  if ((r.thumbTries ?? 0) >= SMALL_TRIES) return true;
  const look = r.thumbLook;
  if (r.thumbOld || !look || look.v < SMALL_PICTURE || look.again) return false;
  // A find that was added after the picture was made, or before its sweep: nobody worked out yet where it is on it
  const { marks, open } = drawnMarks(stageOf(rec, r.id));
  if (!marks.every(([rel, elevation]) => placeOn(look, rel, elevation) !== null)) return false;
  // The most important find belongs on it. When another one has become that and is not to be seen: turn the picture to it, once.
  // Where it was the first already and still isn't there, no side shows it. A picture that shows it stays, whatever else changed
  if (open === 0 || placeOn(look, ...marks[0])![0] >= 0) return true;
  return (look.open ?? 0) > 0 && isAt(look.marks[0], ...marks[0]);
}

/**
 * What a small picture is asked the place of: every find that has one on the big picture, the most important first (sortFinds). The
 * first `open` of them decide from which side it is taken; one that is "not a camera", or where no lens was seen, never does.
 */
export function drawnMarks(stage: StageData): { marks: [rel: number, elevation: number][]; open: number } {
  const on = stage.markers.filter((m) => m.state !== 'unseen');
  const [open, fine] = [on.filter((m) => m.state !== 'fine'), on.filter((m) => m.state === 'fine')];
  return { marks: [...open, ...fine].map((m) => [m.rel, m.elevation]), open: open.length };
}

/** Degrees between a find and the direction it was drawn for: they are the same number, but for rounding. */
const SAME = 0.5;

/** x and y on the small picture, -1 = not to be seen in it. Null = nobody worked out where it is. */
export function placeOn(look: ThumbLook, rel: number, elevation: number): [x: number, y: number] | null {
  const best = [...look.marks].sort((a, b) => off(a, rel, elevation) - off(b, rel, elevation))[0];
  return isAt(best, rel, elevation) ? [best[2], best[3]] : null;
}
const off = (m: ThumbLook['marks'][number], rel: number, elevation: number) =>
  Math.max(Math.abs(((((m[0] - rel + 180) % 360) + 360) % 360) - 180), Math.abs(m[1] - elevation));
const isAt = (m: ThumbLook['marks'][number] | undefined, rel: number, elevation: number) => m !== undefined && off(m, rel, elevation) <= SAME;

/** A room whose picture was replaced: nothing that was known about the small one is true of the new one. */
export function withoutSmall(room: Room): Room {
  const { thumbId: _, thumbLook: _l, thumbOld: _o, thumbTries: _t, ...rest } = room;
  return rest;
}

export type RoomSummary = Pick<Room, 'id' | 'name' | 'kind' | 'floor' | 'unit' | 'order' | 'pictureId' | 'thumbId'> & {
  status: RoomStatus;
  /**
   * SMALL_PICTURE: its small picture is as good as it gets. Anything else, or missing = look whether it has to be made again. A number,
   * because the index outlives an update: one that only said "done" would mean the pictures of the version before
   */
  smallDone?: number;
};
/** What lists need, kept in the index so they don't have to open every place. */
export type PlaceSummary = Place & {
  rooms: RoomSummary[];
  status: PlaceStatus;
  firstScanAt: number | null;
  lastScanAt: number | null;
  /** of the last scan, for its dates */
  zone: Zone | null;
  guarded: boolean;
};

export const sortRooms = <T extends Pick<Room, 'order' | 'id'>>(rooms: readonly T[]): T[] =>
  [...rooms].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));

export function summarise(rec: PlaceRecord): PlaceSummary {
  const rooms = sortRooms(rec.rooms).map((r) => {
    const { id, name, kind, floor, unit, order, pictureId, thumbId } = r;
    return { id, name, kind, floor, unit, order, pictureId, ...(thumbId ? { thumbId } : {}), ...(smallDone(rec, r) ? { smallDone: SMALL_PICTURE } : {}), status: roomStatus(rec, id) };
  });
  const scans = [...rec.scans].sort((a, b) => a.startedAt - b.startedAt);
  const last = scans.at(-1);
  return {
    ...rec.place, rooms, status: placeStatus(rooms.map((r) => r.status)), firstScanAt: scans[0]?.startedAt ?? null,
    lastScanAt: last ? (last.endedAt ?? last.startedAt) : null, zone: last?.zone ?? null, guarded: isGuarded(rec),
  };
}

export type RoomView = {
  place: Place;
  room: Room;
  status: RoomStatus;
  /** what to look at first, first */
  finds: Find[];
  /** newest first */
  /** weaker glints, listed on request */
  faint: Find[];
  scans: Scan[];
  /** a scan to carry on: newScan(room.kind, openScan.spots) */
  openScan: Scan | null;
  photos: Photo[];
};

export function roomView(rec: PlaceRecord, roomId: string): RoomView | null {
  const room = rec.rooms.find((r) => r.id === roomId);
  if (!room) return null;
  const scans = scansOf(rec, roomId);
  return {
    place: rec.place, room, status: roomStatus(rec, roomId), finds: currentFinds(rec, roomId), faint: fainterFinds(rec, roomId), scans,
    openScan: scans[0] && scans[0].state !== 'done' ? scans[0] : null, photos: rec.photos.filter((p) => p.roomId === roomId),
  };
}

export type FindView = {
  place: Place;
  room: Room;
  find: Find;
  /** newest first */
  observations: Observation[];
  photos: Photo[];
  /**
   * for the torch on / torch off slider: from the newest look that has both. Once the user has confirmed it, from the first one:
   * that is the photo in which it was marked, and a later look may show another thing
   */
  torchOn: Photo | null;
  torchOff: Photo | null;
  /** the whole picture of the look that those two are from, when that was a close-up */
  wide: Photo | null;
  /**
   * the whole picture of the newest close-up, when that was another look: a further picture, never the main one. One in which
   * the find could not be told from other things only when there is no other: it must not take the place of a good one
   */
  later: Photo | null;
  /** the newest one, open or closed */
  case: Case | null;
};

export function findView(rec: PlaceRecord, findId: string): FindView | null {
  const find = rec.finds.find((f) => f.id === findId);
  const room = rec.rooms.find((r) => r.id === find?.roomId);
  if (!find || !room) return null;
  const observations = rec.observations.filter((o) => o.findId === findId).sort((a, b) => b.at - a.at);
  const pair = find.userVerdict === 'confirmed' ? observations.findLast((o) => o.torchOnPhotoId)
    : (observations.find((o) => o.torchOnPhotoId && o.torchOffPhotoId) ?? observations.find((o) => o.torchOnPhotoId));
  const photo = (id: string | null | undefined) => rec.photos.find((p) => p.id === id) ?? null;
  const wides = rec.photos.filter((p) => p.findId === findId && p.kind === 'closeUp' && p.blurredFrom === null).sort((a, b) => b.at - a.at);
  const others = wides.filter((p) => p.at !== pair?.at);
  const unclear = (p: Photo) => observations.some((o) => o.at === p.at && o.elsewhere);
  return {
    place: rec.place, room, find, observations, photos: rec.photos.filter((p) => p.findId === findId),
    torchOn: photo(pair?.torchOnPhotoId), torchOff: photo(pair?.torchOffPhotoId),
    wide: wides.find((p) => p.at === pair?.at) ?? null, later: others.find((p) => !unclear(p)) ?? others[0] ?? null,
    case: rec.cases.filter((c) => c.findId === findId).sort((a, b) => b.openedAt - a.openedAt)[0] ?? null,
  };
}

/**
 * What a photo is, in words. A close-up made after the find was marked says so: nobody has checked that it shows the same thing.
 * The photos of a look have its time.
 */
export function photoLabel(rec: Pick<PlaceRecord, 'observations' | 'photos'>, p: Photo): string {
  const at = rec.photos.find((x) => x.id === p.blurredFrom)?.at ?? p.at;
  const looks = rec.observations.filter((o) => o.findId === p.findId);
  const look = looks.find((o) => o.at === at && o.source === 'object');
  if (!look || !looks.some((o) => o.at < at)) return REPORT.photoKinds[p.kind];
  if (p.kind !== 'closeUp') return REPORT.laterKind(REPORT.photoKinds[p.kind]);
  return look.elsewhere ? REPORT.laterElsewhere : REPORT.later;
}

// ---- names and lists ----

export const NAME_MAX = 40;
const EXTENDS = /^[\p{M}\u200d\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}]$/u;

/** A name as it is stored: one line, no hidden direction marks, at most 40 characters, never cut inside an emoji. */
export function cleanName(raw: string): string {
  const s = raw.normalize('NFC').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const chars = Array.from(s);
  if (chars.length <= NAME_MAX) return s;
  let n = NAME_MAX;
  while (n > 0 && (EXTENDS.test(chars[n]) || chars[n - 1] === '\u200d')) n--;
  return chars.slice(0, n || NAME_MAX).join('').trim();
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
export const sameName = (a: string, b: string) => fold(a) === fold(b);

/** Every word must be somewhere: the place, its note, a room, a floor or a room number. */
export function searchPlaces<T extends PlaceSummary>(places: readonly T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...places];
  return places.filter((p) => {
    const all = fold([p.name, p.unit, p.note, ...p.rooms.flatMap((r) => [r.name, r.floor, r.unit])].join(' '));
    return words.every((w) => all.includes(w));
  });
}

const CURRENT_MS = 48 * 3_600_000;
export const placeTime = (p: Pick<PlaceSummary, 'lastScanAt' | 'createdAt'>) => p.lastScanAt ?? p.createdAt;

/** The large card (the newest place scanned in the last 48 hours) and the rest, newest first. */
export function splitPlaces<T extends PlaceSummary>(places: readonly T[], now: number): { current: T | null; rest: T[] } {
  const sorted = [...places].sort((a, b) => placeTime(b) - placeTime(a) || (a.id < b.id ? -1 : 1));
  const current = sorted.find((p) => p.lastScanAt !== null && now - p.lastScanAt < CURRENT_MS) ?? null;
  return { current, rest: sorted.filter((p) => p !== current) };
}
