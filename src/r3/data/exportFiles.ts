// "Export everything": what goes into the zip, by name. Readable without the app: a text for each place and the photos in folders
// by room. The detector's scores are left out, as everywhere else. Pure: Node runs it directly (tools/r3-settings.test.mjs).
import type { Find, PlaceRecord, Scan } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { checkLines } from './checks.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { REPORT, SPOT_BY_KEY, STATUS, STEPS } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { EXPORT } from './copySettings.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { dateRange, fullMoment } from './dates.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { sortRooms } from './records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { findForOthers, roomForOthers } from './report.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { roomStatus, scansOf, stoodWords } from './verdict.ts';

/** `image`: a vault id. Its name has no ending: the native side adds the one of its file type. */
export type ExportEntry = { name: string; text: string } | { name: string; image: string };

/** A name that is allowed for a file on every computer. */
export function safeName(raw: string, fallback: string): string {
  const s = raw.replace(/[\p{Cc}/\\:*?"<>|]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[ .]+/, '');
  return Array.from(s).slice(0, 60).join('').replace(/[ .]+$/, '') || fallback;
}

/** "Bedroom", then "Bedroom 2": two entries of a zip can't have the same name. Many computers don't tell A from a. */
function namer() {
  const used = new Set<string>();
  return (folder: string, raw: string, fallback: string): string => {
    const base = safeName(raw, fallback);
    let name = folder + base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${folder}${base} ${n}`;
    used.add(name.toLowerCase());
    return name;
  };
}

const line = (label: string, value: string) => (value ? [`${label}: ${value}`] : []);

function scanLines(s: Scan): string[] {
  const done = s.spots.filter((v) => v.state === 'done');
  return [
    ...line(EXPORT.scanned, fullMoment(s.startedAt, s.zone)),
    ...line(EXPORT.spotsDone, [stoodWords(s.spots), ...done.map((v) => `${SPOT_BY_KEY[v.key].name}${v.torchWeak ? ` (${STATUS.torchWeak})` : ''}`)].join(', ')),
  ];
}

function findLines(rec: PlaceRecord, f: Find): string[] {
  const c = rec.cases.filter((x) => x.findId === f.id).sort((a, b) => b.openedAt - a.openedAt)[0];
  const photos = rec.photos.filter((p) => p.findId === f.id).sort((a, b) => a.at - b.at);
  return [
    `${f.label}: ${findForOthers(rec, f)}`,
    ...line(EXPORT.marked, fullMoment(f.at, f.zone)),
    ...(f.decidedAt === null ? [] : line(REPORT.sinceThen, `${findForOthers(rec, f)}, ${fullMoment(f.decidedAt, c?.zone ?? f.zone)}`)),
    ...(c ? line(EXPORT.steps, STEPS.list.filter((_, i) => c.steps[i]).map((s) => s.title).join(', ')) : []),
    ...line(REPORT.policeRef, c?.policeRef ?? ''),
    ...photos.map((p) => `${EXPORT.photo}: ${REPORT.photoKinds[p.kind]}, ${fullMoment(p.at, p.zone)}, ${EXPORT.fingerprint} ${p.sha256}`),
  ];
}

function textOf(rec: PlaceRecord): string {
  const { place } = rec;
  const scans = [...rec.scans].sort((a, b) => a.startedAt - b.startedAt);
  const last = scans.at(-1);
  const blocks = [
    [REPORT.about],
    [
      [place.name, place.unit].filter(Boolean).join(', '),
      ...(last ? line(EXPORT.stay, dateRange(scans[0].startedAt, last.endedAt ?? last.startedAt, last.zone, last.startedAt, true)) : []),
      ...line(EXPORT.note, place.note),
    ],
    ...sortRooms(rec.rooms).flatMap((r) => [
      [[r.name, r.floor, r.unit].filter(Boolean).join(', '), ...line(EXPORT.words, roomForOthers(roomStatus(rec, r.id)))],
      ...scansOf(rec, r.id).map(scanLines),
      ...rec.finds.filter((f) => f.roomId === r.id).sort((a, b) => a.at - b.at).map((f) => findLines(rec, f)),
    ]),
    checkLines(rec, (r) => r.name).map(([what, said]) => `${what}: ${said}`),
    [EXPORT.footer],
  ];
  return `${blocks.filter((b) => b.length > 0).map((b) => b.join('\n')).join('\n\n')}\n`;
}

export function exportEntries(places: readonly PlaceRecord[]): ExportEntry[] {
  const name = namer();
  return places.flatMap((rec): ExportEntry[] => {
    const folder = `${name('', [rec.place.name, rec.place.unit].filter(Boolean).join(', '), EXPORT.stay)}/`;
    return [
      { name: name(folder, EXPORT.about, EXPORT.about), text: textOf(rec) },
      ...sortRooms(rec.rooms).flatMap((r): ExportEntry[] => {
        const room = `${name(folder, [r.name, r.unit].filter(Boolean).join(', '), EXPORT.room)}/`;
        const labels = new Map(rec.finds.map((f) => [f.id, f.label]));
        return [
          // The 3D picture isn't an image that other apps can open; the small one is
          ...(r.thumbId ? [{ name: name(room, EXPORT.roomPicture, EXPORT.roomPicture), image: r.thumbId }] : []),
          ...rec.photos.filter((p) => p.roomId === r.id).sort((a, b) => a.at - b.at).map((p) => ({
            name: name(room, [labels.get(p.findId ?? ''), REPORT.photoKinds[p.kind].toLowerCase()].filter(Boolean).join(', '), EXPORT.photo), image: p.pictureId,
          })),
        ];
      }),
    ];
  });
}
