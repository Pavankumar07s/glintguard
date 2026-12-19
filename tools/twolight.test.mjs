// Contract tests for src/lib/twolight.ts (docs/TWO_LIGHT.md §6 Stage D, §8(a); the Review corrections win). Run: npm test
// Node 24 loads the .ts file directly through type stripping; twolight.ts has only type imports.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as L from '../src/lib/twolight.ts';

const BANNED = /safe|no (hidden )?camera|definitely|confirm|certain/i;
/** The lens reason quotes the two thresholds; every other percentage must be the measured q. */
const THRESHOLDS = 'The test counts under 30% as lens-like and over 55% as shiny.';
const measured = (reason) => [...reason.replace(THRESHOLDS, '').matchAll(/(\d+)%/g)].map((m) => Number(m[1]));

/** A spot as native reports it. q follows from the far/near sums unless a case sets it directly. */
function spot(o = {}) {
  const s = {
    id: 1, x: 0.5, y: 0.5, nearSum: 300, nearPeak: 34, farLocal: 30, farStrip: 30, stripShiftPx: 0,
    g: 0.75, gRaw: 0.75, qCycles: [0.1, 0.12, 0.15, 0.11], areaPx: 10, crowd: 0, darkSum: 4, darkPeak: 2,
    clipped: false, cv: 0.1, cropNear: 'data:image/jpeg;base64,', cropFar: 'data:image/jpeg;base64,', ...o,
  };
  s.farSum = o.farSum ?? Math.max(s.farLocal, s.farStrip);
  s.q = o.q ?? s.farSum / (s.g * s.nearSum);
  return s;
}
/** A spot with a given q: the far sums are set to match it. */
const withQ = (q, o = {}) => {
  const g = o.g ?? 0.75;
  const near = o.nearSum ?? 300;
  const far = q * g * near;
  return spot({ farLocal: far, farStrip: far, ...o, q });
};

function event(o = {}) {
  return {
    testId: 't1', ok: true, cycles: 4, validCycles: 4, frames: 120, latencyMs: 46, durationMs: 9600,
    latencySource: 'sync', refreshHz: 120, tonemap: 'linear', exposureMode: 'aeLock', exposureNs: 33e6, iso: 3200,
    postRawBoost: 100, sceneLift: 12, farLift: 9, ambientRatio: 0.05, spots: [], glows: [],
    geometry: { camX: 540, camY: 60, pxPerMm: 16, fromCutout: true, nearRect: [140, 0, 940, 252], farRect: [140, 2148, 940, 2400], keepOutPx: 64 },
    ...o,
  };
}
const glow = (o = {}) => ({ id: 1, x: 0.3, y: 0.3, peak: 40, areaPx: 6, cropDark: 'data:image/jpeg;base64,', ...o });

/** Every string a decision puts on screen or in speech. The caveat is checked for equality instead. */
function strings(d) {
  return [d.title, d.body, d.speak, d.footer, ...d.spots.flatMap((s) => [s.label, s.reason, ...s.evidence.flatMap((e) => [e.k, e.v])])];
}
function assertHonest(d, label) {
  assert.equal(d.caveat, L.TL_CAVEAT, `${label}: caveat`);
  for (const t of strings(d)) assert.doesNotMatch(t, BANNED, `${label}: banned wording in "${t}"`);
}
const band = (s, valid = 4) => L.decideSpot(s, valid)?.band ?? null;

// ---- named cases (§8(a))

const CASES = {
  lens_clear: [withQ(0.12, { qCycles: [0.1, 0.15, 0.2, 0.1], areaPx: 10, crowd: 0 }), 'lens'],
  shiny_screw: [withQ(0.9, { qCycles: [0.9, 0.8, 1, 0.95] }), 'shiny'],
  mid_ratio: [withQ(0.42, { qCycles: [0.4, 0.42, 0.45, 0.4] }), 'unclear', /^Between lens-like and shiny \(42%\)\.$/],
  inconsistent_cycles: [withQ(0.25, { qCycles: [0.1, 0.8, 0.2, 0.9] }), 'unclear', /^Only 2 of 4 cycles agreed\.$/],
  big_area: [withQ(0.12, { areaPx: 120 }), 'unclear', /^Too big for a small lens\.$/],
  keyboard_crowd: [withQ(0.12, { crowd: 5 }), 'unclear', /^Many similar spots nearby/],
  remote_led: [withQ(0.1, { darkPeak: 40 }), 'glows', /^Bright with the screen dark too/],
  clipped_lens: [withQ(0.2, { clipped: true }), 'lens'],
  flicker: [withQ(0.12, { cv: 0.9 }), 'unclear', /^Its brightness kept changing\.$/],
  convex_strip: [spot({ nearSum: 100, g: 1, gRaw: 1, farLocal: 2, farStrip: 50 }), 'unclear', /^A matching highlight moved under the far light/],
  g_clamped: [withQ(0.15, { g: 0.3, gRaw: 0.2 }), 'unclear', /^The far light barely reached it\.$/],
  // the far strip search left the frame: a lens-like spot there is never lens; shiny stays shiny
  lens_at_edge: [withQ(0.12, { edgeClipped: true }), 'unclear', /^Too near the edge of the picture/],
  shiny_at_edge: [withQ(0.9, { edgeClipped: true }), 'shiny'],
};

for (const [name, [s, want, reason]] of Object.entries(CASES)) {
  test(`spot ${name} -> ${want}`, () => {
    const d = L.decideSpot(s, 4);
    assert.ok(d, `${name}: decided`);
    assert.equal(d.band, want, `${name}: ${d.reason}`);
    assert.equal(d.label, L.BAND_LABEL[want]);
    if (reason) assert.match(d.reason, reason);
    const ev = Object.fromEntries(d.evidence.map((e) => [e.k, e.v]));
    assert.equal(ev['FAR ÷ NEAR'], `${Math.round(s.q * 100)}%`);
    assert.match(ev.CYCLES, /^\d \/ 4 AGREE$/);
    assert.equal(ev['NEAR RETURN'], `+${Math.round(s.nearPeak)}`);
    assert.equal(ev.SIZE, `${s.areaPx} PX`);
    assert.equal(ev['SCREEN DARK'], `${Math.round(s.darkPeak)}`);
    assert.equal('OVEREXPOSED' in ev, s.clipped);
    for (const v of measured(d.reason)) assert.equal(v, Math.round(s.q * 100), `${name}: percentage`);
  });
}

test('lens reason quotes the thresholds; dark sum alone also means glows', () => {
  const d = L.decideSpot(withQ(0.12), 4);
  assert.equal(d.reason, 'Far light returned 12% of the near light. The test counts under 30% as lens-like and over 55% as shiny.');
  assert.equal(band(withQ(0.12, { darkSum: 160, darkPeak: 3 })), 'glows'); // 160 ≥ 0.5·300
  assert.equal(L.decideSpot(withQ(0.9), 4).reason, 'Far light returned 90% of the near light: it reflects both lights, like glass, metal or gloss.');
});

test('weak_noise: below MIN_NEAR_SUM is not a spot, and the test reads not_seen', () => {
  const s = withQ(0.1, { nearSum: 30 });
  assert.equal(L.decideSpot(s, 4), null);
  const d = L.decideTest(event({ spots: [s] }));
  assert.equal(d.verdict, 'not_seen');
  assert.equal(d.title, 'Not seen');
  assert.deepEqual(d.spots, []);
  assertHonest(d, 'weak_noise');
});

test('agreement needs ≥ 3 cycles and ≥ 75% of the valid cycles', () => {
  const s = withQ(0.12, { qCycles: [0.1, 0.1, 0.1, 0.9, 0.9, 0.9] });
  assert.equal(band(s, 6), 'unclear'); // 3 of 6 < ceil(4.5)
  assert.equal(band(withQ(0.12, { qCycles: [0.1, 0.1, 0.1, 0.1, 0.1, 0.9] }), 6), 'lens');
  assert.equal(band(withQ(0.12, { qCycles: [0.1, 0.1, 0.9] }), 3), 'unclear'); // 2 of 3
});

test('a moved highlight blocks lens; q from the strip decides the band', () => {
  const s = spot({ nearSum: 100, g: 1, gRaw: 1, farLocal: 2, farStrip: 80 });
  assert.equal(band(s), 'shiny');
  assert.notEqual(band(spot({ nearSum: 100, g: 1, gRaw: 1, farLocal: 2, farStrip: 31 })), 'lens');
});

test('verdict priority: lens + shiny -> lens; shiny + glows -> shiny; glows only -> glows (per review 4)', () => {
  const lens = withQ(0.12, { id: 1 });
  const shiny = withQ(0.9, { id: 2, x: 0.2 });
  const led = withQ(0.1, { id: 3, darkPeak: 40, x: 0.8 });
  assert.equal(L.decideTest(event({ spots: [shiny, lens] })).verdict, 'lens');
  assert.equal(L.decideTest(event({ spots: [led, shiny] })).verdict, 'shiny');
  const g = L.decideTest(event({ spots: [led] }));
  assert.equal(g.verdict, 'glows');
  assert.equal(g.body, "1 light stayed bright with the screen dark: an LED, a screen, or a reflection of another light. Night-vision cameras use infrared LEDs, so check it on the Infrared screen.");
  assert.equal(L.decideTest(event({ spots: [withQ(0.42)] })).verdict, 'unclear');
});

test('glows_only: no spots, one glow -> glows, never not_seen', () => {
  const d = L.decideTest(event({ glows: [glow()] }));
  assert.equal(d.verdict, 'glows');
  assert.equal(d.title, 'Something glows on its own');
  assert.equal(d.speak, 'Done. Something glows on its own.');
  assert.match(d.body, /^1 light stayed bright/);
  // a glow-band spot at the same place as a glow is counted once
  const both = L.decideTest(event({ glows: [glow({ x: 0.5, y: 0.5 }), glow({ id: 2, x: 0.1, y: 0.9 })], spots: [withQ(0.1, { darkPeak: 40 })] }));
  assert.match(both.body, /^2 lights stayed bright/);
  assertHonest(both, 'glows');
});

test('lens copy and speech count the lens spots', () => {
  const one = L.decideTest(event({ spots: [withQ(0.12)] }));
  assert.equal(one.title, 'Behaves like a lens');
  assert.equal(one.body, "1 spot lit up under the light next to the camera and faded under the far light. Lenses reflect like that. So do eyes, cat's-eye reflectors, reflective tape, and small flat shiny bits facing the screen.");
  assert.equal(one.speak, 'Done. One spot behaves like a lens.');
  const two = L.decideTest(event({ spots: [withQ(0.12, { id: 1 }), withQ(0.2, { id: 2 })] }));
  assert.match(two.body, /^2 spots lit up/);
  assert.equal(two.speak, 'Done. 2 spots behave like a lens.');
  assert.equal(L.summaryLine(event({ spots: [withQ(0.12)] })), '1 behaves like a lens');
});

test('not_seen adds the too-far hint only when the scene barely lit (per review 11)', () => {
  const far = L.decideTest(event({ sceneLift: 0.8 }));
  assert.equal(far.verdict, 'not_seen');
  assert.ok(far.body.endsWith('The screen light barely reached anything. Move closer if the object was further than 40 cm.'));
  const near = L.decideTest(event({ sceneLift: 6 }));
  assert.equal(near.body, 'Nothing lit up under the near light. A lens facing away, behind dark plastic, or more than 40 cm away can be missed.');
  assert.equal(near.speak, 'Done. Nothing lit up.');
});

test('spots are sorted lens, unclear, shiny, glows, then by near sum, and MAX_SHOWN is respected', () => {
  const spots = [
    withQ(0.1, { id: 1, darkPeak: 40 }), withQ(0.9, { id: 2 }), withQ(0.42, { id: 3 }),
    withQ(0.12, { id: 4, nearSum: 200 }), withQ(0.12, { id: 5, nearSum: 500 }), withQ(0.9, { id: 6, nearSum: 900 }),
    withQ(0.42, { id: 7, nearSum: 700 }), withQ(0.9, { id: 8 }), withQ(0.1, { id: 9, darkPeak: 50 }),
  ];
  const d = L.decideTest(event({ spots }));
  assert.equal(d.spots.length, L.TL.MAX_SHOWN);
  assert.deepEqual(d.spots.map((s) => s.id), [5, 4, 7, 3, 6, 2]);
  assert.equal(d.verdict, 'lens');
  assert.match(d.body, /^2 spots/);
});

test('every ok:false reason maps to its exact heading, body and speech', () => {
  const want = {
    too_bright: ['Too bright for the screen light', 'Room light drowned out the screen. Turn the lights off or close the curtains, then try again.', 'Too bright. Turn the lights off.'],
    covered: ['The bottom of the screen seemed covered', 'The far light hardly reached the object. Hold the phone by its sides, keep your fingers off the screen, then try again.', 'Keep your fingers off the screen and try again.'],
    moved: ['The phone moved too much', 'Rest your elbows or prop the phone on something, then try again.', 'Hold still and try again.'],
    timing: ["The test didn't get clean pictures", 'The screen and camera fell out of step. Try again.', 'Something went wrong. Try again.'],
    exposure: ['The camera kept adjusting itself', "This phone's front camera wouldn't hold its exposure. Try again. If it keeps happening, this test doesn't work on this phone.", "The camera wouldn't hold still."],
    camera: ['Camera stopped', 'Camera disconnected', 'Camera stopped.'],
    no_front_camera: ['No front camera', "This test needs a front camera, and this phone doesn't have one.", 'This phone has no front camera.'],
    cancelled: ['', '', ''],
  };
  for (const [reason, [title, body, speak]] of Object.entries(want)) {
    const d = L.decideTest(event({ ok: false, reason, message: 'Camera disconnected', spots: [withQ(0.1)] }));
    assert.equal(d.verdict, 'failed', reason);
    assert.equal(d.title, title, reason);
    assert.equal(d.body, body, reason);
    assert.equal(d.speak, speak, reason);
    assert.deepEqual(d.spots, [], `${reason}: no spots on a failure`);
    assertHonest(d, reason);
  }
});

test('footer: cycles, exposure mode and display delay', () => {
  assert.equal(L.decideTest(event()).footer, '4 of 4 cycles used · exposure locked · display delay 46 ms');
  assert.equal(L.decideTest(event({ exposureMode: 'manual', validCycles: 3, cycles: 6, latencyMs: 51.6 })).footer, '3 of 6 cycles used · exposure manual · display delay 52 ms');
});

test('caveat_exact: the only string allowed to say "safe"', () => {
  assert.equal(L.TL_CAVEAT, "A reflection test can't prove a camera is there, or that a room is safe.");
  assert.match(L.TL_CAVEAT, BANNED); // why it is exempt rather than checked
  assert.equal(L.TL_ENABLED, true);
});

test('honesty: no case output matches the banned words, every percentage is round(q·100)', () => {
  const all = [...Object.values(CASES).map(([s]) => s), withQ(0.3), withQ(0.55), withQ(0.29999), withQ(1.4)];
  const events = [
    event(), event({ sceneLift: 0.2 }), event({ glows: [glow()] }),
    ...all.map((s) => event({ spots: [s] })), event({ spots: all.map((s, i) => ({ ...s, id: i + 1 })) }),
  ];
  for (const [i, e] of events.entries()) {
    const d = L.decideTest(e);
    assertHonest(d, `event ${i}`);
    const byId = new Map(e.spots.map((s) => [s.id, s]));
    for (const sd of d.spots) {
      const q = byId.get(sd.id).q;
      for (const v of measured(sd.reason)) assert.equal(v, Math.round(q * 100), `event ${i} spot ${sd.id}`);
      assert.equal(sd.evidence[0].v, `${Math.round(q * 100)}%`);
    }
  }
});

test('traceJson is the JSON of the GLINT_2L decide line (native adds the event name), without data URIs', () => {
  const e = event({ spots: [withQ(0.12), withQ(0.9, { id: 2 })], overview: 'data:image/jpeg;base64,AAAA' });
  const d = L.decideTest(e);
  const line = L.traceJson(e, d);
  assert.doesNotMatch(line, /data:/);
  const j = JSON.parse(line);
  assert.equal(j.verdict, 'lens');
  assert.deepEqual(j.spots.map((s) => [s.i, s.band]), [[1, 'lens'], [2, 'shiny']]);
});
