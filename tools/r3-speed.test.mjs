// Less work for the same picture: slow things run on a timer instead of on every refresh of the screen, the liquid cools
// with the phone, and the fonts come with the app. Run: npm test
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

const root = new URL('../', import.meta.url);
const text = (path) => readFileSync(new URL(path, root), 'utf8');
const K = 'modules/glint/android/src/main/java/expo/modules/glint/';

// ---- springs.ts, with just enough of React to run a hook ----

const STUBS = {
  react: `
    export const h = { state: [], ref: [], effects: [], i: 0, r: 0 };
    export const useState = (x) => { const i = h.i++; if (!(i in h.state)) h.state[i] = typeof x === 'function' ? x() : x; return [h.state[i], (v) => { h.state[i] = v; }]; };
    export const useRef = (x) => { const i = h.r++; return (h.ref[i] ??= { current: x }); };
    export const useEffect = (run, deps) => { h.effects.push({ run, deps }); };
    export const createContext = (x) => x;
    export const useContext = (x) => x;
    export const useSyncExternalStore = (_, get) => get();`,
  'react-native': `
    export const AccessibilityInfo = { isReduceMotionEnabled: async () => false, addEventListener() {} };
    export const Animated = {};`,
};
registerHooks({
  resolve(name, context, next) {
    if (name in STUBS) return { url: `data:text/javascript,${encodeURIComponent(STUBS[name])}`, shortCircuit: true };
    const own = context.parentURL?.includes('/src/r3/') && name.startsWith('.') && !name.endsWith('.ts');
    return next(own ? `${name}.ts` : name, context);
  },
});
const { repeat, useFrames } = await import('../src/r3/springs.ts');
const { h } = await import('react');

/** A screen that refreshes `hz` times a second. Counts how often JS is woken. */
function screen(t, hz = 120) {
  const waiting = new Map();
  let id = 0;
  const s = { now: 0, wakes: 0, asked: () => waiting.size };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => s.now);
  globalThis.requestAnimationFrame = (f) => { waiting.set(++id, f); return id; };
  globalThis.cancelAnimationFrame = (x) => waiting.delete(x);
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
  s.run = (ms) => {
    for (const end = s.now + ms; s.now < end - 1e-6;) {
      const dt = 1000 / hz;
      s.now += dt;
      const due = [...waiting.values()];
      waiting.clear();
      due.forEach((f) => { s.wakes++; f(s.now); });
      t.mock.timers.tick(dt);
    }
  };
  return s;
}

for (const fps of [8, 10, 20, 24]) {
  test(`${fps} a second: a timer, and the screen's own refresh is left alone`, (t) => {
    const s = screen(t);
    let steps = 0;
    const stop = repeat(fps, () => { steps++; });
    s.run(3000);
    assert.equal(s.wakes, 0);
    assert.ok(Math.abs(steps - 3 * fps) <= fps * 0.35, `${steps} steps in 3 s`);
    stop();
    const before = steps;
    s.run(1000);
    assert.equal(steps, before, 'stops at once');
  });
}

for (const fps of [30, 60]) {
  test(`${fps} a second and more stay with the screen`, (t) => {
    const s = screen(t);
    let steps = 0;
    const stop = repeat(fps, () => { steps++; });
    s.run(2000);
    assert.equal(s.wakes, 240);
    assert.ok(Math.abs(steps - 2 * fps) <= 3, `${steps} steps in 2 s`);
    stop();
    assert.equal(s.asked(), 0);
  });
}

test('stopping from inside a step stops it for good', (t) => {
  const s = screen(t);
  for (const fps of [10, 30]) {
    let steps = 0;
    const stop = repeat(fps, () => { steps++; stop(); });
    s.run(1000);
    assert.equal(steps, 1, `${fps}`);
  }
});

test('useFrames counts seconds, waits while it is not running, and goes on from where it was', (t) => {
  const s = screen(t);
  const Screen = (running, fps) => { h.i = 0; h.r = 0; h.effects = []; return useFrames(running, fps); };
  assert.equal(Screen(false, 10), 0);
  assert.equal(h.effects[0].run(), undefined);
  s.run(500);
  assert.equal(Screen(true, 10), 0);
  const stop = h.effects[0].run();
  s.run(1000);
  const one = Screen(true, 10);
  assert.ok(one > 0.85 && one <= 1.01, `${one}`);
  stop();
  s.run(5000);
  assert.equal(Screen(false, 10), one);
  Screen(true, 10);
  const end = h.effects[0].run();
  s.run(1000);
  const two = Screen(true, 10);
  assert.ok(two > one + 0.85 && two <= one + 1.01, `${two}`);
  end();
});

test('the strip in the camera draws 10 times a second, the arrow 30', () => {
  const pill = text('src/r3/parts/CameraPill.tsx');
  assert.match(pill.slice(pill.indexOf('function CoverageStrip')), /useFrames\(true, 10\)/);
  assert.match(pill.slice(pill.indexOf('function HeadingArrow')), /useFrames\([^)]*, 30\)/);
});

// ---- the liquid and the heat ----

test('heat slows the liquid and nothing else', () => {
  const liquid = text(`${K}LiquidView.kt`);
  const number = (name) => Number(liquid.match(new RegExp(`const val ${name} = ([\\d._]+)`))[1].replaceAll('_', ''));
  assert.equal(number('PX_PER_DP_SLOW'), 0.8);
  const fps = 1e9 / (number('MIN_FRAME_NS_WARM') + 2.7e6); // the next refresh of a 120 Hz screen
  assert.ok(fps > 14 && fps < 16, `${fps}`);
  // frames that are slow on purpose must not count as "this phone can't keep up"
  assert.ok(number('MIN_FRAME_NS_WARM') / 1e6 > number('SLOW_MS'));
  assert.match(liquid, /heatLevel == 0 && !slow && surface\.frameMs > SLOW_MS/);
  for (const file of ['GlintPipeline.kt', 'RoomProcessor.kt']) assert.doesNotMatch(text(K + file), /HeatWatch|thermal/i, file);
});

// ---- the analysis of a room ----

test('a room is still analysed in the same windows, and room.cache is off unless it is set to on', () => {
  const room = text(`${K}RoomProcessor.kt`);
  assert.match(room, /const val WINDOW = 5\n\s*const val STRIDE = 2\n/);
  assert.match(room, /const val MAX_PENDING = WINDOW \+ 3 \* STRIDE\n/);
  assert.match(room, /private var cacheOn = false/);
  assert.match(room, /getString\("room\.cache", null\) == "on"/);
  assert.match(room, /"view" to s\.view, "px" to s\.px, "py" to s\.py,/);
});

// ---- fonts ----

test('every font family the app names is built into the app, and none is loaded at the start', () => {
  const plugin = JSON.parse(text('app.json')).expo.plugins.find((p) => p[0] === 'expo-font');
  const families = new Set(plugin[1].fonts.map((f) => { readFileSync(new URL(f, root)); return basename(f, '.ttf'); }));
  const used = new Set();
  for (const e of readdirSync(new URL('src', root), { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.tsx?$/.test(e.name)) continue;
    const source = readFileSync(`${e.parentPath}/${e.name}`, 'utf8');
    for (const [, name] of source.matchAll(/'((?:Geist|IBMPlexMono|RedHat\w*)-\w+)'/g)) used.add(name);
    assert.doesNotMatch(source, /useFonts|from 'expo-font'/, e.name);
    // React Native looks for a bold weight or an italic in a file of its own, and then takes the phone's font
    assert.doesNotMatch(source, /fontWeight|fontStyle/, e.name);
  }
  assert.ok(used.size >= 9);
  for (const name of used) assert.ok(families.has(name), name);
});
