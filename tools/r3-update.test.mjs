// Updates of the app: what is read from update.json and what is refused, when it looks and downloads by itself and when not,
// "Update now", "Install by itself", what is said, and what Kotlin and the manifest must keep. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PRIVACY, UPDATES } from '../src/r3/data/copySettings.ts';
import * as R from '../src/r3/update/rules.ts';
import { createUpdater } from '../src/r3/update/updater.ts';
import { work } from '../src/r3/update/work.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const text = (p) => readFileSync(root + p, 'utf8');
const kotlin = text('modules/glint/android/src/main/java/expo/modules/glint/AppUpdate.kt');

const ME = { package: 'com.redstring.glintguard', versionCode: 20, sdk: 34 };
const SHA = 'a'.repeat(64);
const json = (o = {}) => ({
  schema: 1, package: ME.package, versionCode: 21, versionName: '2.1.0', minSdk: 29, size: 90_000_000, sha256: SHA,
  apk: 'https://github.com/Pavankumar07s/glintguard/releases/download/v2.1.0/GlintGuard-2.1.0.apk', notes: ['Faster', 'Calmer'], ...o,
});
const read = (o, me = ME) => R.readUpdate(typeof o === 'string' || o === null ? o : JSON.stringify(o), me);

// ---- update.json ----

test('update.json: a newer version is an offer; the same, an older one and no file are not', () => {
  const { schema, package: _, ...offer } = json();
  assert.equal(schema, 1);
  assert.deepEqual(read(json()), { is: 'offer', offer });
  for (const o of [null, json({ versionCode: 20 }), json({ versionCode: 3 })]) assert.deepEqual(read(o), { is: 'none' });
  assert.deepEqual(read(json({ minSdk: 35 })), { is: 'tooNew', needs: { versionCode: 21, minSdk: 35 } });
  assert.equal(read(json({ minSdk: 35, versionCode: 20 })).is, 'none', 'nothing newer: the Android doesn’t matter');
});

test('update.json: anything that is not exactly right is refused', () => {
  const bad = [
    '', 'nothing', '[]', 'null', '7', '"x"', '<html>', `${JSON.stringify(json())}${' '.repeat(17_000)}`,
    { ...json(), schema: 2 }, { ...json(), schema: '1' }, json({ package: 'com.redstring.glintguard.r3' }), json({ package: undefined }),
    ...[0, -1, 1.5, '21', 2 ** 31, null, NaN].map((versionCode) => json({ versionCode })),
    ...['', 'x', 21, '2.1 beta', '2'.repeat(30), '2.1\n'].map((versionName) => json({ versionName })),
    ...[0, -5, '90', 300_000_001, 1.5].map((size) => json({ size })),
    ...['', 'A'.repeat(64), 'a'.repeat(63), `${SHA}\n`, 5].map((sha256) => json({ sha256 })),
    ...[
      'http://github.com/Pavankumar07s/glintguard/releases/download/v1/a.apk',
      'https://github.com/someone/glintguard/releases/download/v1/a.apk',
      'https://github.com.evil.example/Pavankumar07s/glintguard/releases/download/v1/a.apk',
      'https://github.com@evil.example/Pavankumar07s/glintguard/releases/download/v1/a.apk',
      'https://github.com/Pavankumar07s/glintguard/releases/download/../../../x/a.apk',
      'https://github.com/Pavankumar07s/glintguard/releases/download/v1/a.apk?x=1',
      'https://github.com/Pavankumar07s/glintguard/releases/download/v1/a.apk#',
      'https://github.com/Pavankumar07s/glintguard/releases/download/v1/%2e%2e.apk',
      'https://github.com/Pavankumar07s/glintguard/raw/main/a.apk',
      'https://github.com/Pavankumar07s/glintguard/releases/download/v1/a.apk\n', '', null,
    ].map((apk) => json({ apk })),
  ];
  for (const b of bad) assert.deepEqual(read(b), { is: 'bad' }, JSON.stringify(b)?.slice(0, 200));
});

test('update.json: notes are at most 4 short lines, and strange ones never keep back an update', () => {
  const notes = (n) => read(json({ notes: n })).offer.notes;
  assert.deepEqual(notes(undefined), []);
  assert.deepEqual(notes('one'), []);
  assert.deepEqual(notes([1, null, ' a\n\nb ', '\u202ecba', '', 'c', 'd', 'e']), ['a b', 'cba', 'c', 'd']);
  assert.equal(notes(['x'.repeat(500)])[0].length, 120);
});

test('what is remembered: damaged or strange is forgotten, and an offer goes through the same checks', () => {
  const none = R.readSaved(null);
  for (const t of ['', '{', '[]', '3', 'null', '{"looked":"x","offer":{"apk":"http://x"},"news":3,"goOn":{"at":1}}']) assert.deepEqual(R.readSaved(t), none, t);
  const { offer } = read(json());
  const s = { looked: 1, answered: 2, offer, needs: { versionCode: 22, minSdk: 40 }, hidden: 21, refused: SHA, ran: 20, news: { versionName: '2.0.0', notes: ['a'] }, goOn: { versionCode: 21, at: 5 } };
  assert.deepEqual(R.readSaved(JSON.stringify(s)), s);
});

test('it is time to look once a day, and a clock that was turned back doesn’t stop it', () => {
  const day = 86_400_000;
  assert.deepEqual([R.due(5, null), R.due(day, 1), R.due(day + 1, 1), R.due(1000, day)], [true, false, true, true]);
});

test('pages on which something runs: every page that isn’t named', () => {
  for (const p of ['/', '/settings', '/r3/places', '/r3/home', '/r3/place/a', '/r3/room/a/b', '/r3/photos/a', '/r3/report', '/r3/hand']) assert.equal(R.somethingRuns(p), false, p);
  for (const p of ['/r3/camera', '/r3/guide', '/r3/practice', '/r3/intro', '/r3/message', '/r3/lights-off', '/r3/two-light', '/scan', '/room', '/find', '/twolight', '/r3/new', '/r3/homes']) assert.equal(R.somethingRuns(p), true, p);
});

// ---- the steps ----

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const fail = (code) => Object.assign(new Error(code), { code });

/** A phone. `web` is what GitHub has; a download waits for finish() or a stop. */
function phone(o = {}) {
  const p = {
    log: [], web: json(), pref: null, now: 1_000_000_000, wants: { look: true, install: false }, busy: false, paused: false, stored: true, timers: [], files: new Map(),
    me: { kind: 'release', versionName: '2.0.0', online: true, metered: false, allowed: true, quiet: true, modelDownload: false, downloading: null, bytes: 0, ...ME },
    ...o,
  };
  let run = null;
  const native = {
    status: () => ({ ...p.me }),
    look: async () => {
      p.log.push('look');
      if (p.web instanceof Error) throw p.web;
      return p.web === null ? null : typeof p.web === 'string' ? p.web : JSON.stringify(p.web);
    },
    have: (x) => { const b = p.files.get(x.sha256) ?? 0; return { ready: b === x.size, bytes: b }; },
    tidy: async (x) => { for (const k of [...p.files.keys()]) if (k !== x?.sha256) p.files.delete(k); },
    download: (x, wifiOnly) => new Promise((ok, no) => {
      assert.equal(run, null, 'never two at once');
      p.log.push(wifiOnly ? 'download' : 'download any');
      run = { x, ok: () => { run = null; ok(); }, no: (c) => { run = null; no(fail(c)); } };
    }),
    stop: () => { p.log.push('stop'); run?.no('E_UPDATE_STOPPED'); },
    openSetting: () => { p.log.push('setting'); return p.noPage !== true; },
    install: async () => { p.log.push('install'); if (p.installFails) throw fail(p.installFails); },
    arm: () => { p.log.push('arm'); return true; },
  };
  p.make = () => {
    p.u = createUpdater({
      native, read: () => p.pref, write: (t) => { p.pref = t; }, now: () => p.now, after: (ms, fn) => p.timers.push(fn), wants: () => p.wants, busy: () => p.busy, paused: () => p.paused,
      store: async () => p.stored,
    });
    return p.u;
  };
  p.start = async () => { p.make().start(); p.u.setQuiet(true); await settle(); return p.u; };
  p.finish = async () => { p.files.set(run.x.sha256, run.x.size); run.ok(); await settle(); };
  p.breaks = async (code, bytes) => { if (bytes === undefined) p.files.delete(run.x.sha256); else p.files.set(run.x.sha256, bytes); run.no(code); await settle(); };
  p.took = () => p.log.splice(0);
  return p;
}
const saidOf = (p) => R.updateView(p.u.get(), p.now);

test('by itself: it looks, downloads on Wi-Fi and then waits; nothing is installed', async () => {
  const p = phone();
  await p.start();
  assert.deepEqual(p.took(), ['look', 'download']);
  p.u.heard({ state: 'downloading', bytes: 45_000_000, total: 90_000_000 });
  assert.deepEqual([saidOf(p).percent, saidOf(p).short, p.u.get().line], [50, 'Downloading, 50%', false]);
  await p.finish();
  assert.deepEqual([p.u.get().stage, p.u.get().line, saidOf(p).action], ['ready', true, 'install']);
  p.now += 3_600_000;
  p.u.shown();
  await settle();
  assert.deepEqual(p.took(), [], 'once a day');
  p.now += 86_400_000;
  p.u.shown();
  await settle();
  assert.deepEqual([p.took(), p.u.get().stage], [['look'], 'ready']);
});

test('by itself: not while a page runs something, a scan is open, the app is away, or an AI model is on its way', async () => {
  for (const set of [
    (p) => { p.busy = true; }, (p) => { p.me.online = false; }, (p) => { p.me.modelDownload = true; }, (p) => { p.wants = { look: false, install: true }; },
  ]) {
    const p = phone();
    set(p);
    await p.start();
    p.u.shown();
    await settle();
    assert.deepEqual(p.took(), []);
  }
  const p = phone();
  p.make().start();
  await settle();
  p.u.setRunning(true);
  p.u.setQuiet(true);
  await settle();
  assert.deepEqual(p.took(), [], 'no quiet page yet, then a scan');
  p.u.setRunning(false);
  await settle();
  assert.deepEqual(p.took(), ['look', 'download']);
});

test('by itself: a look that fails says nothing, and isn’t tried again that day', async () => {
  for (const web of [fail('E_UPDATE_NET'), 'not json', fail('E_UPDATE_BAD')]) {
    const p = phone({ web });
    await p.start();
    assert.deepEqual([p.took(), p.u.get().problem, p.u.get().stage, saidOf(p).short], [['look'], null, 'idle', undefined]);
    p.u.shown();
    await settle();
    assert.deepEqual(p.took(), []);
    await p.u.look();
    assert.deepEqual([p.took(), saidOf(p).line, saidOf(p).bad], [['look'], UPDATES.problem.noAnswer, true], '"Check now" says it');
  }
});

test('"Check now": up to date, no internet, and a version for a newer Android', async () => {
  const p = phone({ web: null });
  await p.start();
  await p.u.look();
  assert.deepEqual([saidOf(p).short, saidOf(p).line], ['Up to date', UPDATES.state.upToDate]);
  p.now += 4 * 86_400_000;
  assert.equal(saidOf(p).short, undefined, 'not claimed for longer than it is known');
  p.me.online = false;
  p.took();
  await p.u.look();
  assert.deepEqual([p.took(), saidOf(p).line], [[], UPDATES.problem.offline]);
  p.me.online = true;
  p.u.shown();
  await settle();
  assert.deepEqual([saidOf(p).line, saidOf(p).bad], [UPDATES.state.upToDate, false], 'the internet is back: the old words go');
});

test('a version for a newer Android is never called "up to date", by itself, by hand and after a new start', async () => {
  const p = phone({ web: json({ minSdk: 35 }) });
  const says = () => { const v = saidOf(p); return [v.line, v.short, v.bad, v.action, p.u.get().offer]; };
  const right = [UPDATES.problem.tooNew, undefined, false, 'look', null];
  await p.start();
  assert.deepEqual([p.took(), says()], [['look'], right]);
  await p.u.look();
  assert.deepEqual(says(), right);
  await p.start();
  assert.deepEqual(says(), right);
  p.me.sdk = 35; // Android was updated
  await p.start();
  assert.equal(p.u.get().tooNew, false);
  await p.u.look();
  await settle();
  assert.equal(p.u.get().stage, 'downloading');
});

test('old trouble goes with the next look by itself, unless it is about the same file', async () => {
  const nextDay = async (p) => { p.now += 86_400_000; p.u.setQuiet(true); await settle(); };
  let p = phone({ web: null });
  await p.start();
  p.me.online = false;
  await p.u.look();
  assert.equal(saidOf(p).line, UPDATES.problem.offline);
  p.me.online = true;
  await nextDay(p);
  assert.deepEqual([saidOf(p).line, saidOf(p).bad], [UPDATES.state.upToDate, false]);

  p = phone({ web: null });
  await p.start();
  p.me.online = false;
  await p.u.look();
  Object.assign(p.me, { online: true, metered: true });
  p.web = json();
  await nextDay(p);
  assert.deepEqual([saidOf(p).short, saidOf(p).line], ['2.1.0 is out', UPDATES.state.found('2.1.0')]);

  p = phone();
  await p.start();
  await p.breaks('E_UPDATE_SIGNER');
  await nextDay(p);
  assert.equal(p.u.get().problem, 'notOurs', 'the same file');
  p.me.metered = true;
  p.web = json({ versionCode: 22, versionName: '2.2.0', sha256: 'b'.repeat(64) });
  await nextDay(p);
  assert.deepEqual([p.u.get().offer.versionCode, p.u.get().problem], [22, null], 'another file');
});

test('no internet is not mobile data: nothing is asked, and it says so', async () => {
  const p = phone();
  p.me.metered = true;
  await p.start();
  p.took();
  p.me.online = false;
  assert.equal(p.u.metered(), false);
  await p.u.download(false);
  assert.deepEqual([p.took(), p.u.get().problem], [[], 'offline']);
});

test('an AI model goes first: the update stops, waits, and goes on after it', async () => {
  const p = phone();
  await p.start();
  p.took();
  p.me.modelDownload = true;
  p.u.modelDownload(true);
  await settle();
  p.u.modelDownload(true);
  assert.deepEqual([p.took(), p.u.get().stage, p.u.get().problem], [['stop'], 'found', null]);
  await p.u.download(false);
  assert.deepEqual([p.took(), p.u.get().problem], [[], 'busy'], 'never two at once, also by hand');
  p.me.modelDownload = false;
  p.u.modelDownload(false);
  assert.deepEqual(p.took(), ['download']);
});

test('while it downloads the pages are told only when the percent changes', async () => {
  const p = phone();
  await p.start();
  let told = 0;
  p.u.subscribe(() => { told++; });
  for (let b = 0; b <= 90_000_000; b += 90_000) p.u.heard({ state: 'downloading', bytes: b, total: 90_000_000 });
  assert.equal(told, 100);
  p.u.heard({ state: 'checking', bytes: 90_000_000, total: 90_000_000 });
  assert.equal(p.u.get().stage, 'checking');
});

test('the notes are shown once the file has passed its checks, not before and not when it was refused', async () => {
  const p = phone();
  p.me.metered = true;
  await p.start();
  assert.deepEqual(saidOf(p).notes, []);
  void p.u.download(true);
  await settle();
  assert.deepEqual(saidOf(p).notes, []);
  await p.breaks('E_UPDATE_SIGNER');
  assert.deepEqual(saidOf(p).notes, []);
  void p.u.download(true);
  await p.finish();
  assert.deepEqual(saidOf(p).notes, ['Faster', 'Calmer']);
});

test('mobile data: only after it was asked, and then also when it goes on', async () => {
  const p = phone();
  p.me.metered = true;
  await p.start();
  assert.deepEqual([p.took(), saidOf(p).action, p.u.metered()], [['look'], 'download', true]);
  void p.u.download(true);
  await p.breaks('E_UPDATE_NET', 9_000_000);
  assert.deepEqual([p.took(), saidOf(p).line, saidOf(p).button], [['download any'], UPDATES.problem.stopped, 'Carry on, 81 MB left']);
});

test('Wi-Fi that goes away: it waits without a word', async () => {
  const p = phone();
  await p.start();
  p.me.metered = true;
  await p.breaks('E_UPDATE_WIFI', 45_000_000);
  assert.deepEqual([p.u.get().problem, p.u.get().stage, saidOf(p).line], [null, 'found', 'Version 2.1.0 is out. The download stopped at 50%.']);
  p.took();
  p.me.metered = false;
  p.u.shown();
  assert.deepEqual(p.took(), [], 'not straight away');
  p.now += 31 * 60_000;
  p.u.shown();
  assert.deepEqual(p.took(), ['download']);
});

test('a scan cuts a download off, and it goes on after the scan; "Pause" lasts', async () => {
  const p = phone();
  await p.start();
  p.took();
  p.u.setQuiet(false);
  p.u.setRunning(true);
  await settle();
  assert.deepEqual([p.took(), p.u.get().stage], [['stop'], 'found']);
  p.u.setRunning(false);
  p.u.setQuiet(true);
  await settle();
  assert.deepEqual(p.took(), ['download']);
  p.u.pause();
  await settle();
  p.now += 3_600_000;
  p.u.shown();
  await settle();
  assert.deepEqual([p.took(), p.u.get().problem], [['stop'], null]);
  void p.u.download(false);
  assert.deepEqual(p.took(), ['download']);
});

test('asked for by hand with "Look for updates" off: it goes on after a scan too', async () => {
  const p = phone({ wants: { look: false, install: false } });
  await p.start();
  await p.u.look();
  void p.u.download(false);
  p.took();
  p.u.setRunning(true);
  await settle();
  p.u.setRunning(false);
  await settle();
  assert.deepEqual(p.took(), ['stop', 'download']);
  p.u.switched();
  assert.deepEqual([p.took(), p.u.get().stage], [[], 'downloading'], 'still by hand');
});

test('switched off during a download by itself: it stops', async () => {
  const p = phone();
  await p.start();
  p.took();
  p.wants = { look: false, install: false };
  p.u.switched();
  await settle();
  assert.deepEqual([p.took(), p.u.get().stage], [['stop'], 'found']);
});

test('a file that fails its checks: one sentence, and never again by itself', async () => {
  for (const [code, words] of [['E_UPDATE_FILE', 'damaged'], ['E_UPDATE_SIGNER', 'notOurs'], ['E_UPDATE_PACKAGE', 'notOurs'], ['E_UPDATE_OLD', 'notNewer'], ['E_UPDATE_SDK', 'tooNew']]) {
    const p = phone();
    await p.start();
    await p.breaks(code);
    assert.deepEqual([saidOf(p).line, saidOf(p).short, p.u.get().stage, p.u.get().line], [UPDATES.problem[words], 'Didn’t work', 'found', false], code);
    p.took();
    p.now += 2 * 86_400_000;
    await p.start();
    assert.deepEqual(p.took(), ['look'], 'also after a new start');
  }
});

test('a version that was taken back goes, with its file; a newer one takes its place', async () => {
  const p = phone();
  await p.start();
  await p.finish();
  p.web = json({ versionCode: 22, versionName: '2.2.0', sha256: 'b'.repeat(64) });
  await p.u.look();
  await settle();
  assert.deepEqual([p.u.get().offer.versionCode, p.files.has(SHA), p.u.get().stage], [22, false, 'downloading']);
  await p.finish();
  p.web = null;
  await p.u.look();
  assert.deepEqual([p.u.get().offer, p.files.size, p.u.get().line], [null, 0, false]);
});

const ready = async (o) => { const p = phone(o); await p.start(); await p.finish(); p.took(); return p; };

test('"Update now": only when nothing runs and everything is stored', async () => {
  const p = await ready();
  p.busy = true;
  await p.u.install();
  assert.deepEqual([p.took(), saidOf(p).line], [[], UPDATES.problem.busy]);
  p.busy = false;
  p.me.modelDownload = true;
  await p.u.install();
  assert.deepEqual([p.took(), saidOf(p).line], [[], UPDATES.problem.busy]);
  p.me.modelDownload = false;
  p.stored = false;
  await p.u.install();
  assert.deepEqual([p.took(), saidOf(p).line, saidOf(p).action], [[], UPDATES.problem.unsaved, 'install']);
  p.stored = true;
  await p.u.install();
  assert.deepEqual([p.took(), p.u.get().stage, saidOf(p).action], [['install'], 'installing', null]);
});

test('"Update now": every answer of Android, and none at all', async () => {
  for (const [result, words] of [['cancelled', null], ['blocked', 'blocked'], ['space', 'space'], ['refused', 'refused']]) {
    const p = await ready();
    await p.u.install();
    p.u.heard({ state: 'install', result: 'asking' });
    assert.equal(p.u.get().stage, 'installing');
    p.u.heard({ state: 'install', result });
    assert.deepEqual([p.u.get().stage, p.u.get().problem], ['ready', words]);
    await p.u.install();
    p.took();
    p.timers[0](); // the clock of the first one
    assert.equal(p.u.get().stage, 'installing');
    p.timers[1](); // no word at all: the button comes back, and Android is left alone
    assert.deepEqual([p.took(), p.u.get().stage, p.u.get().problem], [[], 'ready', null]);
    p.u.heard({ state: 'install', result: 'refused' });
    assert.equal(p.u.get().problem, 'refused', 'late, but said');
  }
  const p = await ready({ installFails: 'E_UPDATE_SIGNER' });
  p.files.delete(SHA);
  await p.u.install();
  assert.deepEqual([p.u.get().stage, p.u.get().problem], ['found', 'notOurs']);
});

test('Android’s question may stay open for as long as the person reads', async () => {
  const p = await ready();
  await p.u.install();
  p.u.heard({ state: 'install', result: 'asking' });
  await p.u.hidden();
  p.timers[0](); // it fires when they come back
  assert.deepEqual([p.took(), p.u.get().stage], [['install'], 'installing']);
  p.u.shown();
  assert.equal(p.u.get().stage, 'installing');
  p.timers[1](); // back, and still no answer after minutes
  assert.deepEqual([p.took(), p.u.get().stage], [[], 'ready']);
});

test('allowed a little later: the button is "Update now" again. From the switch "Install by itself" nothing goes on', async () => {
  const p = await ready();
  p.me.allowed = false;
  await p.u.install();
  p.u.openSetting();
  p.u.shown();
  assert.equal(saidOf(p).action, 'setting');
  p.me.allowed = true;
  p.u.shown();
  assert.deepEqual([p.took(), saidOf(p).action, p.u.get().allowed], [['setting'], 'install', true]);

  const q = await ready();
  q.me.allowed = false;
  q.u.shown();
  assert.deepEqual([q.u.get().allowed, q.u.get().canAlone], [false, true]);
  q.u.openSetting();
  q.me.allowed = true;
  q.u.shown();
  await settle();
  assert.deepEqual([q.took(), q.u.get().stage], [['setting'], 'ready']);
  const old = phone();
  old.me.sdk = 30;
  await old.start();
  assert.equal(old.u.get().canAlone, false, 'Android 11: the switch isn’t there');
});

test('the first time: Android’s setting, and it goes on when they come back, also when Android stopped the app', async () => {
  for (const stopped of [false, true]) {
    const p = await ready();
    p.me.allowed = false;
    await p.u.install();
    assert.deepEqual([p.took(), saidOf(p).action, saidOf(p).line], [[], 'setting', UPDATES.state.setting]);
    p.u.openSetting();
    p.u.setQuiet(true);
    assert.deepEqual(p.took(), ['setting']);
    p.me.allowed = true;
    if (stopped) await p.start();
    else p.u.shown();
    await settle();
    assert.deepEqual(p.took(), ['install']);
    p.u.heard({ state: 'install', result: 'cancelled' });
    p.u.shown();
    await settle();
    assert.deepEqual(p.took(), [], 'once');
  }
  const p = await ready();
  p.me.allowed = false;
  await p.u.install();
  p.u.openSetting();
  p.u.shown(); // came back without switching it on
  p.me.allowed = true;
  p.u.shown();
  await settle();
  assert.deepEqual(p.took(), ['setting'], 'then the button must be pressed again');
  p.u.openSetting();
  p.now += R.GO_ON_MS;
  p.u.shown();
  await settle();
  assert.deepEqual(p.took(), ['setting'], 'too long ago');
  p.noPage = true;
  p.u.openSetting();
  assert.equal(p.u.get().problem, 'noSetting');
});

test('"Install by itself": off it never happens; on, only when put away with nothing running and no question to expect', async () => {
  const away = async (set) => {
    const p = await ready();
    p.wants = { look: true, install: true };
    set(p);
    await p.u.hidden();
    return p.took();
  };
  assert.deepEqual(await away(() => {}), ['arm']);
  assert.deepEqual(await away((p) => { p.wants.install = false; }), []);
  assert.deepEqual(await away((p) => { p.busy = true; }), []);
  assert.deepEqual(await away((p) => { p.paused = true; }), []);
  assert.deepEqual(await away((p) => { p.stored = false; }), []);
  assert.deepEqual(await away((p) => { p.me.quiet = false; }), []);
  assert.deepEqual(await away((p) => { p.me.modelDownload = true; }), []);
  assert.deepEqual(await away((p) => p.u.setRunning(true)), []);
  assert.deepEqual(await away((p) => p.u.setQuiet(false)), [], 'a panel is open: words that were typed there would be lost');
  const p = await ready();
  p.wants = { look: true, install: true };
  void p.u.hidden();
  p.u.setQuiet(false); // App lock covers the pages after that
  await settle();
  assert.deepEqual(p.took(), ['arm']);
  p.u.shown();
  p.u.setQuiet(true);
  const going = p.u.hidden();
  p.u.shown();
  await going;
  assert.deepEqual(p.took(), [], 'back before everything was stored');
});

test('after an update: said until it was seen, with its notes; never on the first start', async () => {
  const p = await ready();
  assert.equal(p.u.get().news, null);
  p.me = { ...p.me, versionCode: 21, versionName: '2.1.0' };
  p.web = null;
  await p.start();
  assert.deepEqual(p.u.get().news, { versionName: '2.1.0', notes: ['Faster', 'Calmer'] });
  assert.deepEqual([p.u.get().offer, p.files.size], [null, 0], 'the file is no longer needed');
  await p.start();
  assert.ok(p.u.get().news, 'not seen yet');
  assert.deepEqual([p.u.newsShown(), p.u.newsShown()], [true, false], 'by the line or by the message, not by both');
  assert.ok(p.u.get().news, 'it stays until it is closed');
  p.u.newsClosed();
  assert.equal(p.u.get().news, null);
  await p.start();
  assert.equal(p.u.get().news, null);
});

test('the line can be put away for this version, and comes back for the next', async () => {
  const p = await ready();
  p.u.putAway();
  assert.equal(p.u.get().line, false);
  await p.start();
  assert.deepEqual([p.u.get().stage, p.u.get().line], ['ready', false]);
  p.web = json({ versionCode: 22, versionName: '2.2.0', sha256: 'b'.repeat(64) });
  await p.u.look();
  await settle();
  await p.finish();
  assert.equal(p.u.get().line, true);
});

test('Android emptied the cache: it is downloaded again', async () => {
  const p = await ready();
  p.files.clear();
  p.u.shown();
  await settle();
  assert.deepEqual([p.took(), p.u.get().stage], [['download'], 'downloading']);
});

test('the test app, a build without a certificate, and one without the native part do nothing', async () => {
  for (const kind of ['test', 'notSetUp']) {
    const p = phone();
    p.me.kind = kind;
    p.wants = { look: true, install: true };
    await p.start();
    p.u.shown();
    await p.u.look();
    await p.u.download(true);
    await p.u.install();
    p.u.openSetting();
    await p.u.hidden();
    assert.deepEqual([p.took(), p.pref, saidOf(p).action, saidOf(p).line], [[], null, null, UPDATES.state[kind]]);
  }
  assert.equal(UPDATES.state.test, 'Test version, no updates');
  const u = createUpdater({ native: null, read: () => null, write: assert.fail, wants: () => ({ look: true, install: true }) });
  u.start();
  u.setQuiet(true);
  u.shown();
  await u.look();
  assert.equal(u.get().kind, 'none');
});

test('a backup or an export counts as running until it ends, also when it fails', async () => {
  let end;
  const job = work.during(() => new Promise((_, no) => { end = no; }));
  assert.equal(work.runs(), true);
  end(new Error('x'));
  await assert.rejects(job);
  assert.equal(work.runs(), false);
  const jobs = text('src/r3/panels/settings/jobs.ts');
  assert.equal((jobs.match(/work\.during\(/g) ?? []).length, 4, 'backup, bringing back, export, delete');
});

// ---- the native side ----

test('Kotlin: the same addresses and limits as here, https only, and no name of the phone', () => {
  const inKotlin = JSON.parse(`"${kotlin.match(/APK_ADDRESS =\s+Regex\("([^"]+)"\)/)[1]}"`);
  assert.equal(inKotlin, R.APK_ADDRESS.source.slice(1, -1).replaceAll('\\/', '/'));
  assert.equal(Number(kotlin.match(/APK_MAX = ([\d_]+)L/)[1].replaceAll('_', '')), R.APK_MAX);
  assert.match(kotlin, /HOSTS = setOf\("github\.com", "objects\.githubusercontent\.com", "release-assets\.githubusercontent\.com"\)/);
  assert.match(kotlin, /NEWS = "https:\/\/github\.com\/Pavankumar07s\/glintguard\/releases\/latest\/download\/update\.json"/);
  assert.match(kotlin, /private const val UA = "GlintGuard"/);
  assert.equal((kotlin.match(/openConnection\(\)/g) ?? []).length, 1, 'one door to the internet');
  assert.doesNotMatch(kotlin, /api\.github|Authorization|Cookie|Build\.MODEL|ANDROID_ID|"http:/);
});

test('Kotlin: the certificate is a real one or the placeholder, stands in one place, and is compared with who signed it now', () => {
  const pins = [...kotlin.matchAll(/RELEASE_CERT = "([^"]*)"/g)].map((m) => m[1]);
  assert.equal(pins.length, 1);
  assert.ok(pins[0] === 'RELEASE-CERTIFICATE-NOT-SET' || /^[0-9a-f]{64}$/.test(pins[0]));
  assert.ok(!pins[0].startsWith('fac61745'), 'the public React Native debug key: anyone can sign with it');
  assert.match(kotlin, /!HEX\.matches\(RELEASE_CERT\) -> "notSetUp"/);
  assert.match(kotlin, /apkContentsSigners\?\.singleOrNull\(\)/);
  assert.doesNotMatch(kotlin.replace(/\/\/.*|\/?\*.*/g, ''), /signingCertificateHistory|info\.signatures/);
  // The checks come before the bytes are handed over, and the bytes are counted again before the commit
  const install = kotlin.slice(kotlin.indexOf('internal suspend fun install('));
  const at = ['inspect(ctx, f, o)', 'createSession', 'openWrite', 'sha != o.sha256', 's.commit('].map((x) => install.indexOf(x));
  assert.ok(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1])), at.join());
});

test('Kotlin: every error code has words', () => {
  const codes = new Set([...kotlin.matchAll(/"(E_UPDATE_\w+)"/g)].map((m) => m[1]));
  assert.ok(codes.size > 10);
  const silent = new Set(['E_UPDATE_STOPPED', 'E_UPDATE_WIFI', 'E_UPDATE_BUSY']);
  for (const c of codes) {
    if (silent.has(c)) assert.equal(R.problemOf(c), null, c);
    else assert.ok(UPDATES.problem[R.problemOf(c)], c);
  }
  for (const r of ['blocked', 'space', 'refused']) assert.ok(kotlin.includes(`"${r}"`) && UPDATES.problem[r]);
});

test('the native part is registered, its functions are typed, and nothing of it is open to other apps', () => {
  const module = text('modules/glint/android/src/main/java/expo/modules/glint/UpdateModule.kt');
  assert.ok(JSON.parse(text('modules/glint/expo-module.config.json')).android.modules.includes('expo.modules.glint.UpdateModule'));
  const native = [...module.matchAll(/Function\("(\w+)"\)/g)].map((m) => m[1]).sort();
  const types = text('modules/glint/src/Update.ts');
  assert.deepEqual([...types.slice(types.indexOf('declare class')).matchAll(/^ {2}(\w+)\(/gm)].map((m) => m[1]).sort(), native);
  const manifest = text('modules/glint/android/src/main/AndroidManifest.xml');
  for (const p of ['REQUEST_INSTALL_PACKAGES', 'UPDATE_PACKAGES_WITHOUT_USER_ACTION']) assert.ok(manifest.includes(`<uses-permission android:name="android.permission.${p}"/>`));
  assert.match(manifest, /UpdateReceiver" android:exported="false"/);
  assert.match(manifest, /UpdateJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE"/);
});

test('Kotlin: no network is not mobile data, and only Android or a new try ends an install', () => {
  assert.match(kotlin, /wifiOnly && connected\(ctx\) && metered\(ctx\)/);
  assert.match(kotlin, /private fun giveUp\(/);
});

test('pages: a panel is not quiet, a safety panel stops a download, and a room that waits for its distances counts as running', () => {
  assert.match(text('src/r3/shell/PanelScreen.tsx'), /SERIOUS_PANELS\.has\(over\) \? 'serious' : nav\.atBase \|\| over === 'updates' \? 'quiet' : 'panel'/);
  const index = text('src/r3/update/index.ts');
  assert.match(index, /setRunning\(pathRuns \|\| \[\.\.\.pages\.values\(\)\]\.includes\('serious'\)\)/);
  assert.match(index, /busy: .*roomWaits\(\)/);
  for (const e of ['onAiDownload', 'onDepthDownload']) assert.ok(index.includes(`addListener('${e}', model)`), e);
});

test('release.sh: the search for the certificate reads to the end, and the repository is known by its real path', () => {
  const sh = text('tools/release.sh').replace(/^\s*#.*$/gm, '');
  assert.doesNotMatch(sh, /\| *grep -\w*q/, 'with pipefail that says "missing" although it is there');
  assert.match(sh, /REPO=\$\(cd [^\n]*pwd -P\)/);
});

test('release.sh: the old key keeps the two rights an update over the old versions needs, and no other', () => {
  const sh = text('tools/release.sh').replace(/^\s*#.*$/gm, '');
  // Without "permission" Android refuses it: INSTALL_FAILED_DUPLICATE_PERMISSION (A52s, 29 Dec)
  assert.match(sh, /--set-installed-data true --set-shared-uid false --set-permission true --set-rollback false --set-auth false/);
  assert.match(sh, /for r in 'installed data' permission; do \[ "\$\(rights "\$r"\)" = true \]/);
  assert.match(sh, /for r in rollback 'shared UID' auth; do \[ "\$\(rights "\$r"\)" = false \]/);
});

test('the promise about going online says what is done, in the app and in the README', () => {
  const online = PRIVACY.list.find((x) => x.title === 'When it goes online.').text;
  for (const s of [online, text('README.md').split('## Privacy')[1].split('\n## ')[0].replace(/\s+/g, ' ')]) {
    assert.match(s, /[Oo]nce a day/);
    assert.match(s, /GitHub/);
    assert.match(s, /internet address/);
    assert.match(s, /switch (that|it) off/);
    assert.doesNotMatch(s, /only to download the AI/i);
  }
  assert.match(UPDATES.auto.sub, /Once a day/);
});

test('words: every state has a line, and at the longest nothing is cut in half', () => {
  const offer = read(json()).offer;
  const base = { kind: 'release', versionName: '2.0.0', offer: null, bytes: 0, problem: null, needsSetting: false, allowed: true, canAlone: true, tooNew: false, answered: null, news: null, line: false };
  for (const stage of ['idle', 'looking', 'found', 'downloading', 'checking', 'ready', 'installing']) {
    for (const problem of [null, ...Object.keys(UPDATES.problem)]) {
      for (const needsSetting of [false, true]) {
        const v = R.updateView({ ...base, stage, problem, needsSetting, bytes: 1e6, offer: stage === 'idle' ? null : offer }, 0);
        assert.ok(v.line && !/undefined|NaN/.test(`${v.line} ${v.short ?? ''} ${v.button}`), stage);
        assert.equal(v.action === null, v.button === '');
        assert.ok((v.short ?? '').length <= 20, v.short);
      }
    }
  }
});
