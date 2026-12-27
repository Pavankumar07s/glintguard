// "Bring back a backup": which of its entries may go into the store, so that nothing on the phone is replaced, no room is there
// twice and no picture is left behind. The native side (Backup.kt) reads, checks and writes; it doesn't know what the entries
// mean. Pure: Node runs it directly (tools/r3-settings.test.mjs).
import type { PlaceRecord } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { parseRecord, photoFamily, picturesOf, type Problem, takeRoom, withoutPhotos } from './records.ts';

export type BackupFile = {
  /** names of its text entries */
  entries: readonly string[];
  /** ids of its pictures */
  images: readonly string[];
  read: (name: string) => Promise<string | null>;
};
export type OnPhone = {
  /** db.getPlaces().places */
  places: readonly { id: string; problem: Problem | null; rooms: readonly { id: string }[] }[];
  /** an entry of this phone; may reject */
  read: (name: string) => Promise<string | null>;
};
export type RestorePlan = {
  /** entry names and picture ids that stay in the file */
  skip: string[];
  /** entries to store instead of what the file has */
  write: Record<string, string>;
  /** places that come back */
  places: number;
  /** places that are already here, whole */
  already: number;
  /** places of the file that can't be read */
  unreadable: number;
};

const PLACE = 'place-';

/** What was being deleted when the backup was made stays deleted. */
function withoutTrash(rec: PlaceRecord, trash: readonly { kind: string; itemId: string }[]): PlaceRecord | null {
  let out = rec;
  for (const t of trash) {
    if (t.kind === 'p') return null;
    if (t.kind === 'r') out = takeRoom(out, t.itemId).rest;
    if (t.kind === 'f') out = withoutPhotos(out, new Set(photoFamily(out, t.itemId).map((p) => p.id)));
  }
  return out;
}

async function picturesNoted(phone: OnPhone, id: string): Promise<string[]> {
  try {
    const ids: unknown = JSON.parse((await phone.read(`pics-${id}`)) ?? '[]');
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * A place that is on the phone stays as it is there, unless it is damaged: then the file's takes over. A room that is on the
 * phone, also when it was moved to another place since, doesn't come back a second time: both would own the same pictures.
 */
export async function planRestore(file: BackupFile, phone: OnPhone): Promise<RestorePlan> {
  const here = new Map(phone.places.map((p) => [p.id, p]));
  const rooms = new Set(phone.places.flatMap((p) => (p.problem === 'damaged' ? [] : p.rooms.map((r) => r.id))));
  const trash = file.entries.filter((n) => n.startsWith('trash-')).map((n) => {
    const [, kind, placeId, itemId] = n.split('-');
    return { kind, placeId, itemId };
  });
  const take = new Set<string>();
  const write: Record<string, string> = {};
  let [places, already, unreadable] = [0, 0, 0];

  for (const name of file.entries.filter((n) => n.startsWith(PLACE))) {
    const id = name.slice(PLACE.length);
    const mine = here.get(id);
    if (mine && mine.problem !== 'damaged') {
      already++;
      continue;
    }
    const text = await file.read(name).catch(() => null);
    const read = text === null ? 'damaged' : parseRecord(text, id);
    if (typeof read === 'string') {
      unreadable++;
      continue;
    }
    let rec = withoutTrash(read, trash.filter((t) => t.placeId === id));
    if (rec === null) continue;
    for (const r of rec.rooms) if (rooms.has(r.id)) rec = takeRoom(rec, r.id).rest;
    if (rec.rooms.length === 0 && read.rooms.length > 0) {
      already++;
      continue;
    }
    rec.rooms.forEach((r) => rooms.add(r.id));
    const pictures = picturesOf(rec);
    pictures.forEach((p) => take.add(p));
    take.add(name);
    // Written also when the phone has a damaged one, which would otherwise stay
    if (rec !== read || mine) write[name] = JSON.stringify(rec);
    // With what the damaged one had: the next start then deletes the pictures that nothing uses
    write[`pics-${id}`] = JSON.stringify([...new Set([...pictures, ...(mine ? await picturesNoted(phone, id) : [])])]);
    places++;
  }
  return { skip: [...file.entries, ...file.images].filter((n) => !take.has(n)), write, places, already, unreadable };
}
