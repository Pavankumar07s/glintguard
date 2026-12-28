/**
 * Find it: where the rings sit on the live preview.
 *
 * Directions are world unit vectors (x east, y north, z up). The orientation matrix is Android's
 * rotation matrix, row-major, device -> world (device x right, y up the screen, z out of the screen;
 * the back camera looks along -z). Frame pixels are the upright camera frame; the preview is
 * centre-cropped to fill the stage (GlintView.fitPreview), so frame -> stage is one scale about the centre.
 *
 * The visual lock only reports a match up to about 8 times a second, and each match describes a frame that is
 * already old when it arrives. So a match is stored as a world direction (using the orientation of the
 * phone when that frame was taken) and drawn with the latest orientation, ~20 times a second. The ring
 * then stays on the object while the phone moves, instead of trailing behind it.
 */

export type Vec3 = [number, number, number];
export interface Cam { focalPx?: number; frameW?: number; frameH?: number }
export interface Frame { frameW: number; frameH: number }
export interface Stage { w: number; h: number }
export interface Point { x: number; y: number }
export interface MatrixSample { t: number; m: number[] }

/** Rings closer than this to the stage edge are not drawn (px). */
export const EDGE_MARGIN = 20;
/** Directions this close to the image plane (or behind it) are not drawn. */
const MIN_FORWARD = 0.2;
/** Orientation readings kept for matching a lock result to the moment its frame was taken (~1 s at 20 Hz). */
export const MATRIX_HISTORY = 20;
/** From the camera exposing a frame to the lock analysis starting on it (ms): sensor readout and queueing. */
export const FRAME_DELAY_MS = 60;

const RAD = Math.PI / 180;

export function dirFromBearing(bearing: number, elevation: number): Vec3 {
  const ce = Math.cos(elevation * RAD);
  return [ce * Math.sin(bearing * RAD), ce * Math.cos(bearing * RAD), Math.sin(elevation * RAD)];
}

function normalise(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

/** Stage px per frame px. */
export function fillScale(frame: Frame, stage: Stage): number {
  return Math.max(stage.w / frame.frameW, stage.h / frame.frameH);
}

function camReady(m: number[], cam: Cam, stage: Stage): cam is Required<Cam> {
  return m.length === 9 && !!cam.focalPx && !!cam.frameW && !!cam.frameH && !!stage.w && !!stage.h;
}

/** A world direction as the camera sees it: to the right, up, forward (negative = behind it). */
export function inCamera(m: number[], w: Vec3): Vec3 {
  const d = [0, 1, 2].map((i) => m[i] * w[0] + m[3 + i] * w[1] + m[6 + i] * w[2]); // R^T w
  return [d[0], d[1], -d[2]];
}

/** Where the camera looks, for the phone orientation [m]. */
export function facingOf(m: number[]): { bearing: number; elevation: number } {
  return bearingOf([-m[2], -m[5], -m[8]]);
}

/** The opposite of dirFromBearing. */
export function bearingOf(w: Vec3): { bearing: number; elevation: number } {
  return { bearing: (Math.atan2(w[0], w[1]) / RAD + 360) % 360, elevation: Math.asin(Math.max(-1, Math.min(1, w[2]))) / RAD };
}

/** Where a world direction lands on the stage, or null when it is behind the camera or off the stage. */
export function projectDir(m: number[], w: Vec3, cam: Cam, stage: Stage, margin = EDGE_MARGIN): Point | null {
  if (!camReady(m, cam, stage)) return null;
  const [right, up, forward] = inCamera(m, w);
  if (forward < MIN_FORWARD) return null;
  const u = cam.frameW / 2 + (cam.focalPx * right) / forward;
  const v = cam.frameH / 2 - (cam.focalPx * up) / forward;
  const k = fillScale(cam, stage);
  const x = stage.w / 2 + (u - cam.frameW / 2) * k;
  const y = stage.h / 2 + (v - cam.frameH / 2) * k;
  if (x < margin || y < margin || x > stage.w - margin || y > stage.h - margin) return null;
  return { x, y };
}

/** The world direction seen at a stage point, for the phone orientation [m]. */
export function stageToDir(m: number[], pt: Point, cam: Cam, stage: Stage): Vec3 | null {
  if (!camReady(m, cam, stage)) return null;
  const k = fillScale(cam, stage);
  const du = (pt.x - stage.w / 2) / k;
  const dv = (pt.y - stage.h / 2) / k;
  const d: Vec3 = [du / cam.focalPx, -dv / cam.focalPx, -1];
  return normalise([
    m[0] * d[0] + m[1] * d[1] + m[2] * d[2],
    m[3] * d[0] + m[4] * d[1] + m[5] * d[2],
    m[6] * d[0] + m[7] * d[1] + m[8] * d[2],
  ]);
}

/** A normalised frame position (0..1, upright) on the centre-cropped stage. */
export function frameToStage(nx: number, ny: number, frame: Frame, stage: Stage): Point {
  const k = fillScale(frame, stage);
  return {
    x: stage.w / 2 + (nx - 0.5) * frame.frameW * k,
    y: stage.h / 2 + (ny - 0.5) * frame.frameH * k,
  };
}

/** Moves [prev] towards [next] by [a] (0..1); with no previous direction, [next]. */
export function blendDir(prev: Vec3 | null, next: Vec3, a: number): Vec3 {
  if (!prev) return next;
  return normalise([prev[0] + a * (next[0] - prev[0]), prev[1] + a * (next[1] - prev[1]), prev[2] + a * (next[2] - prev[2])]);
}

/** Appends an orientation reading, keeping only the newest [MATRIX_HISTORY]. */
export function pushMatrix(history: MatrixSample[], s: MatrixSample): MatrixSample[] {
  return [...history, s].slice(-MATRIX_HISTORY);
}

/** The orientation reading closest in time to [t]. */
export function matrixAt(history: MatrixSample[], t: number): number[] | null {
  if (!history.length) return null;
  return history.reduce((best, s) => (Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best)).m;
}
