// What Round 3 keeps on the phone (handoff docs/09-data.md, changed where docs/ROUND3.md says so):
// a direction instead of a position, no distance, no size, pictures by vault id, coverage as 72 numbers per spot.
// Types only, so Node can load every file that uses them (tools/r3-data.test.mjs).
import type { RoomLayout, Spot } from '@glint';

export type PlaceType = 'hotel' | 'house' | 'shop' | 'other';
export type RoomKind = 'bedroom' | 'bathroom' | 'changing' | 'living' | 'kitchen' | 'other';
/**
 * A place to stand. The first is always 'middle'. Later ones have no name, only a number: they were asked for because of what
 * could not be seen, or added by hand. The named ones are from scans before 28 December 2026, which had a fixed list.
 */
export type SpotKey = 'middle' | LaterKey | 'bed' | 'desk' | 'shower' | 'toilet' | 'bench' | 'people' | 'corner';
export type LaterKey = 'place2' | 'place3' | 'place4' | 'place5' | 'place6' | 'place7' | 'place8' | 'place9';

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
  /** how that small picture was drawn. Missing = as before 29 December 2026, always from the same place (report/mark.ts) */
  thumbLook?: ThumbLook;
  /** the picture has got its distances since the small one was made: make it again */
  thumbOld?: true;
  /** how often making it again went wrong, or gave the box again (ThumbLook.again) */
  thumbTries?: number;
};

/** Of a small room picture: what RoomSmall.kt says about it. */
export type ThumbLook = {
  /** RoomSmall.VERSION */
  v: number;
  /** shape: the room as it is measured. box: the assumed one */
  from: 'shape' | 'box';
  /** the box, although the room is measured: there was no time or no graphics for the shape. Make it again, but not for ever (thumbTries) */
  again?: boolean;
  /** so many of the marks, the first ones, decided from which side it was taken. Missing = version 2 or older, always from the same side */
  open?: number;
  /** directions on the big picture (degrees) and where they are on the small one, 0..1 from its upper left corner; -1, -1 = not to be seen in it. The most important one first */
  marks: [rel: number, elevation: number, x: number, y: number][];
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

/** Why a later place was gone to (scan/plan.ts). */
export type Asked = {
  /** hidden: behind something. far: too far for the torch. own: the person added it */
  why: 'hidden' | 'far' | 'own';
  /** which way it was, degrees from the 0 of the scan's first place; null = not known. Never where the phone was: nobody knows that */
  rel: number | null;
  /** about how far, an estimate; null = not known */
  metres: number | null;
};

export type SpotVisit = {
  key: SpotKey;
  /** Missing = the first place, and every place of a scan with a fixed list */
  asked?: Asked;
  /** skipped = not stood at. Never count it as checked. */
  state: 'todo' | 'done' | 'skipped';
  startedAt: number | null;
  endedAt: number | null;
  /** 72 slices of 5 degrees from `heading`, clockwise, 0 or 1. Only what was turned past AND analysed. */
  coverage: number[];
  /** where the first sweep began, or at a place that was asked for: the direction it was asked for in */
  heading: Heading | null;
  /** the torch hardly changed the picture in what was turned past, so a glint could not show. Missing = it did */
  torchWeak?: true;
  /**
   * What could be seen from here, in the directions of `coverage`. Only the first place has it: carrying on later, and naming
   * what was not seen, need it. Missing = not known (older scans, no depth model). Never in a report.
   */
  layout?: RoomLayout;
  /** in the order they ran: when each direction was turned past. Missing = not known (scans from before this was kept) */
  trail?: SweepTrail[];
};

/** One sweep as it happened, for "Replay the scan". Only pictures that were taken and analysed. */
export type SweepTrail = {
  /** degrees from the spot's 0 to where this sweep started, positive to the right */
  turn: number;
  /** from its first picture to its last */
  ms: number;
  /** ms since the first picture, and the direction: 36 of 10 degrees, counted from where the sweep started */
  views: [ms: number, bin: number][];
};

export type FlatWhy = 'hot' | 'memory' | 'failed' | 'slow';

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
  /** the depth model is on the phone, but this room got no distances, and why. Missing = it did, or there is no model */
  flat?: FlatWhy;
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
  /** 'room' = room sweep, 'object' = close-up, 'dark' = it gave off light in the dark sweep; the torch had no part in that */
  source: 'room' | 'object' | 'dark';
  at: number;
  /** never shown to the user (docs/11-detection.md, Misuse) */
  score: number;
  band: 'look_closer' | 'uncertain' | 'none';
  direction: Direction | null;
  /**
   * Its place on a sharp room picture, which is seen from the middle of the turn and not from the phone: up to about 5 degrees
   * from `direction`. `rel` counts from the same 0. Only for a mark on that picture; to find the thing, `direction` is right.
   * Missing = not known: scans from before sharp pictures, and those that got none.
   * `band`: where the level turn's picture has it, when the photos of the floor lap show it elsewhere. What is looked for on that picture is there
   */
  onPicture?: { rel: number; elevation: number; /** about, from the distance map; left out = not known */ metres?: number; band?: { rel: number; elevation: number } };
  /** for "Marked because" (lib/explain) */
  reasons: string[];
  features: Spot['features'] | null;
  windows: number | null;
  torchOnPhotoId: string | null;
  torchOffPhotoId: string | null;
  /** `band` is 'none', but something did shine back; it just wasn't like a lens. Missing = nothing did */
  otherShine?: true;
  /**
   * A close-up of a known find in which something shone back that can't be said to be this find. beside: not where the person was
   * told to hold it, so nothing changes. several: more than one thing there, and it may be one of them: "No lens seen" goes back to
   * "Not sure". Neither says that this find shone back. Missing = neither
   */
  elsewhere?: Elsewhere;
  /** the glint inside the torch-on photo, px: what "Take me there" looks for. Missing = its middle */
  cropAt?: [number, number] | null;
};

export type Elsewhere = 'beside' | 'several';

/** dark: what the camera saw in the dark sweep, the torch off */
export type PhotoKind = 'torchOn' | 'torchOff' | 'wide' | 'closeUp' | 'dark';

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

/** "Check by hand": the six kinds of object. */
export type HandThing = 'alarm' | 'clock' | 'plug' | 'vent' | 'picture' | 'shelf';

type CheckBase = {
  id: string;
  /** null = about the whole place */
  roomId: string | null;
  at: number;
  zone: Zone;
};
/**
 * Something that was checked in another way than by a room scan. Only checks that ran to an answer are here: one that could
 * not run says so on its screen and leaves nothing behind. `findId`: the find it was about, which may be gone since.
 */
export type OtherCheck = CheckBase & (
  | { kind: 'dark'; camera: 'front' | 'back'; glowed: boolean }
  /** `band` and `verdict` as in lib/darkTrigger and lib/twolight. Experimental: never tried on a real camera */
  | { kind: 'lightsOff'; band: 'reacted' | 'possible' | 'steady' | 'none'; findId: string | null }
  | { kind: 'twoLight'; verdict: 'lens' | 'unclear' | 'shiny' | 'glows' | 'not_seen'; findId: string | null }
  /** counts only: the names of the devices are not kept */
  | { kind: 'wifi'; answered: number; hints: number; isolated: boolean }
  /** how: with a close-up, or looked at by eye */
  | { kind: 'hand'; thing: HandThing; how: 'camera' | 'eye'; findId: string | null }
);
export type NewCheck = OtherCheck extends infer C ? (C extends OtherCheck ? Omit<C, 'id' | 'at' | 'zone'> : never) : never;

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
  /** oldest first. Missing = none (records from before this was kept) */
  checks?: OtherCheck[];
};

export type KeepFor = 7 | 30 | 'always';
