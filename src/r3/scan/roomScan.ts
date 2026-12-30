// Runs a room scan: feeds the scan machine with what the phone reports and carries its effects out, on the camera and in the
// store. No React and no React Native, so the whole path is tested in Node (tools/r3-camera.test.mjs).
//
// What is known is stored at once: a spot when its sweep is analysed, its finds in the same moment, their photos behind them. The
// picture and the distances take much longer, and may take the app with them: they are added when they come.
// Only the running sweep can be lost, because nobody has looked at it yet.
import type { FloorWhy, ProgressEvent, RoomResult, ScanCompleteEvent, ViewCapturedEvent } from '@glint';

import type { Db } from '../data/db';
import type { DeviceCheck, Effect, Machine, ScanEvent, Swept } from '../data/scanMachine';
import type { Heading, Observation, RoomKind, Scan, SpotKey, SweepTrail, ThumbLook } from '../data/types';
import type { NewGlint } from '../data/glints';
import type { FxName } from '../tokens';
import type { DepthWhy } from './depth';
import type { FloorView } from './floorLap';
import type { SweepCamera, SweepDriver, SweepPhase } from './sweepDriver';
import type { TargetStore } from './target';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { BUILDING, SCAN } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { glintsOfSweep } from '../data/glints.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { addTrail, createTrail } from '../data/replay.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { degreesOf, LIMITS, newScan, next, visitWith } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { flatOf, flatWhy } from './depth.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { createFloorLap, LAP } from './floorLap.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { betterPicture, createMarks, type Mark, NO_WORK, onlyNew, type PointMark, type Work, workDone } from './live.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { createSweepDriver } from './sweepDriver.ts';

export type Say = (text: string, about: 'find' | 'other', quiet?: string) => void;

export type RoomScanDeps = {
  db: Db;
  target: TargetStore;
  /** a sweep on the real camera; `picture`: also make a picture of the room; `floor`: and offer a lap for its floor */
  camera: (picture: boolean, floor?: boolean) => SweepCamera;
  /** the switch "Floor lap" in Settings, Developer */
  floor?: () => boolean;
  after: (ms: number, run: () => void) => () => void;
  /** where the phone points, and in which orientation session; null = not known */
  facing: () => { bearing: number; elevation: number } | null;
  heading: (bearing: number, epoch?: number) => Heading | null;
  /** is this direction in the camera picture now? Left out = by angle */
  sees?: (m: Mark) => boolean;
  fx: (name: FxName, about: 'find' | 'other') => void;
  say: Say;
  /** a room picture that nobody will use */
  dropPicture: (id: string) => Promise<unknown>;
  /** time to go away: everything is stored. A finished scan stays (machine.outcome) until back is pressed */
  left: (how: 'saved' | 'discarded' | 'nothing') => void;
  /** what stands in the way of the depth model now: null = it works on the next picture. Left out: nothing is ever said about it */
  depth?: () => DepthWhy;
  /** something could not be stored */
  notSaved: () => void;
  about: { appVersion: string; phoneModel: string };
};

export type RoomScanState = {
  machine: Machine;
  sweep: SweepPhase;
  /** real counts of the work after a sweep; `done` 0..1 for the ring, null = nothing to show */
  work: number | null;
  /** the room picture is still to come and may be left out */
  canSkip: boolean;
  /** the point to hold still on */
  candidate: Mark | null;
  /** points that shine, marked quietly. One that stops being strong is gone again */
  marks: readonly PointMark[];
  /** the user has left; we wait until the last part is stored */
  leaving: 'saved' | 'discarded' | null;
  /** the floor lap that runs, or may begin in a moment */
  floor: FloorView | null;
  /** its last line, then why there is no floor. Null = nothing to say about it */
  floorNote: string | null;
  /** it was over a moment ago: nothing new may be pressed yet */
  floorEnds: boolean;
  /** no floor because the phone is too warm: the torch rests until the result is here */
  floorHot: boolean;
};

/** After these an arrow may be shown. */
const ASKS_WHERE: ReadonlySet<ScanEvent['type']> = new Set(['start', 'scanOne', 'scanAll', 'shutter', 'keepGoing', 'roomPlan', 'sweepDone']);

/** Longer than this nobody waits for the last part of a scan that is already saved. */
const LEAVE_MS = 100_000;
/**
 * They leave after a whole first turn whose distances are still worked out. Without those the next place is never asked for, so
 * they get this long, then native is told to hurry (it takes 4 s more for the views, and then fits them), and then nobody waits.
 * Not tried on a phone.
 */
export const LEAVE_PLAN = { hurry: 5_000, go: 13_000 } as const;

export type RoomScan = ReturnType<typeof createRoomScan>;

/** "Scan it now" of a spot that was not seen yet. `was` = the scan before this visit: Discard goes back to it, not to nothing. */
export type FinishSpot = { spot: SpotKey; keep: boolean; was: Scan };

export function createRoomScan(deps: RoomScanDeps, kind: RoomKind, saved?: Pick<Scan, 'id' | 'spots'>, missed?: FinishSpot) {
  const { db, target } = deps;
  let machine = newScan(kind, saved?.spots, missed);
  /** when each direction was turned past, for "Replay the scan" */
  const trail = createTrail();
  const trails = new Map<SpotKey, SweepTrail[] | undefined>();
  const withTrail = <V extends Machine['visits'][number]>(v: V): V => (trails.has(v.key) ? { ...v, trail: trails.get(v.key) } : v);
  /** finds of this visit, which "Leave it as it was" takes back */
  const added: string[] = [];
  let scanId: string | null = saved?.id ?? null;
  let work: Work = NO_WORK;
  let skip = false;
  /** the native side measured that the torch hardly changes the picture in this sweep */
  let weak = false;
  /** the depth model, when this turn ended: native starts it then, or doesn't */
  let depth: DepthWhy | undefined;
  /**
   * What this sweep found and turned past is stored already (ProgressEvent.roomFinds), and only the picture and the distances are
   * still to come. `finds`: the find of each of its spots, null = it was known before. `planned`: roomPlan came too, and brought the
   * layout, or there is none
   */
  let kept: { views: number; swept: Swept; finds: Map<number, string | null>; planned: boolean } | null = null;
  /** resolves when they are on the phone */
  let safe: Promise<boolean> | null = null;
  /** a picture of this scan that waits for the scan to be kept, because the room still has one of an earlier scan */
  let waiting: { id: string; spot: Machine['visits'][number]['key']; heading: Heading | null; thumb: string | null; look: ThumbLook | null } | null = null;
  let hasPicture = false;
  /** how far round the picture of this visit was turned; null = there is none */
  let bestDegrees: number | null = null;
  let linking: Promise<unknown> = Promise.resolve();
  let photos: Promise<unknown>[] = [];
  let leaving: RoomScanState['leaving'] = null;
  let stopLeave: (() => void) | null = null;
  let stopWait: (() => void) | null = null;
  let over = false;
  /** the first mark of a place is felt, the others are only seen */
  let felt = false;
  /** "Turn slowly" must not be said while the camera still measures and the phone has to be held still */
  let toSay: Extract<Effect, { type: 'say' }>[] = [];
  const marks = createMarks();

  // ---- telling the screen ----

  const listeners = new Set<() => void>();
  let state: RoomScanState | null = null;
  function changed() {
    state = null;
    if (!over) [...listeners].forEach((l) => l());
  }

  const driver: SweepDriver = createSweepDriver({
    started: () => {
      const f = deps.facing();
      send({ type: 'sweepStarted', heading: f ? deps.heading(f.bearing) : null });
      if (machine.phase === 'scanning') toSay.forEach((e) => deps.say(e.text, e.about, e.quiet));
      toSay = [];
    },
    // Its finds are in: only the picture is lost, and why it ended doesn't matter any more
    lost: (why) => {
      floor.quit();
      if (kept && machine.sweep) fromKept('timeout');
      else send({ type: 'sweepLost', why });
    },
    changed: () => {
      changed();
      leaveIfReady();
    },
  }, deps.after);

  const floor = createFloorLap({
    after: deps.after, say: (text) => deps.say(text, 'other'), fx: (name) => deps.fx(name, 'other'),
    start: (whole) => {
      if (whole) work = { ...work, lap: true };
      driver.startFloor(whole);
    },
    skip: driver.skipFloor, ended: driver.floorEnded, changed,
  });

  // ---- events in, effects out, one after the other ----

  const queue: ScanEvent[] = [];
  let busy = false;
  function send(e: ScanEvent) {
    if (over) return;
    // The turn is over, whoever ended it: how fast they turn in the lap, and lower the phone after it, says nothing about it
    if (e.type === 'motion' && floor.asked() && machine.phase === 'scanning' && driver.phase() === 'analysing') return;
    if (ASKS_WHERE.has(e.type)) tellSession();
    queue.push(e);
    if (busy) return;
    busy = true;
    try {
      for (let x = queue.shift(); x; x = queue.shift()) {
        const before = machine;
        const step = next(machine, x);
        machine = step.machine;
        if (machine.at !== before.at) {
          marks.clear(); // directions are from where they stand
          felt = false;
        }
        // While holding still only the clock of the hold moves, many times a second: nothing to draw for that
        const onlyHold = before.phase === 'holdStill' && machine.phase === 'holdStill' && before.tooFast === machine.tooFast && x.type === 'motion';
        if (machine !== before && !onlyHold) changed();
        if (machine.owesAgain && !before.owesAgain) driver.hurry(); // somebody stands there with the phone up
        const starts = step.effects.some((y) => y.type === 'startSweep');
        if (starts) toSay = step.effects.flatMap((y) => (y.type === 'say' ? [y] : []));
        for (const y of step.effects) if (!starts || y.type !== 'say') carryOut(y);
      }
    } finally {
      busy = false;
    }
    if (['paused', 'leaving', 'done'].includes(machine.phase)) floor.quit();
    leaveIfReady();
  }

  /** The orientation session may have changed while the phone was away: an arrow must not point by the old one. */
  function tellSession() {
    const session = deps.heading(0)?.session;
    if (session !== undefined && machine.session !== session) send({ type: 'facing', session });
  }

  /** The machine decides, this does. A call that the store refuses means the place is gone or can't be opened. */
  function carryOut(e: Effect) {
    const t = target.get();
    const stored = (ok: boolean) => {
      if (!ok) deps.notSaved();
    };
    switch (e.type) {
      case 'startSweep': {
        marks.newSweep();
        trail.start();
        skip = false;
        weak = false;
        depth = undefined;
        kept = null;
        safe = null;
        // From the first place only: that one turns all the way round. The others would make a picture of a part, and so would
        // one more look at a part that was missed. Without a picture its result comes sooner.
        const wantsPicture = machine.at === 0 && !(machine.again.length > 0 && bestDegrees !== null);
        work = { ...NO_WORK, wantsPicture };
        if (t && scanId) db.startSpot(t.placeId, scanId, e.spot);
        const wantsFloor = wantsPicture && deps.floor?.() === true;
        floor.begin(wantsFloor);
        return driver.start(wantsFloor ? deps.camera(wantsPicture, true) : deps.camera(wantsPicture));
      }
      case 'finishSweep':
        return driver.finish();
      case 'cancelSweep':
        return driver.cancel();
      case 'saveSpot':
        return stored(!!t && !!scanId && db.saveSpot(t.placeId, scanId, withTrail(e.visit)));
      case 'saveScan': {
        if (scanId && t) return stored(db.setScanState(t.placeId, scanId, e.state, e.why));
        const to = target.ensure();
        scanId = to && db.startScan(to.placeId, to.roomId, { spots: machine.visits, ...deps.about });
        return stored(scanId !== null);
      }
      case 'discardScan':
        driver.drop(); // leaving waits for the last result
        if (t && missed) db.takeBackSpots(t.placeId, missed.was, added);
        else if (t && scanId) db.discardScan(t.placeId, scanId);
        return;
      case 'buildPicture':
        void build();
        return;
      case 'stopPicture':
        void withoutPicture();
        return;
      case 'fx':
        return deps.fx(e.name, e.about);
      case 'say':
        // "Result saved without the picture" only when it is. If not, the store's own message says so (useSaveError).
        if (e.text === BUILDING.without) return void db.flush().then((ok) => ok && deps.say(e.text, e.about, e.quiet));
        return deps.say(e.text, e.about, e.quiet);
      case 'exit':
        if (machine.outcome === 'saved' || machine.outcome === 'discarded') leave(machine.outcome);
        else finish('nothing');
    }
  }

  // ---- the result of a sweep ----

  function complete(e: ScanCompleteEvent) {
    const r: RoomResult | null = e.roomResult && Array.isArray(e.roomResult.spots) ? e.roomResult : null;
    const drop = () => {
      if (r?.pictureId) deps.dropPicture(r.pictureId).catch(() => undefined);
    };
    taking = true; // whoever is leaving gets all of it
    const mine = driver.complete();
    taking = false;
    if (!mine || !machine.sweep || machine.outcome === 'discarded' || over) {
      drop();
      driver.next();
      return leaveIfReady();
    }
    const at = machine.at;
    const t = target.get();
    const good = isGood(r);
    // Finds that are stored stay, whatever happened to the picture
    if (!good && kept) {
      drop();
      fromKept(e.reason);
      return driver.next();
    }
    const heading = kept ? kept.swept.heading : r ? deps.heading(r.startBearing, r.epoch) : null;
    const swept: Swept = { bins: r?.coverage ?? [], heading, torchWeak: weak, layout: r?.layout ?? null };
    if (good) {
      // Stored before the machine goes on: "done" must never be written before what was found.
      if (kept) addPicturePlaces(r, at, heading, kept.finds);
      else keepSweep(r, at, swept);
      // Only of a turn that made a picture: the others never ask the depth model
      if (work.wantsPicture && t && scanId) {
        const measured = !!visitWith(machine, swept).layout;
        // Also after "Skip the picture": that leaves out the picture, not what the distances are for
        db.setFlat(t.placeId, scanId, r.depthWhy === undefined ? flatWhy(measured, depth, deps.depth) : flatOf(measured, r.depthWhy));
      }
    }
    if (good && r.pictureId && !skip) keepPicture(r.pictureId, r.thumb ?? null, r.thumbLook ?? null, at, heading, degreesOf(r.coverage.flatMap((c) => (c ? [1, 1] : [0, 0]))));
    else drop();
    send({ type: 'sweepDone', ok: r !== null && !r.error, views: r?.views ?? 0, reason: e.reason, ...swept });
    driver.next();
  }

  const isGood = (r: RoomResult | null): r is RoomResult => r !== null && !r.error && r.views >= LIMITS.minViews;

  /** What a sweep found, and when each direction was turned past. */
  function keepSweep(r: RoomResult, at: number, swept: Swept): Map<number, string | null> {
    const t = target.get();
    const v = machine.visits[at];
    if (swept.heading && t && scanId && visitWith(machine, swept).state === 'done') {
      // What an unfinished part found before the app was restarted is among the finds of this one
      db.dropOldLook(t.placeId, scanId, v.key, swept.heading.session);
    }
    trails.set(v.key, addTrail(withTrail(v), swept.heading, trail.take(r.coverage)));
    return keepFinds(r, at, swept.heading);
  }

  /** The glint of each spot of a result. No metres when the size of the room is only a guess. */
  function glintsBySpot(r: RoomResult, at: number, heading: Heading | null): { id: number; glint: NewGlint }[] {
    const zero = machine.visits[at].heading ?? heading;
    return r.spots.flatMap((s) => glintsOfSweep({ ...r, spots: [r.layout?.sure === false ? { ...s, metres: undefined } : s] }, heading, zero).map((glint) => ({ id: s.id, glint })));
  }

  function keepFinds(r: RoomResult, at: number, heading: Heading | null): Map<number, string | null> {
    const finds = new Map<number, string | null>(r.spots.map((s) => [s.id, null]));
    const t = target.get();
    if (!t || !scanId) {
      deps.notSaved();
      return finds;
    }
    const v = machine.visits[at];
    const id = scanId;
    const known = (db.getPlace(t.placeId).rec?.observations ?? [])
      .flatMap((o) => (o.scanId === id && o.spotKey === v.key && o.direction ? [{ ...o.direction, band: o.band }] : []));
    const all = glintsBySpot(r, at, heading);
    const glints = onlyNew(all.map((x) => x.glint), known);
    if (glints.length === 0) return finds;
    const saving = db.addFinds(t.placeId, t.roomId, { scanId: id, spotKey: v.key }, glints);
    if (!saving) {
      deps.notSaved();
      return finds;
    }
    all.forEach((x) => { if (glints.includes(x.glint)) finds.set(x.id, saving.findIds[glints.indexOf(x.glint)] ?? null); });
    added.push(...saving.findIds);
    const total = glints.reduce((n, g) => n + g.photos.length, 0);
    const had = work.photos ?? [0, 0];
    work = { ...work, photos: [had[0], had[1] + total] };
    photos.push(saving.photos.then(() => {
      work = { ...work, photos: [(work.photos?.[0] ?? 0) + total, work.photos?.[1] ?? total] };
      progress();
    }));
    return finds;
  }

  // ---- the finds before the picture ----

  /** Stores the place and its finds. The machine waits for the picture as always; it gets all of it then. */
  function findsCame(r: RoomResult) {
    const t = target.get();
    if (kept || over || !machine.sweep || !t || !scanId || !Array.isArray(r.spots) || !isGood(r)) return;
    const swept: Swept = { bins: r.coverage, heading: deps.heading(r.startBearing, r.epoch), torchWeak: weak, layout: null };
    kept = { views: r.views, swept, finds: keepSweep(r, machine.at, swept), planned: false };
    // True if the app ends now. The result says it better
    if (work.wantsPicture && depth === null && !visitWith(machine, swept).layout) db.setFlat(t.placeId, scanId, 'failed');
    safe = storeKept();
    leaveIfReady();
  }
  /** Is it on the phone? Null = it can't be. */
  function storeKept(): Promise<boolean> | null {
    const t = target.get();
    if (!kept || !t || !scanId) return null;
    if (!db.saveSpot(t.placeId, scanId, withTrail(visitWith(machine, kept.swept)))) {
      deps.notSaved();
      return null;
    }
    return db.flush(); // the depth model runs next, and a graphics driver that breaks ends the app
  }

  /** The floor lap begins only after a whole turn whose finds are on the phone. `can`: the native side is ready for it. */
  function askFloor(can: boolean, why?: FloorWhy) {
    const waits = () => !over && !leaving && machine.phase === 'scanning' && !machine.ending && machine.sweep !== null && driver.phase() === 'analysing';
    const whole = kept !== null && waits() && kept.swept.bins.filter(Boolean).length >= LAP.wholeBins && visitWith(machine, kept.swept).state === 'done';
    floor.finds(can, whole, safe, waits, kept?.swept.heading ?? null, why);
  }

  /** The result came, or none will: go on with what is stored. */
  const fromKept = (reason: ScanCompleteEvent['reason']) => kept && send({ type: 'sweepDone', ok: true, views: kept.views, reason, ...kept.swept });

  /** The final result has the same spots, now with their places on the picture. One that is new after all is stored too. */
  function addPicturePlaces(r: RoomResult, at: number, heading: Heading | null, finds: ReadonlyMap<number, string | null>) {
    const t = target.get();
    if (!t || !scanId) return;
    const on = new Map<string, NonNullable<Observation['onPicture']>>();
    for (const { id, glint } of glintsBySpot(r, at, heading)) {
      const findId = finds.get(id);
      if (findId && glint.onPicture) on.set(findId, glint.onPicture);
    }
    db.placeFinds(t.placeId, scanId, on);
    const more = r.spots.filter((s) => !finds.has(s.id));
    if (more.length > 0) keepFinds({ ...r, spots: more }, at, heading);
  }

  // ---- the picture of the room ----

  /** How far round the picture that the room has was turned. Null = it has none. */
  function hadPicture(): { degrees: number | null; ours: boolean } {
    const t = target.get();
    const rec = t ? db.getPlace(t.placeId).rec : null;
    const room = rec?.rooms.find((x) => x.id === t?.roomId);
    if (!room?.pictureId) return { degrees: null, ours: false };
    const from = room.pictureFrom;
    const visit = rec?.scans.find((s) => s.id === from?.scanId)?.spots.find((s) => s.key === from?.spotKey);
    return { degrees: visit ? degreesOf(visit.coverage) : 0, ours: from?.scanId === scanId };
  }

  function keepPicture(id: string, thumb: string | null, look: ThumbLook | null, at: number, heading: Heading | null, degrees: number) {
    const had = hadPicture();
    if (!betterPicture(degrees, bestDegrees ?? had.degrees)) {
      deps.dropPicture(id).catch(() => undefined);
      return;
    }
    bestDegrees = degrees;
    if (waiting) deps.dropPicture(waiting.id).catch(() => undefined);
    waiting = { id, spot: machine.visits[at].key, heading, thumb, look };
    hasPicture = true;
    // An earlier scan's picture stays until this scan is kept: Discard must bring everything back as it was.
    // The same when a spot of an earlier scan is finished: nothing is replaced before that is kept.
    if (!missed && (had.degrees === null || had.ours)) link();
  }

  function link() {
    const t = target.get();
    if (!waiting || !t || !scanId) return;
    const p = waiting;
    waiting = null;
    linking = db.linkRoomPicture(t.placeId, t.roomId, p.id, { scanId, spotKey: p.spot, heading: p.heading }, p.thumb, p.look).then((ok) => {
      if (!ok) hasPicture = false;
    });
  }

  /** "Skip the picture", and Discard: no picture of this scan stays behind. */
  async function withoutPicture() {
    if (waiting) deps.dropPicture(waiting.id).catch(() => undefined);
    waiting = null;
    hasPicture = false;
    await linking;
    const t = target.get();
    // The picture this scan had before a spot of it was finished is not of this visit
    if (t && hadPicture().ours && !missed) await db.setRoomPicture(t.placeId, t.roomId, null);
  }

  /** The picture itself was made with the sweep; what is left is storing it and the photos. */
  async function build() {
    if (skip) return send({ type: 'skipPicture' });
    link();
    progress();
    await Promise.all([linking, ...photos]);
    await db.flush();
    if (!over) send({ type: 'built', picture: hasPicture || hadPicture().ours });
  }

  function progress() {
    changed();
    const p = workDone(work, machine.sweep === null);
    if (p !== null && machine.phase === 'building') send({ type: 'buildProgress', progress: p });
  }

  // ---- leaving ----

  /**
   * Not before the last sweep has given its result: it is stored, or its picture is deleted. When its finds are stored already,
   * nobody waits for the picture: they want to go. Only for the plan of a whole first turn, for a few seconds.
   */
  function leave(how: 'saved' | 'discarded') {
    if (leaving) return;
    leaving = how;
    floor.quit();
    changed();
    stopLeave = deps.after(LEAVE_MS, () => finish(how));
    leaveIfReady();
  }
  let ending = false;
  let early = false;
  /** the result is here, and not stored yet */
  let taking = false;
  let waited: 'no' | 'waiting' | 'enough' = 'no';
  /** Are the distances of a whole first turn still to come? */
  const planComes = () => kept !== null && !kept.planned && work.wantsPicture && depth === null && driver.phase() === 'analysing'
    && visitWith(machine, kept.swept).state === 'done';
  function waitForPlan() {
    if (waited !== 'no') return;
    waited = 'waiting';
    const stop = [
      deps.after(LEAVE_PLAN.hurry, () => driver.skipPicture()),
      deps.after(LEAVE_PLAN.go, () => {
        waited = 'enough';
        leaveIfReady();
      }),
    ];
    stopWait = () => stop.forEach((s) => s());
  }
  function leaveIfReady() {
    if (!leaving || ending || over || taking) return;
    if (leaving === 'saved' && kept && machine.sweep && !early) {
      if (waited !== 'enough' && planComes()) return waitForPlan();
      stopWait?.();
      early = true;
      driver.skipPicture();
      fromKept('user');
    }
    if (machine.sweep || (driver.phase() !== 'idle' && !early)) return;
    ending = true;
    const how = leaving;
    void (async () => {
      if (how === 'saved') {
        link();
        await Promise.all([linking, ...photos]);
      } else {
        await withoutPicture();
        await target.undo();
      }
      await db.flush();
    })().catch(() => undefined).then(() => finish(how));
  }
  function finish(how: 'saved' | 'discarded' | 'nothing') {
    if (over) return;
    stopLeave?.();
    stopWait?.();
    over = true;
    deps.left(how);
  }

  return {
    get(): RoomScanState {
      if (state) return state;
      const s = driver.phase();
      const ending_ = machine.phase === 'building' || s === 'analysing' || s === 'finishing';
      state = {
        machine, sweep: s, work: machine.phase === 'building' ? machine.buildProgress : ending_ ? workDone(work, false) : null,
        canSkip: !skip && work.wantsPicture && s === 'analysing' && !floor.closing(), candidate: machine.phase === 'holdStill' ? marks.candidate() : null,
        marks: marks.marks(), leaving,
        floor: leaving ? null : floor.view(machine.phase === 'scanning' && !machine.ending && (s === 'finishing' || s === 'analysing')),
        floorNote: floor.note(), floorEnds: floor.closing(), floorHot: floor.hot() && s === 'analysing',
      };
      return state;
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    scanId: () => scanId,
    send,

    /** The big button when nothing runs. False = the store isn't open, so nothing could be kept. */
    start(device: DeviceCheck): boolean {
      if (db.getPlaces().state !== 'ready') return false;
      send({ type: 'start', device });
      return true;
    },
    /** Leaves out the picture that is being made. What was found doesn't depend on it. */
    skipPicture() {
      if (floor.closing()) return; // a second tap on "Skip the floor"
      skip = true;
      driver.skipPicture();
      changed();
      if (machine.phase === 'building') send({ type: 'skipPicture' });
    },

    skipFloor: floor.skip,
    askSkipFloor: () => floor.askSkip(),
    floorRing: floor.ring,

    // ---- from the camera ----
    onState(s: string) {
      if (s === 'analysing' && depth === undefined) depth = deps.depth?.();
      driver.state(s);
    },
    onError: () => driver.error(),
    onComplete(e: ScanCompleteEvent) {
      floor.resultCame();
      floor.then(() => complete(e));
    },
    onView(v: ViewCapturedEvent, t: number) {
      if (driver.phase() !== 'running') return;
      send({ type: 'steady', steady: true, t });
      if (v.bin !== undefined) trail.view(v.bin, t);
      if (v.bin !== undefined && v.bin >= 0) send({ type: 'view', bin: v.bin, heading: v.startBearing === undefined ? null : deps.heading(v.startBearing) });
    },
    onProgress(p: ProgressEvent, t: number) {
      const s = driver.phase();
      if (s === 'running' && p.steady !== undefined) send({ type: 'steady', steady: p.steady, t });
      if (s !== 'idle' && p.warning) weak = true;
      if (s === 'running' && p.warning) deps.say(SCAN.torchWeak, 'other');
      if (p.roomWindows || p.roomBuild) {
        work = { ...work, windows: p.roomWindows ?? work.windows, picture: p.roomBuild ?? work.picture };
        if (s !== 'running') progress();
      }
      if (p.roomFinds && s === 'analysing') {
        findsCame(p.roomFinds);
        askFloor(p.roomFinds.floor === true, p.roomFinds.floorWhy);
      }
      if (p.floorLap) floor.news(p.floorLap, t);
      // The picture is still being made, but what comes next is known: they can go there meanwhile
      if (p.roomPlan && s === 'analysing') {
        const { coverage, startBearing, epoch, views, layout } = p.roomPlan;
        if (kept && layout && machine.sweep) {
          kept = { ...kept, swept: { ...kept.swept, layout } };
          const t = target.get();
          if (t && scanId) db.setFlat(t.placeId, scanId, null);
          void storeKept();
        }
        if (kept) kept.planned = true;
        // Stored already. Where to go next is not said into the floor lap
        const heading = deps.heading(startBearing, epoch);
        floor.then(() => send({ type: 'roomPlan', bins: coverage, heading, views, layout }));
      }
      // While it runs only: when the sweep has ended there is nothing to hold still for, and the result brings them all.
      if (s === 'running' && p.roomSpots) {
        if (marks.see(p.roomSpots) && !felt) {
          felt = true;
          deps.fx('near', 'find');
        }
        if (machine.phase === 'holdStill' && marks.candidate() === null) send({ type: 'candidateGone' });
        if (machine.phase === 'scanning' && marks.next(deps.facing(), deps.sees)) send({ type: 'candidate', t });
        else changed();
      }
    },
    /** Home, a call, the screen went off. What was turned past since the last spot is lost with the camera. */
    interrupt(why: 'call' | 'hidden') {
      send({ type: 'interrupt', why });
      driver.tell();
    },
    /** The screen has gone. */
    dispose() {
      const t = target.get();
      // Taken away in the middle, without the question: it is kept, to carry on.
      if (!over && t && scanId && !['ready', 'lowBattery', 'building', 'done'].includes(machine.phase)) {
        db.setScanState(t.placeId, scanId, 'paused', machine.paused?.why ?? 'hidden');
      }
      if (!over) link();
      over = true;
      stopLeave?.();
      stopWait?.();
      driver.dispose();
      floor.quit(); // a result that waited for it belongs to nobody now, and its picture goes
      listeners.clear();
    },
  };
}
