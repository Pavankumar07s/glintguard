// The summary of a report: standard sentences from the stored facts, which the AI on the phone may put better. Other people
// read it, so it speaks about "the guest", says what was seen and never who did it. Pure: Node runs it directly
// (tools/r3-report.test.mjs).
import type { ExplainState, Explained } from '@/lib/explain/types';

import type { PlaceRecord } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { FactBuilder } from '../../lib/explain/core.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { AI } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { findView, sortRooms } from '../data/records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { roomStatus } from '../data/verdict.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { measuredLines } from '../panels/find/about.ts';

const READERS = 'Other people read this, so write “the guest” and never “you”.';
const GLASS = 'Glass, metal or a screw could do the same.';
const MISS = 'A scan can miss a lens that faces away or sits behind dark glass.';

const and = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** Null = nothing was measured, so there is nothing to sum up. */
export function summaryOfFind(rec: PlaceRecord, findId: string): Explained | null {
  const v = findView(rec, findId);
  const seen = v && measuredLines(v);
  if (!v || !seen) return null;
  const fb = new FactBuilder('report');
  seen.facts.allowed.forEach((n) => fb.allowed.add(n));
  const first = `Something in ${fb.label(v.room.name, 'the room', null)} shone back in the torch light.`;
  const decided = v.find.userVerdict === 'confirmed' ? 'The guest marked it as a camera.' : 'The guest has not said what it is.';
  const measured = seen.facts.lines.filter((l) => l.startsWith('It '));
  const next = v.photos.length > 0 ? 'The photos and times are on this page.' : 'The times are on this page.';
  [READERS, first, ...measured, GLASS, decided].forEach((l) => fb.add(l));
  return { text: [first, ...measured.slice(0, 2), GLASS, decided, next].join(' '), facts: fb.facts(next, { text: GLASS, strict: false }) };
}

/** Null = nothing was scanned. */
export function summaryOfPlace(rec: PlaceRecord): Explained | null {
  const rooms = sortRooms(rec.rooms).map((room) => ({ room, s: roomStatus(rec, room.id) }));
  const scanned = rooms.filter(({ s }) => s.spotsDone > 0);
  if (scanned.length === 0) return null;
  const fb = new FactBuilder('report');
  const names = (list: typeof rooms) => {
    const shown = list.slice(0, 5).map(({ room }) => fb.label(room.name, 'a room', null));
    return and(list.length > 5 ? [...shown, `${fb.n(list.length - 5)} more`] : shown);
  };
  const confirmed = rooms.filter(({ s }) => s.confirmed > 0);
  const open = rooms.filter(({ s }) => s.look + s.unsure > 0);
  const cut = scanned.filter(({ s }) => s.unfinished || s.partOpen);
  const missing = rooms.filter(({ s }) => s.spotsDone === 0);
  const weak = scanned.filter(({ s }) => s.torchWeak);
  const were = (n: number) => (n === 1 ? 'was' : 'were');
  const said = [
    rooms.length === 1 ? 'The room was scanned.' : `${fb.n(scanned.length)} of ${fb.n(rooms.length)} rooms ${were(scanned.length)} scanned.`,
    confirmed.length > 0 ? `The guest marked something as a camera in ${names(confirmed)}.` : '',
    open.length > 0 ? `Something in ${names(open)} still needs a closer look.` : confirmed.length > 0 || weak.length > 0 || rooms.some(({ s }) => s.partOpen) ? '' : 'No mark is left to look at in what was scanned.',
    weak.length > 0 ? `The torch barely showed in ${names(weak)}, so a lens could have been missed there.` : '',
    cut.length > 0 ? `The last scan of ${names(cut)} was not finished.` : '',
    missing.length > 0 ? `${names(missing)} ${were(missing.length)} not scanned.` : '',
  ].filter(Boolean);
  const next = missing.length > 0 ? 'The rooms that were not scanned still need a look.'
    : open.length > 0 ? 'Whatever was marked needs a closer look.' : 'Looking around by hand is still worth it.';
  [READERS, ...said, MISS].forEach((l) => fb.add(l));
  return { text: [...said, MISS, next].join(' '), facts: fb.facts(next, { text: MISS, strict: open.length + confirmed.length === 0 }) };
}

/** What goes into the report. The AI's words only when they are finished and speak about the guest, not to them; and it says so. */
export function summaryText(s: Pick<ExplainState, 'source' | 'text' | 'template'>): { text: string; byAi: boolean } {
  const byAi = s.source === 'model' && !/\b(?:you|your|yours|yourself|we|our|I|my)\b/i.test(s.text);
  return byAi ? { text: `${s.text} ${AI.wrote}.`, byAi } : { text: s.template, byAi };
}
