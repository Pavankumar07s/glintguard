// The store of places, rooms, scans and finds (handoff docs/09-data.md), over a small storage interface: the encrypted vault
// in the app (store.ts), memory in the tests (tools/r3-data.test.mjs). No React and no React Native in here.
//
// Entries: `place-<id>` one place and everything in it: the truth.
//          `index`      what lists need of every place. Only a cache: it is rebuilt from the places when it can't be read.
//          `pics-<id>`  picture ids of a place, written before the place uses them, so no picture is ever left behind.
//          `trash-...`  a delete that must be finished, also after the app was killed. `move-...` the same for a move.
//
// Changes are made in memory at once and written in the order they were made, one job at a time. Changing calls return
// straight away; a write that fails is kept, shows in `saveError`, and is tried again with the next change or `retry()`.
// A place that can't be read is listed with its problem and never written to, so it can't harm itself or the others.
import type { NewGlint } from './glints';
import type {
  Case, CloseWhy, Find, KeepFor, NewCheck, Observation, OtherCheck, PauseWhy, Photo, PhotoKind, PictureFrom, Place, PlaceRecord, PlaceType, Report, Room, RoomKind,
  FlatWhy, Scan, SpotKey, SpotVisit, ThumbLook, UserVerdict, Zone,
} from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { defaultFindName, ROOM_NAMES } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { zoneAt } from './dates.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { cleanName, emptyRecord, moveRoomBetween, parseRecord, pauseCutOff, photoFamily, picturesOf, type PlaceSummary, type Problem, sameName, SMALL_PICTURE, SMALL_TRIES, summarise, takeRoom, withoutOld, withoutOldLook, withoutPhotos, withoutScan, withoutSmall, withoutVisit, withMoved, withShape } from './records.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { afterCloseUp, glowed, shownAs } from './verdict.ts';

export interface Storage {
  /** null = no such entry; rejects when it is there but can't be opened */
  read(name: string): Promise<string | null>;
  /** all or nothing */
  write(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  putImage(dataUri: string): Promise<{ id: string; sha256: string }>;
  removeImage(id: string): Promise<void>;
  /** false = something could not be deleted */
  wipe(): Promise<boolean>;
}

export type DbOptions = {
  now?: () => number;
  newId?: () => string;
  zone?: (at: number) => Zone;
  /** returns the function that cancels it */
  after?: (ms: number, run: () => void) => () => void;
};

/** Undo is offered for 5 s; the half second more is for a tap at the last moment. */
export const UNDO_MS = 5500;

export type SaveError = 'full' | 'failed';
export type PlacesSnapshot = {
  /** failed = the storage can't be opened now: offer "Try again" (open()) and don't call it empty */
  state: 'loading' | 'ready' | 'failed';
  /** newest first is up to splitPlaces(); a place with a problem has only what the index knew */
  places: (PlaceSummary & { problem: Problem | null })[];
  /** something waits to be stored, and "Try again" (retry()) can still do it */
  saveError: SaveError | null;
  /** photos given up for good since the start: too many were waiting for space. "Try again" can't bring them back */
  photosLost: number;
};
export type PlaceSnapshot = { state: 'loading' | 'ready' | 'missing' | Problem; rec: PlaceRecord | null };

/** A delete that can still be taken back. */
export type Deletion = {
  /** false = too late */
  undo: () => boolean;
  /**
   * Stop the clock: whoever offers Undo now says when it is over, with finish(). For a message that stays longer because the
   * phone is set to give more time. If the app is closed before that, the next start finishes the delete.
   */
  hold: () => void;
  /** delete it now instead of after 5 s (the message has gone) */
  finish: () => Promise<void>;
};

type Slot = {
  id: string;
  summary: PlaceSummary | null;
  rec: PlaceRecord | null;
  problem: Problem | null;
  loading: Promise<PlaceRecord | null> | null;
  ledger: Set<string> | null;
};
type TrashKind = 'p' | 'r' | 'f';
/** A picture that could not be stored. It stays in memory until there is space, or until its find is gone. */
type Waiting = { placeId: string; roomId: string; uri: string; link: LinkPicture };
type LinkPicture = (placeId: string, pic: { id: string; sha256: string }) => boolean;
/** Characters of data URI that may wait: 24 MB. A phone without space must not run out of memory as well. */
const MAX_WAITING = 24_000_000;
type Trash = { name: string; kind: TrashKind; placeId: string; itemId: string; cancel: (() => void) | null };

const INDEX = 'index';
/** Room pictures are entries that the native side writes itself (RoomPicture.kt), not images. */
export const ROOM_PICTURE = 'roompic.';
const placeName = (id: string) => `place-${id}`;
const picsName = (id: string) => `pics-${id}`;

export type NewRoom = { name?: string; kind: RoomKind; floor?: string; unit?: string };
export type Db = ReturnType<typeof createDb>;

export function createDb(storage: Storage, options: DbOptions = {}) {
  const now = options.now ?? Date.now;
  const zone = options.zone ?? zoneAt;
  // letters and digits only: ids are part of entry names, which join them with "-"
  const newId = options.newId ?? (() => {
    const random = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    return `x${Date.now().toString(36)}${random()}`;
  });
  const after = options.after ?? ((ms: number, run: () => void) => {
    const t = setTimeout(run, ms);
    return () => clearTimeout(t);
  });

  let state: PlacesSnapshot['state'] = 'loading';
  let slots = new Map<string, Slot>();
  let trash = new Map<string, Trash>();
  /** changed since the last start: checked again at the next one, in case the app was killed between two writes */
  let touched = new Set<string>();
  let indexText: string | null = null;
  /** room pictures that were there when the store was opened */
  let oldRoomPictures: string[] = [];
  /** places whose last write failed */
  const unsaved = new Set<string>();
  /** pictures that could not be stored, oldest first */
  let waiting: Waiting[] = [];
  let photosLost = 0;
  const queued = new Set<string>();
  let saveError: SaveError | null = null;
  let wiping = false;
  let opening: Promise<void> | null = null;

  // ---- telling the screens ----

  const listeners = new Set<() => void>();
  let placesCache: PlacesSnapshot | null = null;
  const placeCache = new Map<string, PlaceSnapshot>();
  function changed(placeId?: string) {
    placesCache = null;
    if (placeId === undefined) placeCache.clear();
    else placeCache.delete(placeId);
    [...listeners].forEach((l) => l());
  }

  const inTrash = (kind: TrashKind, placeId: string, itemId: string) => trash.has(trashName(kind, placeId, itemId));
  const trashName = (kind: TrashKind, placeId: string, itemId: string) => `trash-${kind}-${placeId}-${itemId}`;
  const placeHidden = (id: string) => inTrash('p', id, id);

  /** The record without what is waiting to be deleted. */
  function visible(rec: PlaceRecord): PlaceRecord {
    let out = rec;
    for (const t of trash.values()) {
      if (t.placeId !== rec.place.id) continue;
      if (t.kind === 'r') out = takeRoom(out, t.itemId).rest;
      if (t.kind === 'f') out = withoutPhotos(out, new Set(photoFamily(out, t.itemId).map((p) => p.id)));
    }
    return out;
  }

  /** An entry of the list for a place that could not be read and isn't in the index. */
  const unknownPlace = (id: string): PlaceSummary => ({
    id, type: 'other', name: '', unit: '', previousStayId: null, createdAt: 0, note: '', rooms: [], status: { tone: 'grey', words: '' },
    firstScanAt: null, lastScanAt: null, zone: null, guarded: true,
  });

  /** The same object again as long as nothing about that place changed, so that its row isn't drawn again for another one. */
  const listed = new WeakMap<PlaceSummary, PlacesSnapshot['places'][number]>();
  function listedOf({ id, summary, problem }: Slot): PlacesSnapshot['places'][number] {
    const had = summary && listed.get(summary);
    if (had && had.problem === problem) return had;
    const made = { ...(summary ?? unknownPlace(id)), problem };
    if (summary) listed.set(summary, made);
    return made;
  }

  function getPlaces(): PlacesSnapshot {
    placesCache ??= {
      state,
      places: [...slots.values()].filter((s) => !placeHidden(s.id)).map(listedOf),
      saveError, photosLost,
    };
    return placesCache;
  }

  const MISSING: PlaceSnapshot = { state: 'missing', rec: null };
  const LOADING: PlaceSnapshot = { state: 'loading', rec: null };
  function getPlace(id: string): PlaceSnapshot {
    const slot = slots.get(id);
    if (!slot || placeHidden(id)) return state === 'ready' ? MISSING : LOADING;
    const cached = placeCache.get(id);
    if (cached) return cached;
    const snap: PlaceSnapshot = slot.rec ? { state: 'ready', rec: visible(slot.rec) } : slot.problem && !slot.loading ? { state: slot.problem, rec: null } : LOADING;
    placeCache.set(id, snap);
    return snap;
  }

  // ---- writing, one job after another ----

  let tail: Promise<unknown> = Promise.resolve();
  function job<T>(run: () => Promise<T>): Promise<T> {
    const p = tail.then(run);
    tail = p.catch(() => undefined);
    return p;
  }
  function failed(e: unknown) {
    saveError = (e as { code?: string } | null)?.code === 'E_VAULT_FULL' ? 'full' : 'failed';
    changed();
  }

  async function writeIndex() {
    const places = [...slots.values()].flatMap((s) => (s.summary && !placeHidden(s.id) ? [s.summary] : []));
    const text = JSON.stringify({ v: 1, places, touched: [...touched] });
    if (text === indexText) return;
    await storage.write(INDEX, text);
    indexText = text;
  }

  async function ledgerOf(slot: Slot): Promise<Set<string>> {
    if (slot.ledger) return slot.ledger;
    let ids: unknown = [];
    try {
      ids = JSON.parse((await storage.read(picsName(slot.id))) ?? '[]');
    } catch {
      // Damaged: the place itself knows the pictures it uses.
    }
    slot.ledger = new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
    return slot.ledger;
  }
  const writeLedger = (slot: Slot, ids: Set<string>) => storage.write(picsName(slot.id), JSON.stringify([...ids])).then(() => { slot.ledger = ids; });

  /** The next start looks at this place again. */
  async function touch(slot: Slot) {
    if (touched.has(slot.id)) return;
    touched.add(slot.id);
    await writeIndex();
  }

  /** These pictures belong to another place now, or still do: never delete them on behalf of this one. */
  async function forgetPictures(slot: Slot, ids: string[]) {
    const ledger = await ledgerOf(slot);
    if (ids.some((id) => ledger.has(id))) await writeLedger(slot, new Set([...ledger].filter((id) => !ids.includes(id))));
  }

  async function savePlace(slot: Slot) {
    if (!slot.rec || slots.get(slot.id) !== slot) return;
    const rec = slot.rec;
    await touch(slot);
    const ledger = await ledgerOf(slot);
    const pics = picturesOf(rec);
    if (pics.some((id) => !ledger.has(id))) await writeLedger(slot, new Set([...ledger, ...pics]));
    await storage.write(placeName(slot.id), JSON.stringify(rec));
    await writeIndex();
  }

  function saveSoon(id: string) {
    for (const x of new Set([id, ...unsaved])) {
      if (queued.has(x)) continue;
      queued.add(x);
      job(async () => {
        queued.delete(x); // a change made from here on needs another write
        const slot = slots.get(x);
        if (slot) await savePlace(slot);
        unsaved.delete(x);
        if (unsaved.size > 0 || !saveError) return;
        if (waiting.length > 0) return storeWaiting();
        saveError = null;
        changed();
      }).catch((e) => {
        if (slots.has(x)) unsaved.add(x);
        failed(e);
      });
    }
  }

  function setRec(slot: Slot, rec: PlaceRecord) {
    slot.rec = rec;
    slot.summary = summarise(visible(rec));
    slot.problem = null;
    changed(slot.id);
  }

  /** Every change of a place goes through here. False = it isn't open (load it first), or it is gone. */
  function change(placeId: string, f: (rec: PlaceRecord) => PlaceRecord): boolean {
    const slot = slots.get(placeId);
    if (state !== 'ready' || wiping || !slot?.rec || placeHidden(placeId)) return false;
    const before = slot.rec;
    const rec = f(before);
    if (rec === before) return true;
    setRec(slot, rec);
    saveSoon(placeId);
    const still = new Set(picturesOf(rec));
    dropPictures(slot, picturesOf(before).filter((id) => !still.has(id)));
    return true;
  }

  /** Deletes pictures a place no longer uses, after the place was saved without them. If it fails, the next start does it. */
  function dropPictures(slot: Slot, ids: string[]) {
    if (ids.length === 0) return;
    job(async () => {
      if (unsaved.has(slot.id) || slots.get(slot.id) !== slot) return;
      await removePictures(slot, ids);
    }).catch(failed);
  }

  const removePicture = (id: string) => (id.startsWith(ROOM_PICTURE) ? storage.remove(id) : storage.removeImage(id));

  async function removePictures(slot: Slot, ids: string[]) {
    for (const id of ids) await removePicture(id);
    await forgetPictures(slot, ids);
  }

  // ---- opening ----

  function newSlot(id: string, summary: PlaceSummary | null): Slot {
    return { id, summary, rec: null, problem: null, loading: null, ledger: null };
  }

  /** Reads a place. Null = it can't be read (its snapshot says why) or there is none. */
  function load(id: string): Promise<PlaceRecord | null> {
    const slot = slots.get(id);
    if (!slot) return Promise.resolve(null);
    if (slot.rec) return Promise.resolve(slot.rec);
    slot.loading ??= (async () => {
      let found: PlaceRecord | Problem;
      try {
        const text = await storage.read(placeName(id));
        found = text === null ? 'damaged' : parseRecord(text, id);
      } catch {
        found = 'damaged'; // perhaps only for now (the key can be busy): opening it again tries again
      }
      slot.loading = null;
      if (slots.get(id) !== slot) return null;
      if (typeof found === 'string') {
        slot.problem = found;
        changed(id);
        return null;
      }
      setRec(slot, found);
      job(writeIndex).catch(failed);
      return found;
    })();
    return slot.loading;
  }

  type Index = { places: PlaceSummary[]; touched: string[] };
  async function readIndex(): Promise<Index | null> {
    try {
      const text = await storage.read(INDEX);
      if (text === null) return null;
      const x = JSON.parse(text) as { v: number } & Index;
      if (x.v !== 1 || !Array.isArray(x.places) || !Array.isArray(x.touched)) return null;
      indexText = text;
      return x;
    } catch {
      return null;
    }
  }

  /** Start here, once. Safe to call again after `failed`. */
  function open(): Promise<void> {
    opening ??= job(start).catch(() => {
      state = 'failed';
      changed();
    }).finally(() => { opening = null; });
    return opening;
  }

  async function start() {
    if (state === 'ready') return;
    if (state === 'failed') {
      state = 'loading';
      changed();
    }
    const names = await storage.list(''); // when this fails nothing is known: never treat it as "no places"
    oldRoomPictures = names.filter((n) => n.startsWith(ROOM_PICTURE));
    const index = await readIndex();
    const known = new Map((index?.places ?? []).map((p) => [p.id, p]));
    const next = new Map<string, Slot>();
    for (const n of names) {
      if (n.startsWith('place-')) next.set(n.slice(6), newSlot(n.slice(6), known.get(n.slice(6)) ?? null));
    }
    slots = next;
    trash = new Map();
    for (const n of names) {
      const [what, kind, placeId, itemId] = n.split('-');
      if (what === 'trash' && itemId && (kind === 'p' || kind === 'r' || kind === 'f')) trash.set(n, { name: n, kind, placeId, itemId, cancel: null });
    }
    const suspect = new Set([...(index?.touched ?? []), ...[...slots.values()].filter((s) => !s.summary).map((s) => s.id)]);

    // A move that was cut off: the room must be in exactly one of the two places.
    let moveLeft = false;
    for (const n of names.filter((x) => x.startsWith('move-'))) {
      const [, from, to, roomId] = n.split('-');
      suspect.add(from).add(to);
      const [a, b] = [slots.get(from), slots.get(to)];
      if (a && b) {
        await load(from);
        await load(to);
        if (!a.rec || !b.rec) {
          moveLeft = true; // one can't be read now: next time
          continue;
        }
        if (b.rec.rooms.some((r) => r.id === roomId)) await finishMove(a, b, roomId);
        else await forgetPictures(b, picturesOf(takeRoom(a.rec, roomId).taken)); // it never got there
      }
      await storage.remove(n);
    }

    for (const id of suspect) {
      const rec = await load(id);
      const slot = slots.get(id);
      if (!rec || !slot) continue;
      const fixed = pauseCutOff(rec);
      if (fixed !== rec) {
        setRec(slot, fixed);
        await savePlace(slot);
      }
      // Pictures that were stored, or taken out of the place, just before the app was killed.
      if (!moveLeft) {
        const used = new Set(picturesOf(fixed));
        const left = [...(await ledgerOf(slot))].filter((x) => !used.has(x));
        if (left.length > 0) await removePictures(slot, left).catch(() => undefined);
      }
    }
    // Places that can't be read now are looked at again next time.
    touched = new Set([...slots.values()].filter((s) => s.problem === 'damaged').map((s) => s.id));
    state = 'ready';
    changed();
    if (slots.size > 0 || index) job(writeIndex).catch(failed);
    for (const t of [...trash.values()]) void finishTrash(t);
  }

  // ---- deleting ----

  function toTrash(kind: TrashKind, placeId: string, itemId: string): Deletion | null {
    const slot = slots.get(placeId);
    const name = trashName(kind, placeId, itemId);
    if (state !== 'ready' || wiping || !slot || trash.has(name) || placeHidden(placeId)) return null;
    const t: Trash = { name, kind, placeId, itemId, cancel: null };
    trash.set(name, t);
    if (slot.rec) slot.summary = summarise(visible(slot.rec));
    changed(placeId);
    job(async () => {
      await storage.write(name, '1');
      await writeIndex();
    }).catch(failed);
    t.cancel = after(UNDO_MS, () => void finishTrash(t));
    return {
      undo() {
        if (!t.cancel || trash.get(name) !== t) return false;
        t.cancel();
        trash.delete(name);
        if (slot.rec) slot.summary = summarise(visible(slot.rec));
        changed(placeId);
        job(async () => {
          await storage.remove(name);
          await writeIndex();
        }).catch(failed);
        return true;
      },
      hold() {
        if (!t.cancel || trash.get(name) !== t) return;
        t.cancel();
        t.cancel = () => {}; // still not finished, so undo and finish work
      },
      finish: () => (trash.get(name) === t ? finishTrash(t) : Promise.resolve()),
    };
  }

  /** For good. If any part fails, the entry stays and the next start finishes it; it stays hidden until then. */
  function finishTrash(t: Trash): Promise<void> {
    t.cancel?.();
    t.cancel = null;
    return job(async () => {
      if (trash.get(t.name) !== t) return;
      const slot = slots.get(t.placeId);
      if (t.kind === 'p') {
        const s = slot ?? newSlot(t.placeId, null);
        const rec = s.rec ?? (slot ? await load(t.placeId) : null);
        for (const id of new Set([...(await ledgerOf(s)), ...(rec ? picturesOf(rec) : [])])) await removePicture(id);
        await storage.remove(placeName(t.placeId));
        await storage.remove(picsName(t.placeId));
        slots.delete(t.placeId);
        touched.delete(t.placeId);
        unsaved.delete(t.placeId);
        await writeIndex();
      } else if (slot) {
        const rec = slot.rec ?? (await load(t.placeId));
        if (!rec) return; // can't be read now: next time
        const rest = t.kind === 'r' ? takeRoom(rec, t.itemId).rest : withoutPhotos(rec, new Set(photoFamily(rec, t.itemId).map((p) => p.id)));
        const used = new Set(picturesOf(rest));
        // Pictures first: they need no free space, and the trash entry makes sure the rest follows.
        await removePictures(slot, picturesOf(rec).filter((id) => !used.has(id)));
        const newest = slot.rec ?? rec; // it may have been changed while we waited
        setRec(slot, t.kind === 'r' ? takeRoom(newest, t.itemId).rest : withoutPhotos(newest, new Set(photoFamily(newest, t.itemId).map((p) => p.id))));
        await savePlace(slot);
      }
      await storage.remove(t.name);
      trash.delete(t.name);
      changed(t.placeId);
    }).catch(failed);
  }

  // ---- moving ----

  /** The other place has the room: take it out of this one. Safe to do twice. */
  async function finishMove(from: Slot, to: Slot, roomId: string) {
    if (!from.rec || !to.rec) return;
    setRec(from, takeRoom(from.rec, roomId).rest);
    await savePlace(from);
    // Its pictures belong to the other place now: forget them here, but don't delete them.
    await forgetPictures(from, picturesOf(takeRoom(to.rec, roomId).taken));
  }

  /** Moves a room with its finds, photos, case and report. A place that is left empty goes away. */
  async function moveRoom(fromId: string, roomId: string, toId: string): Promise<boolean> {
    if (fromId === toId || !(await load(fromId)) || !(await load(toId))) return false;
    // A photo that is waiting to be deleted must not come back in the other place.
    for (const t of [...trash.values()]) if (t.placeId === fromId && t.kind === 'f') await finishTrash(t);
    const ok = await job(async () => {
      const [from, to] = [slots.get(fromId), slots.get(toId)];
      if (wiping || !from?.rec || !to?.rec || placeHidden(fromId) || placeHidden(toId) || inTrash('r', fromId, roomId)) return false;
      if (!from.rec.rooms.some((r) => r.id === roomId)) return false;
      const marker = `move-${fromId}-${toId}-${roomId}`;
      await storage.write(marker, '1');
      const moved = moveRoomBetween(from.rec, to.rec, roomId);
      setRec(from, moved.from);
      setRec(to, moved.to);
      const theirs = waiting.filter((p) => p.placeId === fromId && p.roomId === roomId);
      theirs.forEach((p) => { p.placeId = toId; });
      try {
        await savePlace(to); // first: a crash in between gives two copies, never none
      } catch (e) {
        const back = moveRoomBetween(to.rec, from.rec, roomId);
        setRec(to, back.from);
        setRec(from, back.to);
        theirs.forEach((p) => { p.placeId = fromId; });
        try {
          await savePlace(to); // it may already have been written with the room
          await forgetPictures(to, picturesOf(takeRoom(back.to, roomId).taken));
          await storage.remove(marker);
        } catch {
          unsaved.add(toId); // and the marker makes the next start look at both
        }
        throw e;
      }
      try {
        await finishMove(from, to, roomId);
        await storage.remove(marker);
      } catch (e) {
        unsaved.add(fromId); // moved; the marker makes the next start finish the old place
        failed(e);
      }
      return true;
    }).catch((e) => {
      failed(e);
      return false;
    });
    if (ok && slots.get(fromId)?.rec?.rooms.length === 0) await toTrash('p', fromId, fromId)?.finish();
    return ok;
  }

  // ---- places and rooms ----

  const roomOf = (r: NewRoom, order: number): Room => ({
    id: newId(), name: cleanName(r.name ?? '') || ROOM_NAMES[r.kind], kind: r.kind, floor: cleanName(r.floor ?? ''), unit: cleanName(r.unit ?? ''),
    order, createdAt: now(), pictureId: null,
  });

  /** Null only before the store is ready. A hotel with the same name as an earlier one is linked to it as another stay. */
  function createPlace(p: { type: PlaceType; name: string; unit?: string; note?: string; rooms: NewRoom[] }): { placeId: string; roomIds: string[] } | null {
    if (state !== 'ready' || wiping) return null;
    const name = cleanName(p.name) || 'New place';
    const earlier = p.type !== 'hotel' || !cleanName(p.name) ? undefined : [...slots.values()]
      .filter((s) => s.summary?.type === 'hotel' && !placeHidden(s.id) && sameName(s.summary.name, name))
      .sort((a, b) => (b.summary?.createdAt ?? 0) - (a.summary?.createdAt ?? 0))[0];
    const place: Place = {
      id: newId(), type: p.type, name, unit: cleanName(p.unit ?? ''), previousStayId: earlier?.id ?? null, createdAt: now(), note: cleanName(p.note ?? ''),
    };
    const rec: PlaceRecord = { ...emptyRecord(place), rooms: p.rooms.map(roomOf) };
    const slot = newSlot(place.id, null);
    slot.ledger = new Set();
    slots.set(place.id, slot);
    setRec(slot, rec);
    saveSoon(place.id);
    return { placeId: place.id, roomIds: rec.rooms.map((r) => r.id) };
  }

  const nextOrder = (rec: PlaceRecord) => 1 + Math.max(-1, ...rec.rooms.map((r) => r.order));

  function addRoom(placeId: string, r: NewRoom): string | null {
    let id: string | null = null;
    const ok = change(placeId, (rec) => {
      const room = roomOf(r, nextOrder(rec));
      id = room.id;
      return { ...rec, rooms: [...rec.rooms, room] };
    });
    return ok ? id : null;
  }

  /** "I've changed rooms": the same stay with a new room number, an empty bedroom and bathroom; the old rooms stay above. */
  function changeUnit(placeId: string, unit: string): string[] | null {
    const u = cleanName(unit);
    if (!u) return null;
    let ids: string[] = [];
    const ok = change(placeId, (rec) => {
      const old = rec.rooms.map((r) => ({ ...r, unit: r.unit || rec.place.unit }));
      const o = nextOrder(rec);
      const fresh = [roomOf({ kind: 'bedroom', unit: u }, o), roomOf({ kind: 'bathroom', unit: u }, o + 1)];
      ids = fresh.map((r) => r.id);
      return { ...rec, place: { ...rec.place, unit: u }, rooms: [...old, ...fresh] };
    });
    return ok ? ids : null;
  }

  /** An empty name keeps the old one. */
  function updatePlace(placeId: string, p: { name?: string; unit?: string; note?: string; type?: PlaceType }): boolean {
    return change(placeId, (rec) => ({
      ...rec,
      // after "I've changed rooms" the current rooms carry the number themselves
      rooms: p.unit === undefined || !rec.place.unit ? rec.rooms : rec.rooms.map((r) => (r.unit === rec.place.unit ? { ...r, unit: cleanName(p.unit ?? '') } : r)),
      place: {
        ...rec.place,
        name: cleanName(p.name ?? '') || rec.place.name,
        unit: p.unit === undefined ? rec.place.unit : cleanName(p.unit),
        note: p.note === undefined ? rec.place.note : cleanName(p.note),
        type: p.type ?? rec.place.type,
      },
    }));
  }

  function updateRoom(placeId: string, roomId: string, p: { name?: string; kind?: RoomKind; floor?: string }): boolean {
    return change(placeId, (rec) => ({
      ...rec,
      rooms: rec.rooms.map((r) => (r.id !== roomId ? r : {
        ...r, name: cleanName(p.name ?? '') || r.name, kind: p.kind ?? r.kind, floor: p.floor === undefined ? r.floor : cleanName(p.floor),
      })),
    }));
  }

  /** Deleting the only room left deletes the place. */
  function deleteRoom(placeId: string, roomId: string): Deletion | null {
    const rec = getPlace(placeId).rec;
    if (!rec?.rooms.some((r) => r.id === roomId)) return null;
    return rec.rooms.length === 1 ? toTrash('p', placeId, placeId) : toTrash('r', placeId, roomId);
  }

  // ---- scans ----

  function startScan(placeId: string, roomId: string, s: { spots: SpotVisit[]; appVersion: string; phoneModel: string }): string | null {
    const at = now();
    const id = newId();
    const ok = change(placeId, (rec) => {
      if (!rec.rooms.some((r) => r.id === roomId)) return rec;
      const scan: Scan = { id, roomId, startedAt: at, endedAt: null, zone: zone(at), state: 'running', pausedWhy: null, ...s };
      return { ...rec, scans: [...rec.scans, scan] };
    });
    return ok && slots.get(placeId)?.rec?.scans.some((x) => x.id === id) ? id : null;
  }

  function patchScan(placeId: string, scanId: string, f: (s: Scan) => Scan): boolean {
    return change(placeId, (rec) => ({ ...rec, scans: rec.scans.map((s) => (s.id === scanId ? f(s) : s)) }));
  }

  /** The machine's saveScan effect. */
  const setScanState = (placeId: string, scanId: string, to: Scan['state'], why: PauseWhy | null) =>
    patchScan(placeId, scanId, (s) => ({ ...s, state: to, pausedWhy: to === 'paused' ? why : null, endedAt: to === 'done' ? now() : null }));

  /** The machine's startSweep effect: notes when a spot was begun. */
  const startSpot = (placeId: string, scanId: string, key: SpotKey) =>
    patchScan(placeId, scanId, (s) => ({ ...s, spots: s.spots.map((v) => (v.key === key && v.startedAt === null ? { ...v, startedAt: now() } : v)) }));

  /** Why this scan has no distances; null = it has them, or nobody expected any. */
  const setFlat = (placeId: string, scanId: string, why: FlatWhy | null) =>
    patchScan(placeId, scanId, (s) => {
      if ((s.flat ?? null) === why) return s;
      const { flat: _, ...rest } = s;
      return why ? { ...rest, flat: why } : rest;
    });

  /** The distances of a room came after its scan (event onRoomShape). False = no open place has a room with that picture. */
  const shapeRoom = (e: Parameters<typeof withShape>[1]): boolean =>
    [...slots.entries()].some(([placeId, slot]) => !!slot.rec && withShape(slot.rec, e) !== null && change(placeId, (rec) => withShape(rec, e) ?? rec));

  /** The photos of the floor came into a room and show finds a little elsewhere (event onRoomShape with `floor`). False = nothing to move. */
  const moveMarks = (e: Parameters<typeof withMoved>[1]): boolean =>
    [...slots.entries()].some(([placeId, slot]) => !!slot.rec && withMoved(slot.rec, e) !== null && change(placeId, (rec) => withMoved(rec, e) ?? rec));

  const isTurned = (v: SpotVisit) => v.coverage.some((c) => c > 0);

  /** The machine's saveSpot effect. A spot added during the scan is added here too. */
  function saveSpot(placeId: string, scanId: string, visit: SpotVisit): boolean {
    return patchScan(placeId, scanId, (s) => {
      const old = s.spots.find((v) => v.key === visit.key);
      // "Nobody stood there" is not true of a place that something was turned past at
      if (visit.state === 'skipped' && old && isTurned(old) && !isTurned(visit)) return s;
      const v: SpotVisit = {
        ...visit, startedAt: old?.startedAt ?? visit.startedAt,
        // One that was skipped and is stood at after all ended now, not when it was skipped
        endedAt: visit.state === 'todo' ? null : ((old?.state === 'skipped' && visit.state === 'done' ? null : old?.endedAt) ?? now()),
      };
      return { ...s, spots: old ? s.spots.map((x) => (x.key === visit.key ? v : x)) : [...s.spots, v] };
    });
  }

  /** Before the finds of a sweep that does a spot over in another orientation session: see withoutOldLook. */
  const dropOldLook = (placeId: string, scanId: string, key: SpotKey, session: string) =>
    change(placeId, (rec) => withoutOldLook(rec, scanId, key, session));

  /** Discard: the scan and what was first found in it, now and for good. */
  const discardScan = (placeId: string, scanId: string) => change(placeId, (rec) => withoutScan(rec, scanId));

  /**
   * "Leave it as it was", when a spot of an earlier scan was being finished: spots that got done stay, the others are again as
   * in `was`, and what an unfinished one found in this visit (`findIds`) goes, unless the user decided about it.
   */
  const takeBackSpots = (placeId: string, was: Scan, findIds: readonly string[]) => change(placeId, (rec) => withoutVisit(rec, was, findIds));

  // ---- pictures ----

  /** Part of a job: stores a picture and then links it. If its place has gone in the meantime, the picture is deleted again. */
  async function putPicture({ placeId, uri, link }: Waiting): Promise<boolean> {
    const slot = slots.get(placeId);
    if (wiping || !slot?.rec) return false;
    await touch(slot);
    const pic = await storage.putImage(uri);
    try {
      // at once, so a picture can't be left behind if the app is killed before the place is saved
      await writeLedger(slot, new Set([...(await ledgerOf(slot)), pic.id]));
    } catch (e) {
      await storage.removeImage(pic.id).catch(() => undefined);
      throw e;
    }
    if (link(placeId, pic)) return true;
    await removePictures(slot, [pic.id]);
    return false;
  }

  /** False = not now. It is kept, and stored by the next save that works or by retry(). */
  function storePicture(placeId: string, roomId: string, uri: string, link: LinkPicture): Promise<boolean> {
    const p: Waiting = { placeId, roomId, uri, link };
    return job(() => putPicture(p)).catch((e) => {
      keepWaiting(p, e);
      return false;
    });
  }

  function keepWaiting(p: Waiting, e: unknown) {
    const used = waiting.reduce((n, x) => n + x.uri.length, 0);
    // A picture that the vault refuses as it is will never be stored
    if ((e as { code?: string } | null)?.code === 'E_VAULT_IMAGE' || used + p.uri.length > MAX_WAITING) {
      photosLost++;
      changed();
    } else {
      waiting = [...waiting, p];
      failed(e);
    }
  }

  /** Part of a job. Stops at the first one that still can't be stored; the error then stays. */
  async function storeWaiting() {
    while (waiting.length > 0 && !wiping) {
      const [p] = waiting;
      try {
        await putPicture(p);
      } catch (e) {
        if (waiting.includes(p)) return failed(e);
      }
      waiting = waiting.filter((x) => x !== p);
    }
    if (unsaved.size > 0 || !saveError) return;
    saveError = null;
    changed();
  }

  function addPhoto(placeId: string, p: { roomId: string; findId: string | null; kind: PhotoKind; uri: string; blurredFrom?: string | null; at?: number }, observationId?: string): Promise<string | null> {
    const at = p.at ?? now();
    const id = newId();
    return storePicture(placeId, p.roomId, p.uri, (home, pic) => {
      let linked = false;
      change(home, (rec) => {
        const there = p.findId === null ? rec.rooms.some((r) => r.id === p.roomId) : rec.finds.some((f) => f.id === p.findId);
        if (!there) return rec;
        linked = true;
        const photo: Photo = {
          id, findId: p.findId, roomId: p.roomId, pictureId: pic.id, kind: p.kind, at, zone: zone(at), sha256: pic.sha256, blurredFrom: p.blurredFrom ?? null,
        };
        const slot = p.kind === 'torchOn' ? 'torchOnPhotoId' : p.kind === 'torchOff' ? 'torchOffPhotoId' : null;
        return {
          ...rec, photos: [...rec.photos, photo],
          observations: slot && observationId ? rec.observations.map((o) => (o.id === observationId ? { ...o, [slot]: id } : o)) : rec.observations,
        };
      });
      return linked;
    }).then((ok) => (ok ? id : null));
  }

  /** Null = it could not be kept, and nothing of it is left. */
  async function storeThumb(slot: Slot, uri: string): Promise<string | null> {
    let id: string | null = null;
    try {
      id = (await storage.putImage(uri)).id;
      await writeLedger(slot, new Set([...(await ledgerOf(slot)), id]));
      return id;
    } catch {
      if (id) await storage.removeImage(id).catch(() => undefined);
      return null;
    }
  }

  /**
   * Gives a room the 3D picture that a sweep made (RoomResult.pictureId), instead of the one it had. False = the room is
   * gone or it could not be saved; the picture is then deleted, now or at the next start. `thumb` is RoomResult.thumb, the
   * small picture for lists: if only that can't be saved, the room keeps the big one and lists show an icon until it is made
   * again (smallPicturesToMake). `look` is RoomResult.thumbLook.
   */
  function linkRoomPicture(placeId: string, roomId: string, pictureId: string, from: PictureFrom, thumb?: string | null, look?: ThumbLook | null): Promise<boolean> {
    return job(async () => {
      const slot = slots.get(placeId);
      if (wiping || !pictureId.startsWith(ROOM_PICTURE)) return false;
      if (!slot?.rec) {
        await storage.remove(pictureId);
        return false;
      }
      await touch(slot);
      await writeLedger(slot, new Set([...(await ledgerOf(slot)), pictureId]));
      const thumbId = thumb ? await storeThumb(slot, thumb) : null;
      let linked = false;
      change(placeId, (rec) => {
        linked = rec.rooms.some((r) => r.id === roomId);
        return linked ? { ...rec, rooms: rec.rooms.map((r) => (r.id === roomId ? {
          ...withoutSmall(r), pictureId, pictureFrom: from, thumbId, ...(thumbId && look ? { thumbLook: look } : {}),
          ...(shapedLater.has(pictureId) ? { thumbOld: true as const } : {}),
        } : r)) } : rec;
      });
      if (!linked) await removePictures(slot, thumbId ? [pictureId, thumbId] : [pictureId]);
      return linked;
    }).catch((e) => {
      failed(e);
      return false;
    });
  }

  // ---- small room pictures, made again (shell/smallPictures.ts) ----

  /** room pictures that got their distances since the start: that can be before their room has them */
  const shapedLater = new Set<string>();

  /** Rooms whose small picture is of an older kind, or is missing, was made before the distances were there, or doesn't show the first find. */
  const smallPicturesToMake = (): { placeId: string; roomId: string; pictureId: string }[] =>
    (state !== 'ready' || wiping ? [] : getPlaces().places).filter((p) => !p.problem).flatMap((p) => p.rooms.flatMap((r) =>
      r.pictureId?.startsWith(ROOM_PICTURE) && r.smallDone !== SMALL_PICTURE ? [{ placeId: p.id, roomId: r.id, pictureId: r.pictureId }] : []));

  /** A change of the room that has this picture. False = there is none any more, or its place isn't open. */
  function changePictured(placeId: string, roomId: string, pictureId: string, f: (r: Room) => Room): boolean {
    let found = false;
    change(placeId, (rec) => {
      found = rec.rooms.some((r) => r.id === roomId && r.pictureId === pictureId);
      return found ? { ...rec, rooms: rec.rooms.map((r) => (r.id === roomId ? f(r) : r)) } : rec;
    });
    return found;
  }

  /**
   * Another small picture for the same room picture. The old one is deleted after the place was saved with the new one, as every
   * picture (change). False = it could not be kept, or the room has another picture by now: then all is as it was. One that has to be
   * made again (ThumbLook.again) counts as a try unless `counts` is false, and never takes the place of a real shape.
   */
  function renewThumb(placeId: string, roomId: string, pictureId: string, made: { thumb: string; look: ThumbLook }, counts = true): Promise<boolean> {
    return job(async () => {
      const slot = slots.get(placeId);
      const room = slot?.rec?.rooms.find((r) => r.id === roomId && r.pictureId === pictureId);
      if (wiping || !slot || !room) return false;
      if (made.look.again && room.thumbId && room.thumbLook?.from === 'shape') {
        if (counts) thumbFailed(placeId, roomId, pictureId, false);
        return false;
      }
      await touch(slot);
      const thumbId = await storeThumb(slot, made.thumb);
      if (!thumbId) return false;
      const linked = changePictured(placeId, roomId, pictureId, (r) => ({
        ...withoutSmall(r), thumbId, thumbLook: made.look, ...(made.look.again ? { thumbTries: (r.thumbTries ?? 0) + (counts ? 1 : 0) } : {}),
      }));
      if (!linked) await removePictures(slot, [thumbId]);
      return linked;
    }).catch(() => false); // nobody asked for it: no "could not be saved" on the screen
  }

  /** It could not be made. `forGood`: the room picture can't be read any more, so don't try again. */
  const thumbFailed = (placeId: string, roomId: string, pictureId: string, forGood: boolean): boolean =>
    changePictured(placeId, roomId, pictureId, (r) => ({ ...r, thumbTries: forGood ? SMALL_TRIES : (r.thumbTries ?? 0) + 1 }));

  /** The room picture has its distances now (event onRoomShape), so the small one is out of date. */
  function thumbStale(pictureId: string): void {
    shapedLater.add(pictureId);
    for (const [placeId, slot] of slots) {
      const room = slot.rec?.rooms.find((r) => r.pictureId === pictureId);
      if (room) changePictured(placeId, room.id, pictureId, ({ thumbTries: _, ...r }) => ({ ...r, thumbOld: true }));
    }
  }

  /**
   * Deletes room pictures that no room uses: the app was killed between a sweep and linkRoomPicture. Only those that were
   * there when the store was opened, so never one of a scan that is running now. While any place can't be read nobody knows
   * what it uses, so nothing is deleted. Returns how many.
   */
  function removeStrayRoomPictures(): Promise<number> {
    return job(async () => {
      if (state !== 'ready' || wiping || oldRoomPictures.length === 0) return 0;
      // A room that is waiting to be deleted can still come back, and the summary doesn't have it.
      for (const t of trash.values()) await load(t.placeId);
      const used = new Set<string>();
      for (const s of slots.values()) {
        if (s.problem || (!s.rec && !s.summary)) return 0;
        for (const r of s.rec?.rooms ?? s.summary?.rooms ?? []) if (r.pictureId) used.add(r.pictureId);
      }
      let n = 0;
      for (const id of oldRoomPictures.filter((x) => !used.has(x))) {
        await storage.remove(id);
        n++;
      }
      oldRoomPictures = [];
      return n;
    }).catch(() => 0); // the next start tries again
  }

  /** Replaces the picture of a room; null removes it. */
  function setRoomPicture(placeId: string, roomId: string, uri: string | null): Promise<boolean> {
    const link = (home: string, pictureId: string | null) => {
      let linked = false;
      change(home, (rec) => {
        linked = rec.rooms.some((r) => r.id === roomId);
        return linked ? { ...rec, rooms: rec.rooms.map((r) => (r.id === roomId ? { ...withoutSmall(r), pictureId, pictureFrom: null, thumbId: null } : r)) } : rec;
      });
      return linked;
    };
    return uri === null ? Promise.resolve(link(placeId, null)) : storePicture(placeId, roomId, uri, (home, pic) => link(home, pic.id));
  }

  // ---- finds ----

  function observationOf(findId: string, scanId: string | null, spotKey: SpotKey | null, g: NewGlint, at: number): Observation {
    return {
      id: newId(), findId, scanId, spotKey, source: g.glow ? 'dark' : spotKey ? 'room' : 'object', at, score: g.score, band: g.band, direction: g.direction,
      reasons: g.reasons, features: g.features, windows: g.windows, torchOnPhotoId: null, torchOffPhotoId: null,
      ...(g.cropAt ? { cropAt: g.cropAt } : {}), ...(g.otherShine ? { otherShine: true } : {}),
      ...(g.elsewhere ? { elsewhere: g.elsewhere } : {}),
      ...(g.onPicture ? { onPicture: g.onPicture } : {}),
    };
  }

  /**
   * Stores finds the moment they are known; their photos follow (`photos` resolves when they are in, false = some are not).
   * `spotKey` null = a thing checked on its own. The finds of a room sweep come from glintsOfSweep, a close-up's from
   * glintOfCloseUp.
   */
  function addFinds(placeId: string, roomId: string, from: { scanId: string | null; spotKey: SpotKey | null; label?: string }, glints: readonly NewGlint[]): { findIds: string[]; photos: Promise<boolean> } | null {
    const at = now();
    const made: { find: Find; seen: Observation; g: NewGlint }[] = [];
    const ok = change(placeId, (rec) => {
      if (!rec.rooms.some((r) => r.id === roomId) || glints.length === 0) return rec;
      const used = new Set(rec.finds.filter((f) => f.roomId === roomId).map((f) => f.label));
      let n = 1;
      for (const g of glints) {
        while (used.has(defaultFindName(n))) n++;
        const label = (glints.length === 1 && cleanName(from.label ?? '')) || defaultFindName(n);
        used.add(label);
        const find: Find = {
          id: newId(), roomId, label, verdict: g.verdict, userVerdict: 'none', firstSeenScanId: from.scanId, at, zone: zone(at), decidedAt: null,
        };
        made.push({ find, seen: observationOf(find.id, from.scanId, from.spotKey, g, at), g });
      }
      return { ...rec, finds: [...rec.finds, ...made.map((m) => m.find)], observations: [...rec.observations, ...made.map((m) => m.seen)] };
    });
    if (!ok) return null;
    const photos = made.flatMap(({ find, seen, g }) => g.photos.map((p) => addPhoto(placeId, { roomId, findId: find.id, at, ...p }, seen.id)));
    return { findIds: made.map((m) => m.find.id), photos: Promise.all(photos).then((ids) => ids.every((x) => x !== null)) };
  }

  /** Where finds of a scan are on its picture. They are stored before the picture is made (ProgressEvent.roomFinds). */
  const placeFinds = (placeId: string, scanId: string, on: ReadonlyMap<string, NonNullable<Observation['onPicture']>>): boolean =>
    on.size === 0 || change(placeId, (rec) => ({
      ...rec, observations: rec.observations.map((o) => (o.scanId === scanId && on.has(o.findId) ? { ...o, onPicture: on.get(o.findId)! } : o)),
    }));

  /** A find looked at again from close up. The user's own verdict is never touched. */
  function addCloseUp(placeId: string, findId: string, g: NewGlint): { photos: Promise<boolean> } | null {
    const at = now();
    const seen = observationOf(findId, null, null, g, at);
    let roomId = '';
    const ok = change(placeId, (rec) => {
      const find = rec.finds.find((f) => f.id === findId);
      if (!find) return rec;
      roomId = find.roomId;
      // It gave off light by itself: that a torch finds no shine in it doesn't take that back
      const keeps = g.elsewhere === 'beside' // that shine was not this find's
        || (g.verdict === 'fine' && glowed(rec.observations.filter((o) => o.findId === findId)));
      return {
        ...rec, observations: [...rec.observations, seen],
        finds: rec.finds.map((f) => (f.id === findId ? { ...f, verdict: keeps ? f.verdict : afterCloseUp(f.verdict, g.verdict) } : f)),
      };
    });
    if (!ok || !roomId) return null;
    const photos = g.photos.map((p) => addPhoto(placeId, { roomId, findId, at, ...p }, seen.id));
    return { photos: Promise.all(photos).then((ids) => ids.every((x) => x !== null)) };
  }

  const patchFind = (placeId: string, findId: string, f: (x: Find) => Find) =>
    change(placeId, (rec) => ({ ...rec, finds: rec.finds.map((x) => (x.id === findId ? f(x) : x)) }));

  const renameFind = (placeId: string, findId: string, label: string) => patchFind(placeId, findId, (f) => ({ ...f, label: cleanName(label) || f.label }));

  /**
   * What the user decided. 'confirmed' opens a case (or finds the open one) and returns its id. Taking back a confirmed
   * camera leaves its case open: ask "Not a camera after all?" and call closeCase.
   */
  function decide(placeId: string, findId: string, verdict: UserVerdict): string | null {
    let caseId: string | null = null;
    change(placeId, (rec) => {
      if (!rec.finds.some((f) => f.id === findId)) return rec;
      const at = now();
      const finds = rec.finds.map((f) => (f.id === findId ? { ...f, userVerdict: verdict, decidedAt: verdict === 'none' ? null : at } : f));
      if (verdict !== 'confirmed') return { ...rec, finds };
      const open = rec.cases.find((c) => c.findId === findId && c.closedAt === null);
      caseId = open?.id ?? newId();
      if (open) return { ...rec, finds };
      const c: Case = {
        id: caseId, findId, openedAt: at, zone: zone(at), closedAt: null, closedWhy: null, steps: [false, false, false, false, false], policeRef: '',
      };
      return { ...rec, finds, cases: [...rec.cases, c] };
    });
    return caseId;
  }

  /** "Looks wrong": back to "Not sure", whatever the app or the user said before. */
  const flagAgain = (placeId: string, findId: string) =>
    patchFind(placeId, findId, (f) => (shownAs(f) === 'fine' ? { ...f, verdict: 'unsure', userVerdict: 'none', decidedAt: null } : f));

  // ---- cases and reports ----

  const patchCase = (placeId: string, caseId: string, f: (c: Case) => Case) =>
    change(placeId, (rec) => ({ ...rec, cases: rec.cases.map((c) => (c.id === caseId ? f(c) : c)) }));

  const setStep = (placeId: string, caseId: string, step: 0 | 1 | 2 | 3 | 4, done: boolean) =>
    patchCase(placeId, caseId, (c) => ({ ...c, steps: c.steps.map((s, i) => (i === step ? done : s)) as Case['steps'] }));

  const setPoliceRef = (placeId: string, caseId: string, ref: string) => patchCase(placeId, caseId, (c) => ({ ...c, policeRef: cleanName(ref) }));

  /** Closes a case and gives the find the reason as the user's verdict. */
  function closeCase(placeId: string, caseId: string, why: CloseWhy): boolean {
    return change(placeId, (rec) => {
      const c = rec.cases.find((x) => x.id === caseId);
      if (!c || c.closedAt !== null) return rec;
      const at = now();
      return {
        ...rec,
        cases: rec.cases.map((x) => (x.id === caseId ? { ...x, closedAt: at, closedWhy: why } : x)),
        finds: rec.finds.map((f) => (f.id === c.findId ? { ...f, userVerdict: why, decidedAt: at } : f)),
      };
    });
  }

  /** Notes that a report was made (when its PDF is ready), so a corrected one can name the first. */
  function addReport(placeId: string, r: Pick<Report, 'kind' | 'caseId' | 'findId' | 'hidesUnit' | 'replacesReportId'>): string | null {
    const at = now();
    const id = newId();
    return change(placeId, (rec) => ({ ...rec, reports: [...rec.reports, { ...r, id, createdAt: at, zone: zone(at) }] })) ? id : null;
  }

  // ---- what was checked in other ways ----

  /** Null = it could not be stored, or its room is gone. */
  function addCheck(placeId: string, c: NewCheck): string | null {
    const at = now();
    const id = newId();
    let there = false;
    const ok = change(placeId, (rec) => {
      there = c.roomId === null || rec.rooms.some((r) => r.id === c.roomId);
      return there ? { ...rec, checks: [...(rec.checks ?? []), { ...c, id, at, zone: zone(at) } as OtherCheck] } : rec;
    });
    return ok && there ? id : null;
  }

  /** Taking back a tick. */
  const removeCheck = (placeId: string, checkId: string) =>
    change(placeId, (rec) => (rec.checks?.some((c) => c.id === checkId) ? { ...rec, checks: rec.checks.filter((c) => c.id !== checkId) } : rec));

  // ---- all of it ----

  /** "Keep scans for". Run it after open() and when the setting changes. Returns how many places were removed or changed. */
  async function cleanUp(keepFor: KeepFor): Promise<number> {
    if (keepFor === 'always' || state !== 'ready') return 0;
    const at = now();
    let n = 0;
    for (const slot of [...slots.values()]) {
      const first = slot.summary?.firstScanAt ?? slot.summary?.createdAt ?? at;
      if (slot.problem || slot.summary?.guarded || placeHidden(slot.id) || first >= at - keepFor * 86_400_000) continue;
      const rec = await load(slot.id);
      if (!rec || slot.rec !== rec) continue;
      const kept = withoutOld(rec, keepFor, at);
      if (kept === rec) continue;
      n++;
      if (kept) change(slot.id, () => kept);
      else await toTrash('p', slot.id, slot.id)?.finish();
    }
    return n;
  }

  /** Everything in memory that belongs to what is stored. */
  function forget() {
    slots = new Map();
    for (const m of [trash, touched, unsaved, queued]) m.clear();
    waiting = [];
    indexText = null;
    saveError = null;
  }

  /**
   * Runs something that changes the stored entries without this store ("Bring back a backup"), then reads everything again.
   * Changes made meanwhile are refused. Rejects as `run` does, or with E_STORE_UNSAVED when something still waits to be stored:
   * reading again would lose it.
   */
  async function outside<T>(run: () => Promise<T>): Promise<T> {
    for (const t of [...trash.values()]) await finishTrash(t); // Undo would come too late afterwards
    if (state !== 'ready' || wiping || !(await flush())) throw Object.assign(new Error('Not everything is stored'), { code: 'E_STORE_UNSAVED' });
    wiping = true;
    try {
      return await job(run);
    } finally {
      forget();
      state = 'loading';
      wiping = false;
      changed();
      await open();
    }
  }

  /** "Delete every scan". True only when really nothing is left; otherwise the store shows what still is. */
  async function wipe(): Promise<boolean> {
    wiping = true;
    for (const t of trash.values()) t.cancel?.();
    // Jobs that are waiting find no places and do nothing; the one that is running ends before the wipe.
    slots = new Map();
    const gone = await job(() => storage.wipe()).catch(() => false);
    forget();
    photosLost = 0;
    wiping = false;
    state = gone ? 'ready' : 'loading';
    changed();
    if (!gone) await open();
    return gone;
  }

  /** Waits for every write asked for so far. True = everything is on the phone. */
  async function flush(): Promise<boolean> {
    let seen: Promise<unknown>;
    do {
      seen = tail;
      await seen;
    } while (seen !== tail);
    return saveError === null && unsaved.size === 0 && waiting.length === 0;
  }

  /** "Try again" after a failed save. */
  function retry(): Promise<boolean> {
    saveError = null;
    changed();
    const [first] = unsaved;
    if (first !== undefined) saveSoon(first);
    if (waiting.length > 0) job(storeWaiting).catch(failed);
    for (const t of trash.values()) if (!t.cancel) void finishTrash(t);
    return flush();
  }

  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    open, load, flush, retry, cleanUp, wipe, outside, getPlaces, getPlace,
    createPlace, updatePlace, changeUnit, deletePlace: (placeId: string) => toTrash('p', placeId, placeId),
    addRoom, updateRoom, moveRoom, deleteRoom, setRoomPicture, linkRoomPicture, removeStrayRoomPictures,
    smallPicturesToMake, renewThumb, thumbFailed, thumbStale,
    startScan, setScanState, setFlat, shapeRoom, moveMarks, startSpot, saveSpot, dropOldLook, discardScan, takeBackSpots,
    addFinds, placeFinds, addCloseUp, renameFind, decide, flagAgain,
    addPhoto, deletePhoto: (placeId: string, photoId: string) => (getPlace(placeId).rec?.photos.some((p) => p.id === photoId) ? toTrash('f', placeId, photoId) : null),
    setStep, setPoliceRef, closeCase, addReport, addCheck, removeCheck,
  };
}
