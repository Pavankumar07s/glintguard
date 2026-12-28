import { router } from 'expo-router';

import type { HandThing, PlaceType, RoomKind, SpotKey } from '../data/types';

// Every way from one Round 3 page to another. `from` = the stay this one was opened from ("Earlier stay"): the page is then
// read only, and back leads there.

export type CameraParams = {
  /** left out: a new place, which the camera makes when the scan starts */
  placeId?: string;
  /** its kind gives the words for what may be in the way */
  roomId?: string;
  /** '1' = carry on roomView(...).openScan: newScan(room.kind, openScan.spots) */
  resume?: '1';
  /** "Scan it now": finish this spot of the newest scan of the room (data/gaps.ts). Needs placeId and roomId */
  spot?: SpotKey;
  /** 'object': one thing from close up. 'dark', 'wifi': the other ways to look. Left out: the room */
  mode?: 'room' | 'object' | 'dark' | 'wifi';
  /** the close-up is of this find, and is added to it. Needs placeId and roomId */
  findId?: string;
  /** the close-up is of this thing of "Check by hand": it gets its name, and its tick */
  hand?: HandThing;
  /** which spots, when the room doesn't exist yet. Left out: a bedroom */
  kind?: RoomKind;
  /** what sort of place, when it doesn't exist yet and the user has said it. Left out: "Other" */
  type?: PlaceType;
};

const clean = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Record<string, string>;

export const links = {
  home: '/r3/home',
  /** The first minute. `again`: "Show me around again", which stores nothing and goes back to where it was opened. */
  intro: (o: { again?: '1' } = {}) => ({ pathname: '/r3/intro' as const, params: clean(o) }),
  /** A scan of the sample room. It stores nothing, and goes back to where it was opened, or home. */
  practice: '/r3/practice',
  places: '/r3/places',
  place: (placeId: string, from?: string) => ({ pathname: '/r3/place/[placeId]' as const, params: { placeId, ...clean({ from }) } }),
  /** `result`: '1' after a scan. `find`: open this find straight away. */
  room: (placeId: string, roomId: string, o: { from?: string; result?: '1'; find?: string } = {}) =>
    ({ pathname: '/r3/room/[placeId]/[roomId]' as const, params: { placeId, roomId, ...clean(o) } }),
  camera: (p: CameraParams = {}) => ({ pathname: '/r3/camera' as const, params: clean(p) }),
  /** "Take me there". It ends in the close-up of this find. */
  guide: (placeId: string, findId: string) => ({ pathname: '/r3/guide' as const, params: { placeId, findId } }),
  /** 'find': the first report of a find, or the corrected one once its case is closed. 'checked': every room of a place. */
  report: (p: ReportParams) => ({ pathname: '/r3/report' as const, params: { ...p } }),
  /** "Check by hand". Without a room: its own page, and a new place once something is checked. `eye`: the list for the eyes, without the light.
   *  `kind`, `type`: of that new place, as in CameraParams. */
  hand: (o: { placeId?: string; roomId?: string; eye?: '1'; kind?: RoomKind; type?: PlaceType } = {}) => ({ pathname: '/r3/hand' as const, params: clean(o) }),
  /** The experimental tests. Without a place they make one, once there is a result. `findId`: opened from this find. */
  lightsOff: (o: TestParams = {}) => ({ pathname: '/r3/lights-off' as const, params: clean(o) }),
  twoLight: (o: TestParams = {}) => ({ pathname: '/r3/two-light' as const, params: clean(o) }),
  /** The photos of one place, with a filter. Back goes to where it was opened. */
  photos: (placeId: string) => ({ pathname: '/r3/photos/[placeId]' as const, params: { placeId } }),
  /** Developer: the raw sweeps that were kept, and "Build again". `build`: a sweep's id or 'newest', for tests over adb:
   *  adb shell am start -a android.intent.action.VIEW -d "glintguard://r3/sweeps?build=newest"
   *  With &views=14&limit=40000 it tries other numbers. It does nothing unless "Save scans on this phone" is on. */
  sweeps: (o: { build?: string; views?: string; limit?: string } = {}) => ({ pathname: '/r3/sweeps' as const, params: clean(o) }),
  /** The licences of what others made (tools/licences.mjs). */
  licences: '/r3/licences',
  /** The bright page to hold up to someone. */
  message: '/r3/message',
};

export type TestParams = { placeId?: string; roomId?: string; findId?: string };

export const openCamera = (p?: CameraParams) => router.navigate(links.camera(p));

export type ReportParams = { kind: 'find'; placeId: string; findId: string } | { kind: 'checked'; placeId: string };

/** Back goes one level up, wherever this page was opened from: down the stack when that page is there, else in its place. */
export const up = {
  toPlaces: () => router.dismissTo(links.places),
  toPlace: (placeId: string, from?: string) => router.dismissTo(links.place(placeId, from)),
  /** From an earlier stay, which was always opened on top of the stay it belongs to. */
  toStay: (from: string) => (router.canGoBack() ? router.back() : router.replace(links.place(from))),
};
