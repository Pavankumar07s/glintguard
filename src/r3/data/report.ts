// The report (screens 70, 73 and 74) from what is really stored: one structure for the page on the screen and for the PDF.
// It says what was seen and what the guest said, never who did it, and leaves out what isn't known. Pure.
import type { ReportSpec } from '@glint';

import type { Case, Find, Observation, Photo, PlaceRecord, Report, Room, Scan, Zone } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { BUILDING, REPORT, ROOM_NAMES, SPOT_BY_KEY, STATUS } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { ROOM_PICTURE } from './db.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clock, dateRange, fullMoment, longDate, zoneText } from './dates.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { findView, photoLabel, sortRooms } from './records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { findWords, foundNothing, glowed, isDismissal, roomStatus, type RoomStatus, saidLikely } from './verdict.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { checkLines } from './checks.ts';

export type ReportPicture = {
  /** vault id; read it with readPicture */
  pictureId: string;
  what: 'room' | 'photo';
  caption: string;
  /** orange dot, 0..1 of the picture */
  mark: [number, number] | null;
  /** a data URI that takes the place of the stored picture: made for this page (report/roomPicture.ts), and never stored */
  uri?: string;
};

export type ReportView = {
  title: string;
  subtitle: string;
  /** under the title: what this page is, and what it is not */
  note: string;
  date: string;
  pictures: ReportPicture[];
  rows: [string, string][];
  checks: [string, string][];
  footnote: string;
  /** fingerprints of the original photos, by the picture that shows them */
  hashes: { pictureId: string; label: string; sha256: string }[];
  /** for db.addReport once the PDF is made */
  record: Pick<Report, 'kind' | 'caseId' | 'findId' | 'hidesUnit' | 'replacesReportId'>;
};

export type ReportOptions = {
  /** "Hide my room number" */
  hideUnit?: boolean;
  /** the text of lib/explain, or its template */
  summary?: string;
  /** where the find is on the room picture, if the picture's maker knows */
  mark?: [number, number] | null;
  /** which app and which phone make this page, and when */
  made?: Made;
};

export type Made = { appVersion: string; phoneModel: string; at: number; zone: Zone };

/** The small print at the end of every report. */
const foot = (parts: (string | false)[], made: Made | undefined) =>
  [...parts, REPORT.keep, made ? REPORT.madeWith(REPORT.app(made.appVersion, made.phoneModel), fullMoment(made.at, made.zone)) : ''].filter(Boolean).join(' ');

/** With which app and phone the scan was made, when that was not this one. */
function scannedWith(s: Scan | undefined, made: Made | undefined): [string, string][] {
  if (!s || !made || !s.appVersion || (s.appVersion === made.appVersion && s.phoneModel === made.phoneModel)) return [];
  return [[REPORT.scannedWith, REPORT.app(s.appVersion, s.phoneModel)]];
}

// ---- hiding the room number ----

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Takes the room number out of free text: "Room 12B" as written, and "12B" on its own, because people also put it in the
 * name of a place or a find. A single digit alone stays: "Bedroom 1" is not a room number.
 */
export function hideUnits(text: string, units: readonly string[]): string {
  const parts = units.flatMap((u) => [u, ...(u.match(/[\p{L}\d-]*\d[\p{L}\d-]*/gu) ?? []).filter((x) => x.length > 1)]);
  let out = text;
  for (const p of [...new Set(parts)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(p)}(?![\\p{L}\\p{N}])`, 'giu'), '');
  }
  return out === text ? text : out.replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').replace(/(\s*,)+(?=\s*(,|$))/g, '').replace(/^[\s,]+|[\s,]+$/g, '');
}

function names(rec: PlaceRecord, hide: boolean) {
  const units = [rec.place.unit, ...rec.rooms.map((r) => r.unit)].filter(Boolean);
  const text = (s: string) => (hide ? hideUnits(s, units) : s);
  return {
    text,
    room: (r: Room) => text(r.name) || ROOM_NAMES[r.kind],
    where: (unit: string) => [text(rec.place.name), hide ? '' : unit].filter(Boolean).join(', '),
  };
}

// ---- for other readers ----
// "Camera confirmed" on the screen is for the person who confirmed it. In a file that others read, it is what the guest says.

export const roomForOthers = (s: Pick<RoomStatus, 'words'>): string => s.words.replace(STATUS.confirmed, REPORT.marked);

/** It glowed, and the torch never found a shine in it. */
const onlyGlowed = (seen: readonly Observation[]) => glowed(seen) && !seen.some((x) => x.source !== 'dark' && x.band !== 'none');

export function findForOthers(rec: PlaceRecord, f: Find): string {
  if (f.userVerdict === 'confirmed') return REPORT.marked;
  if (f.userVerdict !== 'none' || f.verdict === 'fine') return findWords(f);
  if (f.verdict === 'likely') return REPORT.possible;
  return onlyGlowed(rec.observations.filter((o) => o.findId === f.id)) ? REPORT.glowed : REPORT.unsure;
}

// ---- one find ----

/** What the pictures of a find show: the torch pair, the whole picture it is from, the newest later close-up, and what glowed in the dark. A blurred copy stands in for its original. */
function photosOf(rec: PlaceRecord, find: Find): { shown: Photo; original: Photo }[] {
  const v = findView(rec, find.id);
  if (!v) return [];
  const dark = v.photos.find((p) => p.kind === 'dark' && p.blurredFrom === null);
  return [v.torchOn, v.torchOff, v.wide, v.later, dark].flatMap((p) => {
    if (!p) return [];
    const original = p.blurredFrom ? (rec.photos.find((x) => x.id === p.blurredFrom) ?? p) : p;
    return [{ original, shown: rec.photos.find((x) => x.blurredFrom === original.id) ?? p }];
  });
}

function checkedFrom(rec: PlaceRecord, find: Find): string {
  const scan = rec.scans.find((s) => s.id === find.firstSeenScanId);
  const spots = (scan?.spots ?? []).filter((v) => v.state === 'done').map((v) => SPOT_BY_KEY[v.key].short);
  const looks = rec.observations.filter((o) => o.findId === find.id);
  if (spots.length === 0) return looks.length > 0 && looks.every((o) => o.source === 'dark') ? REPORT.darkOnly : REPORT.closeUpOnly;
  const all = spots.join(', ');
  return all.charAt(0).toUpperCase() + all.slice(1);
}

/** The report of a find: the first one, or the corrected one once its case was closed. Null = no such find. */
export function reportOfFind(rec: PlaceRecord, findId: string, o: ReportOptions = {}): ReportView | null {
  const v = findView(rec, findId);
  if (!v) return null;
  const { find, room } = v;
  const hide = o.hideUnit === true;
  const n = names(rec, hide);
  const c = v.case;
  const closed = c && c.closedAt !== null && c.closedWhy !== null && isDismissal(find.userVerdict) ? { ...c, closedAt: c.closedAt, closedWhy: c.closedWhy } : null;
  // The 3D picture is not an image: a report shows the small one that was made with it
  const shot = room.pictureId?.startsWith(ROOM_PICTURE) ? (room.thumbId ?? null) : room.pictureId;
  const roomPicture: ReportPicture[] = shot
    ? [{ pictureId: shot, what: 'room', caption: BUILDING.approximate, mark: closed ? null : (o.mark ?? null) }]
    : [];
  const subtitle = n.where(room.unit || rec.place.unit);
  const where: [string, string] = [REPORT.where, [n.text(find.label), n.room(room)].filter(Boolean).join(', ')];
  const found: [string, string] = [REPORT.found, fullMoment(find.at, find.zone)];
  if (closed) return corrected(rec, find, closed, { roomPicture, subtitle, where, found, hide, made: o.made });

  const photos = photosOf(rec, find);
  const confirmed = find.userVerdict === 'confirmed' && find.decidedAt !== null
    ? [REPORT.confirmedBy(fullMoment(find.decidedAt, c?.zone ?? find.zone)), ...(c?.steps[1] ? [REPORT.notTouched] : [])].join(' ')
    : REPORT.notConfirmed;
  const summary = n.text(o.summary?.trim() ?? '');
  const glow = onlyGlowed(v.observations);
  // The words are about the photo that is shown. If that look didn't say "likely", a later close-up did, and it may show another thing
  const look = v.observations.find((x) => x.torchOnPhotoId !== null && x.torchOnPhotoId === v.torchOn?.id);
  const raised = find.userVerdict === 'confirmed' && find.verdict === 'likely' && look !== undefined && !saidLikely(look) && look !== v.observations[0];
  // It never shone back by itself: only a close-up in which more than one thing did
  const several = v.observations.some((x) => x.elsewhere === 'several') && !v.observations.some((x) => x.band !== 'none');
  return {
    title: find.userVerdict === 'confirmed' ? REPORT.byTheGuest : find.verdict === 'likely' ? REPORT.possible : glow ? REPORT.glowed : REPORT.unsure,
    subtitle, note: REPORT.about,
    date: longDate(find.at, find.zone),
    pictures: [
      ...roomPicture,
      ...photos.map(({ shown }): ReportPicture => ({ pictureId: shown.pictureId, what: 'photo', caption: photoLabel(rec, shown), mark: null })),
    ],
    rows: [
      found, where,
      [REPORT.why, { likely: REPORT.whyLikely, unsure: glow ? REPORT.whyGlowed : several ? REPORT.whySeveral : REPORT.whyUnsure, fine: REPORT.whyFine }[raised ? 'unsure' : find.verdict]],
      [REPORT.checkedFrom, checkedFrom(rec, find)],
      ...scannedWith(rec.scans.find((s) => s.id === find.firstSeenScanId), o.made),
      [REPORT.sinceThen, confirmed],
      ...(c?.policeRef ? [[REPORT.policeRef, c.policeRef] as [string, string]] : []),
      ...(summary ? [[REPORT.summary, summary] as [string, string]] : []),
    ],
    checks: [],
    footnote: foot([photos.length > 0 && REPORT.photosNote, REPORT.notProof], o.made),
    hashes: photos.map(({ shown, original }) => ({
      pictureId: shown.pictureId, label: `${photoLabel(rec, original)}, ${longDate(original.at, original.zone)}, ${clock(original.at, original.zone)}`, sha256: original.sha256,
    })),
    record: { kind: 'find', caseId: c?.id ?? null, findId, hidesUnit: hide, replacesReportId: null },
  };
}

function corrected(rec: PlaceRecord, find: Find, c: Case & { closedAt: number; closedWhy: keyof typeof REPORT.reasons }, x: {
  roomPicture: ReportPicture[]; subtitle: string; where: [string, string]; found: [string, string]; hide: boolean; made: Made | undefined;
}): ReportView {
  const first = rec.reports.filter((r) => r.kind === 'find' && r.findId === find.id).sort((a, b) => a.createdAt - b.createdAt)[0];
  return {
    // "It's mine" and "I was told about it" don't say that it is no camera.
    title: c.closedWhy === 'notCamera' ? REPORT.notACamera : REPORT.notHidden,
    subtitle: x.subtitle, note: REPORT.about,
    date: longDate(c.closedAt, c.zone),
    pictures: x.roomPicture,
    rows: [
      first ? [REPORT.firstReport, fullMoment(first.createdAt, first.zone)] : x.found,
      x.where,
      [REPORT.closed, REPORT.byGuest(fullMoment(c.closedAt, c.zone))],
      [REPORT.reason, REPORT.reasons[c.closedWhy]],
      ...(first ? [[REPORT.whatChanged, REPORT.replaces] as [string, string]] : []),
    ],
    checks: [],
    footnote: foot([first ? REPORT.sendToo : ''], x.made),
    hashes: [],
    record: { kind: 'corrected', caseId: c.id, findId: find.id, hidesUnit: x.hide, replacesReportId: first?.id ?? null },
  };
}

// ---- a whole place ----

/** "What was checked": every room, also the ones that weren't. */
export function reportOfPlace(rec: PlaceRecord, o: Pick<ReportOptions, 'hideUnit' | 'summary' | 'made'> = {}): ReportView {
  const hide = o.hideUnit === true;
  const n = names(rec, hide);
  const scans = [...rec.scans].sort((a, b) => a.startedAt - b.startedAt);
  const last = scans.at(-1);
  const rooms = sortRooms(rec.rooms).map((room) => ({ room, s: roomStatus(rec, room.id) }));
  // The dates are of everything that was checked, also in other ways
  const other = [...(rec.checks ?? [])].sort((a, b) => a.at - b.at);
  const zone = last?.zone ?? other.at(-1)?.zone ?? null;
  const from = Math.min(scans[0]?.startedAt ?? Infinity, other[0]?.at ?? Infinity);
  const to = Math.max(last ? (last.endedAt ?? last.startedAt) : 0, other.at(-1)?.at ?? 0);
  const summary = n.text(o.summary?.trim() ?? '');
  const notes = [
    ...(rooms.some(({ s }) => s.confirmed + s.look + s.unsure > 0) ? [REPORT.notProof] : []),
    ...(rooms.some(({ s }) => foundNothing(s.tone)) ? [REPORT.notAPromise] : []),
  ];
  return {
    title: REPORT.checked,
    subtitle: n.where(rec.place.unit), note: REPORT.about,
    date: zone ? dateRange(from, to, zone, to, true) : '',
    pictures: [],
    rows: [...(zone ? [[REPORT.timeZone, zoneText(zone)] as [string, string]] : []), ...scannedWith(last, o.made), ...(summary ? [[REPORT.summary, summary] as [string, string]] : [])],
    checks: [...rooms.map(({ room, s }): [string, string] => [
      [n.room(room), room.floor, hide ? '' : room.unit].filter(Boolean).join(', '),
      s.tone === 'grey' ? REPORT.notScanned
        // "1 of 3 spots" already says how far it got
        // and what the guest says is not something that a spot has shown
        : s.confirmed > 0 || s.spotsDone === 0 || (s.unfinished && s.look + s.unsure === 0) ? roomForOthers(s)
          : REPORT.from(s.words, s.spotsDone),
    ]), ...checkLines(rec, n.room)],
    footnote: foot(notes, o.made),
    hashes: [],
    record: { kind: 'checked', caseId: null, findId: null, hidesUnit: hide, replacesReportId: null },
  };
}

/**
 * What makeReportPdf takes. `images`: data URIs by vault id. A picture that could not be read is left out together with its
 * fingerprint, so the page never lists a photo it doesn't show.
 */
export function toSpec(v: ReportView, images: ReadonlyMap<string, string>): ReportSpec {
  const text = (s: string) => (s ? s : undefined);
  const hashes = v.hashes.filter((h) => images.has(h.pictureId));
  const footnote = hashes.length > 0 ? v.footnote : v.footnote.replace(REPORT.photosNote, '').trim();
  return {
    title: v.title, subtitle: text(v.subtitle), note: text(v.note), date: text(v.date),
    images: v.pictures.flatMap((p) => {
      const uri = p.uri ?? images.get(p.pictureId);
      return uri ? [{ uri, caption: text(p.caption), mark: p.mark ?? undefined, fit: p.what === 'room' ? 'contain' as const : 'cover' as const }] : [];
    }),
    rows: v.rows, checks: v.checks, footnote: text(footnote),
    sha256s: hashes.map((h): [string, string] => [h.label, h.sha256]),
  };
}
