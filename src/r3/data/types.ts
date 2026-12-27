// What Round 3 keeps on the phone (handoff docs/09-data.md, changed where docs/ROUND3.md says so):
// a direction instead of a position, no distance, no size, pictures by vault id, coverage as 72 numbers per spot.
// Types only, so Node can load every file that uses them (tools/r3-data.test.mjs).
import type { Spot } from '@glint';

export type PlaceType = 'hotel' | 'house' | 'shop' | 'other';
export type RoomKind = 'bedroom' | 'bathroom' | 'changing' | 'living' | 'kitchen' | 'other';
export type SpotKey = 'middle' | 'bed' | 'desk' | 'shower' | 'toilet' | 'bench' | 'people' | 'corner';

/** What the app thinks. */
export type Verdict = 'likely' | 'unsure' | 'fine';
/** What the user decided. Always wins (verdict.ts). */
export type UserVerdict = 'none' | 'confirmed' | 'notCamera' | 'mine' | 'declared';

/** Local time where something happened: kept with it, because the phone's zone can change between scans. */
export type Zone = { name: string; offsetMin: number };

/** Why a scan stopped halfway. 'closed' = the app was killed; 'saved' = the user chose Save for later. */
export type PauseWhy = 'user' | 'call' | 'hidden' | 'screenOff' | 'camera' | 'failed' | 'tooLong' | 'hot' | 'saved' | 'closed';

export type Place = {
  id: string;
  type: PlaceType;
  name: string;
  /** "Room 12"; '' = none */
  unit: string;
  previousStayId: string | null;
  createdAt: number;
  note: string;
};

export type Room = {
  id: string;
  name: string;
  kind: RoomKind;
  /** "Upstairs"; '' = none */
  floor: string;
  /** set when the user changed rooms during the stay; '' = the place's unit */
  unit: string;
  order: number;
  createdAt: number;
  /** vault id of the room picture (its shape is approximate) */
  pictureId: string | null;
  /** where that picture was made from. Missing = not known: then no find may be marked on it */
  pictureFrom?: PictureFrom | null;
  /** vault image id of the small picture of it, for lists. Missing = none: show an icon */
  thumbId?: string | null;
};

/** A room picture is made by one sweep, from one spot. Only what was seen from there has a place in it. */
export type PictureFrom = { scanId: string; spotKey: SpotKey; /** which way the picture's 0 points */ heading: Heading | null };

/** Which way a spot's 0 degrees points. Only comparable with another heading that has the same `session`. */
export type Heading = {
  bearing: number;
  /**
   * Orientation session (store.ts sessionOf). The native epoch alone is not enough: it starts at 1 again whenever the
   * app is started, so an old "epoch 1" would look like the current one and an arrow would point the wrong way.
   */
  session: string;
};

export type SpotVisit = {
  key: SpotKey;
  /** skipped = not stood at. Never count it as checked. */
  state: 'todo' | 'done' | 'skipped';
  startedAt: number | null;
  endedAt: number | null;
  /** 72 slices of 5 degrees from `heading`, clockwise, 0 or 1. Only what was turned past AND analysed. */
  coverage: number[];
  heading: Heading | null;
  /** the torch hardly changed the picture in what was turned past, so a glint could not show. Missing = it did */
  torchWeak?: true;
};

export type Scan = {
  id: string;
  roomId: string;
  startedAt: number;
  endedAt: number | null;
  zone: Zone;
  state: 'running' | 'paused' | 'done';
  pausedWhy: PauseWhy | null;
  /** in the order to stand at */
  spots: SpotVisit[];
  appVersion: string;
  phoneModel: string;
};

export type Find = {
  id: string;
  roomId: string;
  label: string;
  verdict: Verdict;
  userVerdict: UserVerdict;
  /** null = checked on its own, outside a room scan */
  firstSeenScanId: string | null;
  at: number;
  zone: Zone;
  decidedAt: number | null;
};

/** Where a find is, seen from one spot. There is no position and no distance. */
export type Direction = {
  /** degrees from the spot's 0, -180..180, positive to the right */
  rel: number;
  /** degrees above the horizon */
  elevation: number;
  heading: Heading | null;
};

export type Observation = {
  id: string;
  findId: string;
  scanId: string | null;
  /** null = a close-up */
  spotKey: SpotKey | null;
  /** 'room' = room sweep, 'object' = close-up */
  source: 'room' | 'object';
  at: number;
  /** never shown to the user (docs/11-detection.md, Misuse) */
  score: number;
  band: 'look_closer' | 'uncertain' | 'none';
  direction: Direction | null;
  /** for "Marked because" (lib/explain) */
  reasons: string[];
  features: Spot['features'] | null;
  windows: number | null;
  torchOnPhotoId: string | null;
  torchOffPhotoId: string | null;
  /** `band` is 'none', but something did shine back; it just wasn't like a lens. Missing = nothing did */
  otherShine?: true;
  /** the glint inside the torch-on photo, px: what "Take me there" looks for. Missing = its middle */
  cropAt?: [number, number] | null;
};

export type PhotoKind = 'torchOn' | 'torchOff' | 'wide' | 'closeUp';

export type Photo = {
  id: string;
  /** null = a picture of the room */
  findId: string | null;
  roomId: string;
  /** vault id */
  pictureId: string;
  kind: PhotoKind;
  at: number;
  zone: Zone;
  /** fingerprint of the stored picture */
  sha256: string;
  /** this is a copy with people blurred; the photo it was made from is never changed */
  blurredFrom: string | null;
};

/** 'notCamera' and the rest: what the user said when closing. */
export type CloseWhy = Exclude<UserVerdict, 'none' | 'confirmed'>;

export type Case = {
  id: string;
  findId: string;
  openedAt: number;
  zone: Zone;
  closedAt: number | null;
  closedWhy: CloseWhy | null;
  /** photograph it, don't touch it, police, who you booked with, sleep somewhere else */
  steps: [boolean, boolean, boolean, boolean, boolean];
  policeRef: string;
};

export type ReportKind = 'find' | 'corrected' | 'checked';

/** That a report was made. The PDF itself is not kept: it is made again from the data when needed. */
export type Report = {
  id: string;
  kind: ReportKind;
  caseId: string | null;
  findId: string | null;
  createdAt: number;
  zone: Zone;
  replacesReportId: string | null;
  hidesUnit: boolean;
};

/** One vault entry: a place and everything in it. */
export type PlaceRecord = {
  v: number;
  place: Place;
  rooms: Room[];
  scans: Scan[];
  finds: Find[];
  observations: Observation[];
  photos: Photo[];
  cases: Case[];
  reports: Report[];
};

export type KeepFor = 7 | 30 | 'always';
