// The photos of a place: which ones, in what order, and how they are laid out. Pure: Node runs it directly
// (tools/r3-settings.test.mjs).
import type { FindState } from '../../parts/Marker';
import type { Photo, PhotoKind, PlaceRecord } from '../../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { ROOM_NAMES } from '../../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { photoLabel } from '../../data/records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { findWords, shownAs } from '../../data/verdict.ts';

export type PhotoFilter = 'all' | 'look' | 'fine';
export type PhotoItem = {
  photo: Photo;
  /** the find, or the room for a picture of the whole room */
  name: string;
  /** null = not of a find */
  state: Extract<FindState, 'likely' | 'confirmed' | 'unsure' | 'fine'> | null;
  /** "Not sure", '' without a find */
  words: string;
  /** "torch on" */
  kind: string;
};

const ORDER: PhotoKind[] = ['torchOn', 'torchOff', 'closeUp', 'wide', 'dark'];

/** Newest first; the photos of one look stay together, torch on before torch off. A blurred copy stands in for its original. */
export function photoItems(rec: PlaceRecord): PhotoItem[] {
  const blurred = new Set(rec.photos.map((p) => p.blurredFrom));
  const finds = new Map(rec.finds.map((f, i) => [f.id, { f, i }]));
  const rooms = new Map(rec.rooms.map((r) => [r.id, r]));
  const place = (p: Photo) => finds.get(p.findId ?? '')?.i ?? -1;
  return rec.photos.filter((p) => !blurred.has(p.id))
    .sort((a, b) => b.at - a.at || place(a) - place(b) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.id < b.id ? -1 : 1))
    .map((photo) => {
      const f = finds.get(photo.findId ?? '')?.f;
      const room = rooms.get(photo.roomId);
      return {
        photo, name: f?.label ?? room?.name ?? ROOM_NAMES.other, state: f ? shownAs(f) : null, words: f ? findWords(f) : '',
        kind: photoLabel(rec, photo).toLowerCase(),
      };
    });
}

/** A picture of the whole room is neither to look at nor fine: it is only in "All". */
export const filterPhotos = (items: readonly PhotoItem[], filter: PhotoFilter): PhotoItem[] =>
  items.filter((x) => filter === 'all' || (x.state !== null && (filter === 'fine') === (x.state === 'fine')));

/** What is said about it, and shown under its name. */
export const photoWords = (x: PhotoItem): string => {
  const all = [x.words, x.kind].filter(Boolean).join(', ');
  return all.charAt(0).toUpperCase() + all.slice(1);
};

export type GridRow = {
  /** lead: one large on the left, two small on the right. even: all the same */
  kind: 'lead' | 'even';
  /** index of its first photo */
  from: number;
  count: number;
  height: number;
  /** how many fit across, so that a short last row keeps its size on wide windows */
  across: number;
};

export const GRID_GAP = 2;
/** From here on (tablets, unfolded) all photos are the same size: a large one would fill the window. */
const WIDE = 600;

/** The rows of screen 096: one large with two small, three small, one across, and again. What is left over still fills its row. */
export function gridRows(total: number, width: number): GridRow[] {
  const rows: GridRow[] = [];
  if (width >= WIDE) {
    const across = Math.max(4, Math.floor(width / 170));
    const height = Math.round(((width - GRID_GAP * (across - 1)) / across) * 1.26);
    for (let from = 0; from < total; from += across) rows.push({ kind: 'even', from, count: Math.min(across, total - from), height, across });
    return rows;
  }
  const small = Math.round(((width - 2 * GRID_GAP) / 3) * 1.26);
  const turns = ['lead', 'three', 'one'] as const;
  for (let from = 0, i = 0; from < total; i++) {
    const left = total - from;
    const turn = turns[i % 3];
    const count = turn === 'one' ? 1 : Math.min(3, left);
    if (turn === 'lead' && count === 3) rows.push({ kind: 'lead', from, count, height: 2 * small + GRID_GAP, across: 3 });
    else rows.push({ kind: 'even', from, count, height: count === 1 ? Math.round(width * 0.6) : count === 2 ? Math.round(small * 1.3) : small, across: count });
    from += count;
  }
  return rows;
}

/** After a photo was deleted: the next one, else the one before it. Null = that was the last. */
export function nextTo(ids: readonly string[], id: string): string | null {
  const at = ids.indexOf(id);
  return at < 0 ? null : (ids[at + 1] ?? ids[at - 1] ?? null);
}
