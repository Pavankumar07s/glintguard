// Tests for the pure parts of the Round 3 design: springs, coverage strip, quiet rules, liquid shapes, icons.
// Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tools/r3-parts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { aboutOf, maySound, maySpeak } from '../src/r3/fxRules.ts';
import { dropBox, dropPath, edgeDirection, framePath, rim, rimPoint, rimTowards, voicePath } from '../src/r3/liquid.ts';
import { ICONS, LOGO_HALVES } from '../src/r3/parts/iconPaths.ts';
import { cutAt, restBeside, squareAt, thingIn } from '../src/r3/photoMath.ts';
import { nearestIndex, noBounce, rubber, springAt, stripBars, stripPos, turnTo } from '../src/r3/springMath.ts';
import { SPRING } from '../src/r3/tokens.ts';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

/** The same spring, stepped forward in tiny steps: what the closed form must agree with. */
function simulate(from, to, v0, { stiffness, damping }, t) {
  let x = from;
  let v = v0;
  const dt = 1e-5;
  for (let i = 0; i < Math.round(t / dt); i++) {
    v += (-stiffness * (x - to) - damping * v) * dt;
    x += v * dt;
  }
  return { x, v };
}

test('springAt agrees with a simulated spring, bouncing and not', () => {
  for (const s of [SPRING.pnH, SPRING.orb, noBounce(SPRING.pnH)]) {
    for (const t of [0.02, 0.1, 0.35]) {
      const a = springAt(88, 306, -400, s, t);
      const b = simulate(88, 306, -400, s, t);
      near(a.x, b.x, 0.2, 'x');
      near(a.v, b.v, 3, 'v');
    }
  }
});

test('a spring sent elsewhere halfway goes on from the same place at the same speed', () => {
  const half = springAt(0, 1, 0, SPRING.mnu, 0.08);
  assert.ok(half.v > 0);
  const next = springAt(half.x, 0, half.v, SPRING.mnu, 0.001);
  near(next.x, half.x, 0.02);
  assert.ok(next.x > half.x, 'it still moves the old way for a moment');
});

test('serious springs never pass their target', () => {
  for (const [name, s] of Object.entries(SPRING)) {
    for (let t = 0; t < 4; t += 0.02) assert.ok(springAt(0, 1, 0, noBounce(s), t).x <= 1 + 1e-9, name);
  }
});

test('drag helpers', () => {
  assert.equal(rubber(200, 88, 306), 200);
  near(rubber(406, 88, 306), 322, 1e-9);
  near(rubber(-12, 88, 306), 72, 1e-9);
  assert.equal(nearestIndex([88, 306, 660], 200), 1);
  assert.equal(turnTo(350, 10), 20);
  assert.equal(turnTo(10, 350), -20);
});

test('coverage strip: 36 bins become 72 bars with the heading in the middle', () => {
  const bins = new Array(36).fill(0);
  bins[9] = 1; // 90 to 100 degrees
  const bars = stripBars(bins, 90);
  assert.equal(bars.length, 72);
  assert.deepEqual(bars.flatMap((b, i) => (b ? [i] : [])), [36, 37]); // just right of the middle
  assert.equal(stripPos(90, 90), 0.5);
  assert.equal(stripPos(350, 80), 0.75);
  assert.equal(stripBars([], 0).some(Boolean), false);
  assert.equal(stripBars(new Array(36).fill(true), 123.4).every(Boolean), true);
});

const QUIET = { sounds: true, voice: true, sayFinds: 'never', beeps: 'headphones', headphones: false };

test('quiet by default: no word or sound gives a find away', () => {
  for (const name of ['found', 'arrive', 'near', 'tap', 'done', 'turn']) assert.equal(maySound(name, 'find', QUIET), false, name);
  assert.equal(maySpeak('find', QUIET), false);
  assert.equal(maySpeak('other', QUIET), true);
  assert.equal(maySound('tap', 'other', QUIET), true);
  assert.equal(aboutOf('found', 'other'), 'find'); // can't be talked out of it
  assert.equal(aboutOf('arrive'), 'find');
  assert.equal(aboutOf('arrive', 'other'), 'other'); // reached a spot
  assert.equal(aboutOf('tap'), 'other');
});

test('headphones allow beeps, not words, until "Say finds out loud" allows them too', () => {
  const on = { ...QUIET, headphones: true };
  assert.equal(maySound('near', 'find', on), true);
  assert.equal(maySound('found', 'find', on), false);
  assert.equal(maySpeak('find', { ...on, sayFinds: 'headphones' }), true);
  assert.equal(maySpeak('find', { ...QUIET, sayFinds: 'headphones' }), false);
  assert.equal(maySpeak('find', { ...QUIET, sayFinds: 'always' }), true);
});

test('Voice off and Sounds off win over everything', () => {
  const loud = { sounds: false, voice: false, sayFinds: 'always', beeps: 'always', headphones: true };
  assert.equal(maySound('found', 'find', loud), false);
  assert.equal(maySound('tap', 'other', loud), false);
  assert.equal(maySpeak('other', loud), false);
});

const SCREEN = rim(393, 852, 48);

test('the rim is one closed line without jumps, pointing inwards', () => {
  let p = rimPoint(SCREEN, 0);
  for (let s = 1; s <= SCREEN.length + 1; s++) {
    const q = rimPoint(SCREEN, s);
    assert.ok(Math.hypot(q.x - p.x, q.y - p.y) < 1.01, `jump at ${s}`);
    near(Math.hypot(q.nx, q.ny), 1, 1e-9);
    p = q;
  }
});

test('the edge arrow comes from the side to turn to, lower for what is behind', () => {
  const right = rimPoint(SCREEN, rimTowards(SCREEN, edgeDirection(45)));
  near(right.x, 393, 1);
  near(right.y, 852 * 0.47, 25);
  const left = rimPoint(SCREEN, rimTowards(SCREEN, edgeDirection(-45)));
  near(left.x, 0, 1);
  const behind = rimPoint(SCREEN, rimTowards(SCREEN, edgeDirection(170)));
  assert.ok(behind.y > right.y + 80);
});

test('liquid paths are finite numbers in every state', () => {
  const ok = (d) => assert.ok(d.length > 20 && !/NaN|Infinity|undefined/.test(d), d.slice(0, 80));
  for (const m of [[0, 0, 0, 0], [1, 0, 0, 0.6], [0, 1, 0, 1], [0, 0, 1, 0.3], [0.5, 0.5, 0.2, 0.5]]) {
    for (let t = 0; t < 6; t += 0.37) ok(voicePath(t, { listen: m[0], talk: m[1], think: m[2], level: m[3] }, 34));
  }
  for (const layer of [0, 1, 2]) for (const at of [0, 300, 900, 2000]) ok(dropPath(SCREEN, at, 1.1, 2.3, layer, 1.3));
  ok(framePath(SCREEN));
});

test('the edge arrow is drawn in a box: all of the drop but its thin ends, and far less than the screen', () => {
  const off = ({ x, y }) => Math.min(x, y, SCREEN.w - x, SCREEN.h - y); // how far inside the screen
  for (let at = 0; at < SCREEN.length; at += 37) for (const grow of [1, 1.4]) {
    const b = dropBox(SCREEN, at, grow);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= SCREEN.w && b.y + b.h <= SCREEN.h, `${at}: on the screen`);
    if (grow === 1) assert.ok(b.w * b.h < 0.36 * SCREEN.w * SCREEN.h, `${at}: ${b.w} x ${b.h}`);
    for (const layer of [0, 1, 2]) for (const t of [0.2, 0.5, 0.9]) {
      for (const [, x, y] of dropPath(SCREEN, at, 1.15, t, layer, grow).matchAll(/(-?[\d.]+) (-?[\d.]+)/g)) {
        const p = { x: Number(x), y: Number(y) };
        const inside = p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
        const corner = Math.min(p.x, SCREEN.w - p.x) < 48 && Math.min(p.y, SCREEN.h - p.y) < 48; // there the rim itself is further in
        assert.ok(inside || corner || off(p) < 3, `${at}, layer ${layer}: ${x} ${y} is cut off`);
      }
    }
  }
});

test('every icon file has the same drawing in iconPaths.ts', () => {
  const dir = fileURLToPath(new URL('../assets/r3/icons/', import.meta.url));
  const parts = (d) => d.match(/[a-zA-Z]|-?(?:\d+\.\d+|\.\d+|\d+)/g).map((x) => (/[a-zA-Z]/.test(x) ? x : Number(x)));
  for (const f of readdirSync(dir)) {
    if (f.startsWith('glintguard')) continue; // the logo has its own part
    const d = readFileSync(dir + f, 'utf8').match(/<path d="([^"]+)"/)[1];
    assert.deepEqual(parts(ICONS[f.slice(0, -4)].d), parts(d), f);
  }
});

test('the logo halves are the shape in the logo file', () => {
  const svg = readFileSync(fileURLToPath(new URL('../assets/r3/icons/glintguard-green.svg', import.meta.url)), 'utf8');
  assert.match(svg, /M50 0a50 50 0 1 0 0 100 50 50 0 0 0 0-100zM48 40a10 10 0 1 1 0 20 10 10 0 0 1 0-20z/);
  assert.match(svg, /M77\.4-14\.5 18 112\.3H-60V-14\.5z/);
  assert.match(svg, /M82-12\.3H160V114\.5H22\.6z/);
  // Which side of the slit's two edges a point is on, inside the circle and outside the opening
  const cross = (a, b, x, y) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  const ring = (x, y) => Math.hypot(x - 50, y - 50) < 50 && Math.hypot(x - 48, y - 50) > 10;
  const file = {
    left: (x, y) => ring(x, y) && cross([77.4, -14.5], [18, 112.3], x, y) > 0,
    right: (x, y) => ring(x, y) && cross([82, -12.3], [22.6, 114.5], x, y) < 0,
  };
  for (const [side, d] of Object.entries(LOGO_HALVES)) {
    const n = d.match(/-?\d+(?:\.\d+)?/g).map(Number); // M x y A r r 0 large sweep x y L x y A r r 0 large sweep x y Z
    const arc = (from, to, c, r, sweep) => {
      const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
      let turn = Math.atan2(to[1] - c[1], to[0] - c[0]) - a0;
      if (sweep && turn < 0) turn += 2 * Math.PI;
      if (!sweep && turn > 0) turn -= 2 * Math.PI;
      return Array.from({ length: 200 }, (_, i) => [c[0] + r * Math.cos(a0 + (turn * i) / 199), c[1] + r * Math.sin(a0 + (turn * i) / 199)]);
    };
    const line = [...arc([n[0], n[1]], [n[7], n[8]], [50, 50], 50, n[6]), ...arc([n[9], n[10]], [n[16], n[17]], [48, 50], 10, n[15])];
    const inside = (x, y) => line.reduce((yes, [x1, y1], i) => {
      const [x2, y2] = line[(i + 1) % line.length];
      return (y1 > y) !== (y2 > y) && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1 ? !yes : yes;
    }, false);
    let wrong = 0;
    for (let x = 0.25; x < 100; x += 1) for (let y = 0.25; y < 100; y += 1) if (inside(x, y) !== file[side](x, y)) wrong++;
    assert.ok(wrong <= 5, `${side}: ${wrong} of 10000 points differ`);
  }
});

test('the photo of a find: the line stays off the thing, the thing stays in sight', () => {
  assert.deepEqual(thingIn([120, 120]), [0.5, 0.5]);
  assert.deepEqual(thingIn(null), [0.5, 0.5]);
  for (const x of [0, 0.2, 0.5, 0.7]) assert.ok(restBeside(x) - x > 0.2, `lit at ${x}`);
  assert.ok(restBeside(1) < 1);
  for (const down of [0, 0.1, 0.5, 0.95, 1]) {
    const s = squareAt(328, 196, [0.5, down]);
    assert.ok(s.top <= 0 && s.top + 328 >= 196, `no empty strip at ${down}`);
    assert.ok(s.y >= 0 && s.y <= 196, `in sight at ${down}`);
  }
  near(squareAt(328, 196, [0.5, 0.5]).y, 98, 1e-9);
});

test('a cut-out near the edge says where the thing is, as the native code cuts it', () => {
  assert.deepEqual(cutAt(480, 640, 960, 1280), [120, 120]);
  assert.deepEqual(cutAt(30, 640, 960, 1280), [30, 120]);
  assert.deepEqual(cutAt(950, 1270, 960, 1280), [230, 230]);
  assert.deepEqual(cutAt(271, 579, 960, 1280), [121, 121]); // cut at even px
  const kt = readFileSync(new URL('../modules/glint/android/src/main/java/expo/modules/glint/RoomProcessor.kt', import.meta.url), 'utf8');
  assert.match(kt, /const val CROP = 120\b/);
});
