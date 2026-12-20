// Contract tests for src/lib/findRing.ts: where the Find it rings sit on the live preview. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  blendDir, dirFromBearing, frameToStage, matrixAt, pushMatrix, projectDir, stageToDir,
} from '../src/lib/findRing.ts';

// Phone upright, camera facing north: device x = east, device y = up, device z = south (row-major device -> world).
const NORTH = [1, 0, 0, 0, 0, -1, 0, 1, 0];
const CAM = { focalPx: 1000, frameW: 960, frameH: 1280 };
const STAGE = { w: 390, h: 520 }; // 3:4, like CameraStage
const K = STAGE.w / CAM.frameW;

/** The phone turned right (clockwise seen from above) by `deg`: rotate the device axes about world up. */
function turnRight(m, deg) {
  const t = (-deg * Math.PI) / 180;
  const rz = [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];
  return [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => rz[3 * i] * m[j] + rz[3 * i + 1] * m[3 + j] + rz[3 * i + 2] * m[6 + j]));
}

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);

test('a spot straight ahead lands on the stage centre', () => {
  const p = projectDir(NORTH, dirFromBearing(0, 0), CAM, STAGE);
  near(p.x, STAGE.w / 2, 1e-6, 'x');
  near(p.y, STAGE.h / 2, 1e-6, 'y');
});

test('a spot to the right and above lands right of and above centre', () => {
  const p = projectDir(NORTH, dirFromBearing(5, 3), CAM, STAGE);
  near(p.x, STAGE.w / 2 + 1000 * Math.tan((5 * Math.PI) / 180) * K, 0.6, 'x');
  assert.ok(p.y < STAGE.h / 2, 'above centre');
});

test('turning the phone right moves a fixed spot left on screen', () => {
  const p = projectDir(turnRight(NORTH, 4), dirFromBearing(0, 0), CAM, STAGE);
  near(p.x, STAGE.w / 2 - 1000 * Math.tan((4 * Math.PI) / 180) * K, 0.01, 'x');
  near(p.y, STAGE.h / 2, 1e-6, 'y');
});

test('spots behind the camera or off the stage are not drawn', () => {
  assert.equal(projectDir(NORTH, dirFromBearing(180, 0), CAM, STAGE), null);
  assert.equal(projectDir(NORTH, dirFromBearing(40, 0), CAM, STAGE), null);
  assert.equal(projectDir(NORTH, dirFromBearing(0, 0), { frameW: 960, frameH: 1280 }, STAGE), null);
  assert.equal(projectDir([], dirFromBearing(0, 0), CAM, STAGE), null);
});

test('a stage point turns into a world direction and back to the same point', () => {
  const m = turnRight(NORTH, 7);
  for (const pt of [{ x: 40, y: 60 }, { x: 195, y: 260 }, { x: 350, y: 480 }]) {
    const back = projectDir(m, stageToDir(m, pt, CAM, STAGE), CAM, STAGE, 0);
    near(back.x, pt.x, 1e-6, 'x');
    near(back.y, pt.y, 1e-6, 'y');
  }
});

test('a locked spot stays on the object while the phone turns between matches', () => {
  // the match was found at stage (250, 200) while the phone faced north
  const hit = { x: 250, y: 200 };
  const world = stageToDir(NORTH, hit, CAM, STAGE);
  // the phone has since turned 2° right: the object, and so the ring, moves left by f·tan(2°) on the frame
  const now = projectDir(turnRight(NORTH, 2), world, CAM, STAGE);
  near(now.x, hit.x - 1000 * Math.tan((2 * Math.PI) / 180) * K, 1.5, 'moved left');
  near(now.y, hit.y, 1.5, 'y about the same');
});

test('normalised frame positions map onto the cropped stage', () => {
  near(frameToStage(0.5, 0.5, CAM, STAGE).x, STAGE.w / 2, 1e-9, 'centre x');
  near(frameToStage(0.5, 0.5, CAM, STAGE).y, STAGE.h / 2, 1e-9, 'centre y');
  // 9:16 frame on a 3:4 stage: the preview is scaled to fill the width and cropped at the top and bottom
  const tall = { frameW: 720, frameH: 1280 };
  const k = STAGE.w / 720;
  near(frameToStage(0.5, 0.25, tall, STAGE).y, STAGE.h / 2 - 0.25 * 1280 * k, 1e-9, 'cropped y');
  near(frameToStage(0, 0.5, tall, STAGE).x, 0, 1e-9, 'left edge');
});

test('blending two directions gives a unit vector between them', () => {
  const a = dirFromBearing(0, 0); const b = dirFromBearing(10, 0);
  const c = blendDir(a, b, 0.5);
  near(Math.hypot(...c), 1, 1e-9, 'unit');
  const bearing = (Math.atan2(c[0], c[1]) * 180) / Math.PI;
  near(bearing, 5, 1e-6, 'halfway');
  assert.deepEqual(blendDir(null, b, 0.5), b);
});

test('the matrix history returns the reading closest to a time and stays short', () => {
  let h = [];
  for (let t = 0; t <= 2000; t += 50) h = pushMatrix(h, { t, m: [t] });
  assert.ok(h.length <= 20, `kept ${h.length}`);
  assert.deepEqual(matrixAt(h, 1930), [1950]);
  assert.deepEqual(matrixAt(h, 1912), [1900]);
  assert.deepEqual(matrixAt(h, 10), h[0].m); // older than the history: the oldest kept
  assert.equal(matrixAt([], 10), null);
});
