import Constants from 'expo-constants';
import { Platform } from 'react-native';

import Glint, { type GlintCameraViewRef } from '@glint';
import { settings } from '@/lib/settings';
import { projectDir, dirFromBearing, type Stage } from '@/lib/findRing';

import { db, headingOf } from '../../data';
import { HAND } from '../../data/copy';
import type { HandThing, PlaceType, RoomKind, Scan } from '../../data/types';
import { buzz, fx } from '../../fx';
import { createCloseUp } from '../../scan/closeUp';
import { createDark, darkPlan } from '../../scan/dark';
import { depthNow } from '../../scan/depthNow';
import { type Direction, optics } from '../../scan/direction';
import { createSpeed, type Mark } from '../../scan/live';
import { createRoomScan, type FinishSpot, type Say } from '../../scan/roomScan';
import { createTarget } from '../../scan/target';
import { createWifi } from '../../scan/wifi';
import { floorOn } from '../../shell/roomLook';

export type Mode = 'room' | 'object' | 'dark' | 'wifi';
export type Start = {
  placeId: string | null; roomId: string | null; kind: RoomKind; mode: Mode; findId: string | null;
  /** from "Check by hand": this kind of thing */
  hand?: HandThing;
  /** a scan to carry on */
  open: Pick<Scan, 'id' | 'spots'> | null;
  /** of that scan: the spot that was not seen yet */
  finish?: FinishSpot;
  /** of a new place */
  type?: PlaceType;
};

/** What the screen gives the scans. It changes as the screen renders; the scans read it when they need it. */
export type Hooks = {
  camera: GlintCameraViewRef | null;
  direction: Direction | null;
  stage: Stage;
  say: Say;
  left: (how: 'saved' | 'discarded' | 'nothing') => void;
  notSaved: () => void;
};

const after = (ms: number, run: () => void) => {
  const t = setTimeout(run, ms);
  return () => clearTimeout(t);
};

export const phoneModel = () => (Platform.OS === 'android' ? `${Platform.constants.Manufacturer} ${Platform.constants.Model}` : Platform.OS);

/** Everything one visit to the camera needs that isn't drawing: both scans, over the one camera and the one room. */
export function createSession(start: Start) {
  const hooks: Hooks = { camera: null, direction: null, stage: { w: 0, h: 0 }, say: () => {}, left: () => {}, notSaved: () => {} };
  const target = createTarget(db, start);
  const speed = createSpeed();
  /** The view can be away for a moment: that counts as a camera that isn't ready. */
  const view = async () => {
    if (!hooks.camera) throw new Error('E_NOT_READY');
    return hooks.camera;
  };
  const heading = (bearing: number, epoch?: number) => (epoch === undefined ? (hooks.direction?.heading(bearing) ?? null) : headingOf(bearing, epoch));
  const sounds = (name: Parameters<typeof fx>[0], about: 'find' | 'other') => fx(name, { about });

  const room = createRoomScan({
    db, target, heading, after, fx: sounds,
    // The values of the Round 2 room scan, which were tried on the phone. 0 EV: at room distances the torch is weak.
    floor: () => floorOn({ get: (key) => Glint.getPref(key) }),
    camera: (picture, floor) => ({
      start: async () => (await view()).startScan({
        room: true, stepDeg: 6, stableRadPerSec: 0.25, maxSeconds: 180, evBias: 0, sensitivity: settings.get().sensitivity, export: settings.get().saveScans, picture,
        ...(floor ? { floor: true } : {}),
      }),
      finish: async () => (await view()).finishScan(),
      cancel: async () => (await view()).cancelScan(),
      skipPicture: async (all) => (await view()).skipPicture(all),
      dropPicture: async () => (await view()).dropPicture(),
      startFloor: async (whole) => (await view()).startFloor(whole),
      skipFloor: async () => (await view()).skipFloor(),
    }),
    facing: () => hooks.direction?.now ?? null,
    sees: (m) => hooks.direction?.now != null && pointOf(m) !== null,
    say: (text, about, quiet) => hooks.say(text, about, quiet),
    dropPicture: (id) => Glint.vaultDelete(id),
    depth: depthNow,
    left: (how) => hooks.left(how),
    notSaved: () => hooks.notSaved(),
    about: { appVersion: Constants.expoConfig?.version ?? '', phoneModel: phoneModel() },
  }, start.kind, start.open ?? undefined, start.finish);

  const closeUp = createCloseUp({
    db, target, findId: start.findId, after, fx: sounds,
    label: start.hand && HAND.things[start.hand].name,
    // The tick of "Check by hand": this thing has its answer
    kept: start.hand ? (t, findId) => { db.addCheck(t.placeId, { kind: 'hand', roomId: t.roomId, thing: start.hand!, how: 'camera', findId }); } : undefined,
    // 1x: 2x and 3x may switch to a lens further from the torch, which was never measured
    camera: (views) => ({
      start: async () => (await view()).startScan({ views, stepDeg: 3, stableRadPerSec: 0.25, maxSeconds: 25, zoomRatio: 1, export: settings.get().saveScans }),
      finish: async () => (await view()).finishScan(),
      cancel: async () => (await view()).cancelScan(),
    }),
    views: () => settings.get().views,
    stage: () => hooks.stage,
    analyse: (id) => Glint.analyzeScan(id, { sensitivity: settings.get().sensitivity }),
    drop: (id) => Glint.dropScan(id),
    say: (text, about, quiet) => hooks.say(text, about, quiet),
  });

  const dark = createDark({
    db, target, after, fx: sounds,
    lens: () => darkPlan(settings.get()).lens,
    photo: async (m) => (await view()).previewPhoto(m.x, m.y),
    facing: () => hooks.direction?.now ?? null,
    buzz: () => buzz('found'),
    now: () => performance.now(),
  });

  const wifi = createWifi({
    db, target, fx: sounds,
    scan: async (progress) => {
      const sub = Glint.addListener('onNetProgress', progress);
      try {
        return await Glint.scanNetwork();
      } finally {
        sub.remove();
      }
    },
    cancel: () => Glint.cancelNetworkScan?.(),
  });

  /** Where a direction is on the screen now. Null = not in the picture, or not known. */
  function pointOf(m: Mark) {
    const now = hooks.direction?.now;
    return now && optics.now ? projectDir(now.matrix, dirFromBearing(m.bearing, m.elevation), optics.now, hooks.stage, 0) : null;
  }

  return {
    hooks, target, room, closeUp, dark, wifi, pointOf,
    /** onOrientation */
    turned(f: { t: number; bearing: number; elevation: number }) {
      const dps = speed(f);
      if (dps !== null) room.send({ type: 'motion', dps, t: f.t });
    },
    dispose() {
      room.dispose();
      closeUp.dispose();
      dark.dispose();
      wifi.dispose();
    },
  };
}
export type Session = ReturnType<typeof createSession>;
