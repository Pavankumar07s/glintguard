// What the pill, the big button and the line under it say, from the state of the scan and of the camera. Pure: Node runs it
// directly (tools/r3-camera.test.mjs).
import type { RoomScanState } from './roomScan';
import type { Machine } from '../data/scanMachine';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { CAMERA, SCAN } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { pillOf } from '../data/scanMachine.ts';

/** retrying: it is being opened again by itself. lost: that didn't work, the user can. */
export type CameraStatus = 'starting' | 'ready' | 'retrying' | 'lost';
export type Pill = { text: string; warn: boolean };

/** Before anything runs, in both modes. */
export function readyPill(camera: CameraStatus, bright: boolean, ready: string): Pill {
  if (camera === 'lost') return { text: CAMERA.lostTitle, warn: true };
  if (camera === 'retrying') return { text: CAMERA.retrying, warn: true };
  if (camera === 'starting') return { text: CAMERA.starting, warn: false };
  return bright ? { text: SCAN.bright, warn: true } : { text: ready, warn: false };
}

export function roomPill(s: Pick<RoomScanState, 'machine' | 'sweep' | 'leaving'>, camera: CameraStatus, bright: boolean): Pill {
  const m = s.machine;
  if (s.leaving) return { text: s.leaving === 'saved' ? SCAN.saving : SCAN.leaving, warn: false };
  if (m.phase === 'ready' || m.phase === 'lowBattery') return readyPill(camera, bright, CAMERA.ready);
  if (m.phase === 'scanning') {
    if (s.sweep === 'opening' || s.sweep === 'cancelling') return { text: SCAN.hold, warn: true };
    if (s.sweep === 'finishing' || s.sweep === 'analysing') return { text: SCAN.reading, warn: false };
  }
  // Carrying on needs the camera: say why the button waits.
  if (m.phase === 'paused' || m.phase === 'moving') {
    if (camera === 'retrying') return { text: CAMERA.retrying, warn: true };
    if (camera === 'lost') return { text: CAMERA.lostTitle, warn: true };
  }
  return pillOf(m);
}

/** Room mode's big button. `hint` is the line under it. */
export function roomButton(m: Machine): { label: string; hint: string; sign: 'ready' | 'scan' | 'paused' } {
  switch (m.phase) {
    case 'ready': case 'lowBattery':
      return { label: CAMERA.scanRoom, hint: '', sign: 'ready' };
    case 'paused': case 'leaving':
      return { label: SCAN.carryOn, hint: SCAN.tapCarryOn, sign: 'paused' };
    case 'moving':
      return { label: SCAN.there, hint: SCAN.tapThere, sign: 'scan' };
    default:
      return { label: SCAN.pause, hint: SCAN.tapPause, sign: 'scan' };
  }
}

/** Is there something the phone must stay awake for? */
export const keepsAwake = (m: Machine) => ['scanning', 'holdStill', 'lost', 'moving', 'building'].includes(m.phase);
