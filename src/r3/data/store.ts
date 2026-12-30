// The store of the app: db.ts over the encrypted vault, with React hooks. Import it from '@/r3/data'.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import Glint from '@glint';

import { createDb, type PlaceSnapshot, type PlacesSnapshot, type Storage } from './db';
import { type FindView, findView, type RoomView, roomView } from './records';
import type { Heading } from './types';

const vault: Storage = {
  read: (name) => Glint.vaultRead(name),
  write: (name, text) => Glint.vaultWrite(name, text),
  remove: (name) => Glint.vaultDelete(name),
  list: (prefix) => Glint.vaultList(prefix),
  putImage: (dataUri) => Glint.vaultPutImage(dataUri),
  removeImage: (id) => {
    pictures.delete(id);
    return Glint.vaultDeleteImage(id);
  },
  // Everything, also the scans of the older screens and reports waiting to be shared: "Delete every scan" says so.
  wipe: async () => {
    pictures.clear();
    return Glint.deleteAllData();
  },
};

/** Opened pictures, newest last. Small: each one is a whole decoded string. */
const pictures = new Map<string, string>();
const KEEP_PICTURES = 24;

export const db = createDb(vault);

// A room that was too warm to be measured gets its shape when the phone has cooled, on whatever page they are then
Glint.addListener('onRoomShape', (e) => {
  if (e.layout) db.shapeRoom(e);
  else if (e.floor === 'ready' && e.spots.length > 0) db.moveMarks(e); // its marks have to stay on the things, also the next time
});

/** One id per start of the app: see Heading.session in types.ts. */
const START = Math.random().toString(36).slice(2, 10);
export const sessionOf = (epoch: number) => `${START}:${epoch}`;
/**
 * False = that direction can't be compared with anything now: the app was started again since, or the sensor was let go
 * after 15 minutes without use. Read when it is drawn; the guide still says so itself if it ends a moment later.
 */
export function isComparable(h: Heading | null | undefined): boolean {
  if (!h?.session.startsWith(`${START}:`)) return false;
  if (typeof Glint.orientationEpoch !== 'function') return true; // an older build can't tell
  const now = Glint.orientationEpoch();
  return now !== null && h.session === sessionOf(now);
}
/** RoomResult and startOrientation() give bearing and epoch. */
export const headingOf = (bearing: number, epoch: number | undefined): Heading | null =>
  epoch === undefined ? null : { bearing, session: sessionOf(epoch) };

/** Every place. Opens the store the first time. */
export function usePlaces(): PlacesSnapshot {
  useEffect(() => {
    if (db.getPlaces().state === 'loading') void db.open();
  }, []);
  return useSyncExternalStore(db.subscribe, db.getPlaces);
}

/** One place, read when it is first needed. */
export function usePlace(placeId: string | null): PlaceSnapshot {
  const ready = usePlaces().state === 'ready';
  useEffect(() => {
    if (ready && placeId) void db.load(placeId);
  }, [ready, placeId]);
  return useSyncExternalStore(db.subscribe, () => (placeId ? db.getPlace(placeId) : NONE));
}
const NONE: PlaceSnapshot = { state: 'missing', rec: null };

/** `view` is null while loading, when it can't be read, and when the room has been deleted: `state` says which. */
export function useRoom(placeId: string | null, roomId: string | null): { state: PlaceSnapshot['state']; view: RoomView | null } {
  const { state, rec } = usePlace(placeId);
  return useMemo(() => {
    const view = rec && roomId ? roomView(rec, roomId) : null;
    return { state: state === 'ready' && !view ? 'missing' : state, view };
  }, [state, rec, roomId]);
}

export function useFind(placeId: string | null, findId: string | null): { state: PlaceSnapshot['state']; view: FindView | null } {
  const { state, rec } = usePlace(placeId);
  return useMemo(() => {
    const view = rec && findId ? findView(rec, findId) : null;
    return { state: state === 'ready' && !view ? 'missing' : state, view };
  }, [state, rec, findId]);
}

/** A picture as a data URI; null = there is none. Rejects when it can't be opened. */
export async function readPicture(pictureId: string): Promise<string | null> {
  const had = pictures.get(pictureId);
  if (had) {
    pictures.delete(pictureId);
    pictures.set(pictureId, had);
    return had;
  }
  const uri = await Glint.vaultImage(pictureId);
  if (uri) {
    pictures.set(pictureId, uri);
    const [oldest] = pictures.keys();
    if (pictures.size > KEEP_PICTURES) pictures.delete(oldest);
  }
  return uri;
}

type Got = { id: string; uri: string | null };
/** One that was opened before is there at once: no empty frame, and nothing is drawn twice, when a list comes back. */
const opened = (id: string | null): Got | null => {
  const uri = id === null ? undefined : pictures.get(id);
  return id !== null && uri ? { id, uri } : null;
};

/** For <Image source={{ uri }}>. `failed` = show the icon instead. */
export function usePicture(pictureId: string | null): { uri: string | null; failed: boolean } {
  const [got, setGot] = useState(() => opened(pictureId));
  useEffect(() => {
    if (!pictureId) return;
    let live = true;
    readPicture(pictureId).catch(() => null).then((uri) => {
      if (live) setGot((was) => (was?.id === pictureId && was.uri === uri ? was : { id: pictureId, uri }));
    });
    return () => { live = false; };
  }, [pictureId]);
  const here = got && got.id === pictureId ? got : opened(pictureId);
  return { uri: here?.uri ?? null, failed: here !== null && here.uri === null };
}
