// What has to stay true, whoever changes the app: an empty result is never good news, a report says what it is, no number without
// a source, what was understood is asked again when its words change, the Wi-Fi check sends no name of an app or a product, and the licences belong to what is inside. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Copy from '../src/r3/data/copy.ts';
import * as Device from '../src/r3/data/copyDevice.ts';
import * as Legal from '../src/r3/data/copyLegal.ts';
import * as Settings from '../src/r3/data/copySettings.ts';
import { exportEntries } from '../src/r3/data/exportFiles.ts';
import { reportOfPlace } from '../src/r3/data/report.ts';
import * as V from '../src/r3/data/verdict.ts';
import { beforeLight, beforeWifi } from '../src/r3/scan/gate.ts';
import * as L from '../src/r3/screens/lists.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const files = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${dir}/${f.name}`) : [`${dir}/${f.name}`]));
const KT = 'modules/glint/android/src/main/java/expo/modules/glint';
/** Without what only a reader of the code sees. */
const bare = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const strings = (x) => {
  if (typeof x === 'string') return [x];
  if (x instanceof Set || x instanceof Map) return [];
  if (x && typeof x === 'object') return Object.values(x).flatMap(strings);
  return [];
};
/** the lists of changed sentences name the old ones too */
const wordsOf = (module) => Object.entries(module).filter(([k]) => !/^REWORDED/.test(k)).flatMap(([, v]) => strings(v));
const ALL = [Copy, Settings, Device, Legal].flatMap(wordsOf);

// ---- nothing found ----

test('an empty result is grey and never good news', () => {
  for (const s of ALL) assert.doesNotMatch(s, /good sign|all clear|room is clean|no cameras? (here|in this room)|nothing to worry|you can relax|well done|looks? good|all good|all (is )?well|(room|place|it|everything) is (fine|clean|ok)/i);
  const safe = ALL.filter((s) => /\bsafe(ly|ty)?\b/i.test(s));
  assert.deepEqual(safe.sort(), [Copy.SAFE.title, Copy.SAFE.yes].sort(), '"safe" is only a question about the person');
  assert.match(Copy.RESULT.nothingText, /doesn’t mean there is no camera.*by hand/s);
  assert.match(Copy.STATUS.nothingNote, /doesn’t mean there is no camera/);
  assert.ok(V.foundNothing('nothing') && V.foundNothing('green') && !V.foundNothing('amber') && !V.foundNothing('orange') && !V.foundNothing('grey'));
  assert.equal(L.badgeOf('nothing', false), 'nothing');
});

test('no colour, sign or word near it says that it is fine', () => {
  const tone = /TONE[^=]*=\s*\{([^}]*)\}/.exec(bare(read('src/r3/screens/common.tsx')))[1];
  for (const key of ['nothing', 'green']) assert.match(tone, new RegExp(`${key}: K\\.text2`), key);
  assert.doesNotMatch(tone, /K\.(green|mint)/);
  const states = bare(read('src/r3/parts/Marker.tsx'));
  for (const key of ['nothing', 'fine']) assert.doesNotMatch(new RegExp(`\\n\\s*${key}: \\{([^}]*)\\}`).exec(states)[1], /K\.(green|mint)\b/, key);
  for (const f of ['src/r3/data/verdict.ts', 'src/r3/data/records.ts', 'src/r3/data/report.ts', 'src/r3/screens/lists.ts']) assert.doesNotMatch(bare(read(f)), /tone: 'green'/, f);
  const dark = bare(read('src/r3/screens/camera/DarkMode.tsx'));
  assert.match(dark, /a\.kind === 'nothing' \? K\.text2/);
  assert.doesNotMatch(dark, /'nothing' \? K\.(mint|green)/);
  // The last words of a scan stand over its result: no tick, or "Nothing found" has a green one above it
  assert.match(bare(read('src/r3/screens/CameraScreen.tsx')), /text === SCAN\.roundDone \|\| text === BUILDING\.without\) message\.show\(\{ text \}\);/);
  // Android's own drawings: widgets, notification, PDF, the marks in the room
  const native = files('modules/glint/android/src/main').filter((f) => /\.(kt|xml)$/.test(f));
  for (const f of native) assert.doesNotMatch(bare(read(f)), /good sign|room is safe|all clear/i, f);
  assert.match(read(`${KT}/RoomMarks.kt`), /Look\.FINE\.ordinal\) \{ disc\(c, \d+f, GREY/);
});

// ---- the message and the report ----

test('a mark is not reported as a fact, in any language', () => {
  const thinks = { English: /^I think there is/, 'Português': /^Acho que há/, 'हिन्दी': /^मुझे लगता है/, 'Español': /^Creo que hay/, 'Français': /^Je crois qu’il y a/ };
  assert.deepEqual(Copy.MESSAGES.map((m) => m.language).sort(), Object.keys(thinks).sort());
  for (const m of Copy.MESSAGES) assert.match(m.text, thinks[m.language], m.language);
  assert.match(read('src/r3/data/copy.ts'), /TO BE CHECKED BY A NATIVE SPEAKER/);
  for (const t of [Copy.REPORT.possible, Copy.REPORT.unsure]) assert.match(t, /not confirmed$/);
  assert.match(Copy.REPORT.who.text, /police/);
  // The line on top, on the page and in the PDF
  assert.match(bare(read('src/r3/report/ReportPage.tsx')), /\{view\.note\}<\/Txt>/);
  const pdf = bare(read(`${KT}/ReportPdf.kt`));
  assert.match(pdf, /note = text\(o, "note"\)/);
  assert.match(pdf, /block\(layout\(s\.note,/);
  // The question before it is sent, also before a single photo
  assert.match(bare(read('src/r3/screens/ReportScreen.tsx')), /onPress=\{asked \? send : \(\) => nav\.open\('who'\)\}/);
  assert.match(bare(read('src/r3/screens/photos/PhotosScreen.tsx')), /onShare=\{\(x\) => \(asked \? void share\(x\) : setAsking\(x\)\)\}/);
});

test('files that others read give what the guest says, not a fact', () => {
  const zone = { id: 'Asia/Kolkata', offsetMin: 330 };
  const find = (id, roomId, verdict, userVerdict) => ({ id, roomId, label: id, at: 1e12, zone, verdict, userVerdict, decidedAt: userVerdict === 'none' ? null : 1e12, firstSeenScanId: null, spotKey: null });
  const room = (id) => ({ id, kind: 'bedroom', name: id, floor: '', unit: '', pictureId: null, order: 0 });
  const seen = (findId, source, band) => ({ id: `o-${findId}`, findId, scanId: null, source, band, at: 1e12, score: 0.9, windows: null });
  const rec = {
    place: { id: 'p', name: 'Sea View', unit: '', note: '', type: 'hotel' }, rooms: ['One', 'Two', 'Three'].map(room), scans: [], photos: [], checks: [], reports: [],
    finds: [find('Clock', 'One', 'likely', 'confirmed'), find('Lamp', 'Two', 'likely', 'none'), find('Vent', 'Three', 'unsure', 'none'), find('Box', 'Three', 'unsure', 'none')],
    observations: [seen('Clock', 'object', 'look_closer'), seen('Lamp', 'object', 'look_closer'), seen('Vent', 'room', 'uncertain'), seen('Box', 'dark', 'none')], cases: [],
  };
  const pdf = JSON.stringify(reportOfPlace(rec));
  const [{ text }] = exportEntries([rec]);
  for (const s of [pdf, text]) assert.doesNotMatch(s, /camera confirmed|confirmed camera|likely a camera/i);
  assert.match(pdf, /"One","Marked as a camera by the guest"/);
  for (const line of ['Result: Marked as a camera by the guest', 'Clock: Marked as a camera by the guest', 'Lamp: Possible hidden camera, not confirmed', 'Vent: Something that shone back, not confirmed', 'Box: Something that glowed in the dark, not confirmed']) assert.ok(text.includes(`${line}\n`), `${line}\n${text}`);
  assert.ok(text.startsWith(Copy.REPORT.about));
  assert.match(text, /does not show that there is no camera.*can miss.*by hand/);
});

// ---- numbers ----

test('every number to call has its source and date, and 1091 is gone', () => {
  for (const f of [...files('src'), ...files('modules/glint/src'), ...files('modules/glint/android/src/main')].filter((x) => /\.(tsx?|kt|xml)$/.test(x))) {
    assert.doesNotMatch(bare(read(f)), /\b1091\b/, f);
  }
  const india = Copy.COUNTRIES.find((c) => c.code === 'IN');
  assert.deepEqual([india.number, india.helpline], ['112', '181']);
  const code = read('src/r3/data/copy.ts');
  const at = code.indexOf('export const COUNTRIES');
  const list = code.slice(at, code.indexOf('\n];', at));
  for (const c of Copy.COUNTRIES) {
    const from = list.indexOf(`code: '${c.code}'`);
    assert.ok(from > 0, c.code);
    const above = list.slice(0, list.lastIndexOf('\n', from)).split('\n');
    const notes = above.slice(above.findLastIndex((l) => !/^\s*\/\//.test(l)) + 1).join(' ');
    assert.match(notes, /https:\/\/\S+\.\w/, `${c.code}: write the official page beside it`);
  }
  assert.match(code.slice(Math.max(0, at - 1200), at + list.length), /December 2026/);
});

// ---- what was understood ----

/** Changed the words? Then raise the version, so that everybody reads them again, and put the new pair here. */
const UNDERSTOOD = [[Legal.SAFETY, 1, '12699f7f3a96'], [Legal.WIFI_ASK, 1, '02672cc0c349']];
const print = ({ version, ...words }) => createHash('sha256').update(JSON.stringify(words)).digest('hex').slice(0, 12);

test('changed words are shown again', () => {
  for (const [text, ...pair] of UNDERSTOOD) assert.deepEqual([text.version, print(text)], pair, text.title);
  for (const mode of ['room', 'object', 'twoLight']) {
    for (const read of [0, Legal.SAFETY.version - 1, NaN]) {
      assert.equal(beforeLight({ mode, read, putOff: false }), 'card', `${mode} ${read}`);
      assert.equal(beforeLight({ mode, read, putOff: true }), 'ask', `${mode} ${read}: closing the card is no "I understand"`);
    }
    for (const putOff of [true, false]) assert.equal(beforeLight({ mode, read: Legal.SAFETY.version, putOff }), 'start', mode);
  }
  for (const mode of ['dark', 'wifi']) assert.equal(beforeLight({ mode, read: 0, putOff: false }), 'start', `${mode} uses no light`);
  assert.deepEqual([0, Legal.WIFI_ASK.version - 1, NaN, Legal.WIFI_ASK.version, Legal.WIFI_ASK.version + 1].map(beforeWifi), ['ask', 'ask', 'ask', 'start', 'start']);
  const kept = bare(read('src/lib/settings.ts'));
  assert.match(kept, /safetyRead: 0,/);
  assert.match(kept, /safetyRead: state\.safetyRead, wifiRead: state\.wifiRead/, '"Delete everything" doesn’t ask twice');
});

/** `parts` one after the other in the code */
const inOrder = (code, parts, about) => {
  let at = 0;
  for (const p of parts) {
    const i = code.indexOf(p, at);
    assert.ok(i >= 0, `${about}: ${p}`);
    at = i + p.length;
  }
};

test('no light, no question about the camera and no scan before the card is understood', () => {
  const camera = bare(read('src/r3/screens/CameraScreen.tsx'));
  assert.match(camera, /const gate = beforeLight\(\{ mode, read: st\.safetyRead, putOff \}\);\n\s*const warning = gate === 'card';/);
  inOrder(camera, ['const press = () => {', "if (gate !== 'start') return setPutOff(false);", 'closeUp.start()', 'room.start('], 'the scan button');
  assert.equal(camera.match(/closeUp\.start\(|room\.start\(/g).length, 2, 'no other way to start');
  assert.match(camera, /status === 'ask' && inFront && !warning/);
  assert.match(camera, /previewTorch=\{st\.previewTorch && gate === 'start'/);
  assert.match(camera, /const torch = gate === 'start' &&/);
  // Only "I understand" is an answer: closing and "Look without the light" store nothing
  assert.equal(camera.match(/safetyRead: SAFETY\.version/g).length, 1);
  assert.match(camera, /<Panel open=\{warning\}[^>]*onClose=\{warning \? \(\) => setPutOff\(true\)/);
  assert.match(camera, /<SafetyPanel onYes=\{\(\) => settings\.set\(\{ safetyRead: SAFETY\.version \}\)\} onNoLight=\{byEye\} onClose=\{\(\) => setPutOff\(true\)\}/);
  assert.match(camera, /const byEye = \(\) => router\.dismissTo\(links\.hand\(\{ [^}]*eye: '1' \}\)\)/);
  assert.match(bare(read('src/r3/screens/HandScreen.tsx')), /const byEye = off \|\| p\.eye === '1';/);
  // TalkBack: nothing behind the card can be reached
  assert.match(camera, /collapsable=\{false\}[^>]*importantForAccessibility=\{warning \? 'no-hide-descendants' : 'auto'\}/);
  assert.match(read('src/r3/screens/camera/SafetyPanel.tsx'), /announceForAccessibility\(SAFETY\.title\)/);

  const two = bare(read('src/r3/screens/tests/TwoLightScreen.tsx'));
  inOrder(two, ['const start = async', "beforeLight({ mode: 'twoLight'", "!== 'start') return setStep('card')", 'startTwoLight('], 'the two-light test');
  assert.equal(two.match(/startTwoLight\(/g).length, 1);

  // The pages of Round 2 that do the same without asking
  for (const f of ['scan', 'room', 'wifi', 'twolight', 'intro']) assert.match(bare(read(`src/app/${f}.tsx`)), /^export default instead\(\w+, links\./m, f);
  assert.match(bare(read('src/r3/shell/instead.tsx')), /return round3 \? <Redirect href=\{href\} \/> : <Old \/>;/);
});

test('nothing is sent over the Wi-Fi before the question has its yes', () => {
  const wifi = bare(read('src/r3/screens/camera/WifiMode.tsx'));
  inOrder(wifi, ['const start = async', "if (beforeWifi(settings.get().wifiRead) === 'ask') return setAsking(true);", 'permission.ask()', 'wifi.start()'], 'the check');
  assert.equal(wifi.match(/wifi\.start\(/g).length, 1);
  assert.equal(wifi.match(/wifiRead: WIFI_ASK\.version/g).length, 1);
  assert.match(wifi, /const notNow = \(\) => setAsking\(false\);/);
  assert.match(wifi, /importantForAccessibility=\{asking \? 'no-hide-descendants' : 'auto'\}/);
});

test('the blinking light is said as fast as it is', () => {
  const camera = read(`${KT}/GlintCamera.kt`);
  const run = Number(/val runLength: Int = (\d+)/.exec(camera)[1]);
  assert.match(camera, /CONTROL_AE_TARGET_FPS_RANGE, Range\(30, 30\)/);
  assert.equal(Math.round(30 / (2 * run)), 4);
  for (const f of files('src/r3')) if (/\.tsx?$/.test(f)) assert.doesNotMatch(bare(read(f)), /runLength/, `${f}: another rate than the card says`);
  for (const s of [SAID(Legal.SAFETY.points), SAID(Legal.LIGHT.more), SAID(Legal.TERMS_PAGE)]) assert.match(s, /about 4 times a second/i);
  assert.match(SAID(Legal.SAFETY.points), /seizures.*Don’t look into the torch/s);
});
const SAID = (list) => list.map((p) => p.text).join(' ');

test('the card is short', () => {
  const { points, title, yes, noLight } = Legal.SAFETY;
  assert.ok(points.length <= 5);
  assert.ok([title, yes, noLight, ...strings(points)].join(' ').split(/\s+/).length <= 110);
  assert.ok(Legal.WIFI_ASK.text.split(/\s+/).length <= 50);
});

// ---- Wi-Fi ----

test('the Wi-Fi check names neither this app nor another product', () => {
  const kt = read(`${KT}/NetScanner.kt`);
  assert.equal(/private const val AGENT = "([^"]+)"/.exec(kt)[1], 'local-network-check');
  assert.deepEqual([...kt.matchAll(/User-Agent(?:: |", )([^\\)]+)/g)].map((m) => m[1]), ['$AGENT', '$AGENT', 'AGENT']);
  // The name of the lock stays inside Android: nothing on the network sees it
  for (const s of bare(kt).replace(/createMulticastLock\("\w+"\)/, '').match(/"(?:[^"\\]|\\.)*"/g)) assert.doesNotMatch(s, /glint\s?guard|mozilla|chrome|okhttp/i);
});

// ---- privacy, terms, licences ----

test('privacy and terms: plain, nothing left open on the page, and nobody is told that nobody is liable', () => {
  const all = strings([Legal.PRIVACY_PAGE, Legal.TERMS_PAGE]);
  for (const s of all) assert.doesNotMatch(s, /\[|\]|TODO|draft|liab|warrant|at your own risk/i);
  if (!Legal.CONTACT) {
    for (const s of all) assert.doesNotMatch(s, /@|write to us/i, 'no address is decided');
    assert.match(bare(read('src/r3/panels/settings/SettingsPanel.tsx')), /CONTACT \?|CONTACT &&|CONTACT !== ''/);
  } else assert.match(Legal.CONTACT, /^\S+@\S+\.\S+$/);
});

test('the licences are of what is inside, and are read only when the page is opened', () => {
  const { texts, docs, parts } = JSON.parse(read('src/r3/data/licences.generated.json'));
  const has = (name) => parts.some((p) => p.name === name);
  const inApp = Object.keys(JSON.parse(read('package.json')).dependencies).filter((n) => n !== 'expo-build-properties');
  for (const name of inApp) assert.ok(has(name), `${name}: run tools/licences.mjs after a release build`);
  for (const [, group, name, version] of read('modules/glint/android/build.gradle').matchAll(/^\s*implementation ['"]([\w.-]+):([\w.-]+):([\w.-]+)['"]/gm)) {
    const said = texts.some((t) => t.split('\n').includes(`${group}:${name} ${version}`)) || (group.startsWith('com.google.ai.edge.') && parts.some((p) => p.group === 'litert' && p.version === version));
    assert.ok(said, `${group}:${name}:${version}: run tools/licences.mjs after a release build`);
  }
  const models = parts.filter((p) => p.group === 'models').map((p) => p.name).join();
  for (const [, name] of bare(read(`${KT}/ModelCatalog.kt`)).matchAll(/\bname = "([^"]+)"/g)) assert.ok(models.includes(name), name);
  assert.match(models, /Depth Anything 3 Small/);
  for (const p of parts) {
    assert.ok(p.name && Legal.LICENCES.groups[p.group] && p.docs.length > 0, p.name);
    for (const d of p.docs) assert.ok(docs[d].length > 0 && docs[d].every((t) => texts[t]), p.name);
  }
  assert.ok(Math.max(...texts.map((t) => t.length)) < 6000, 'no text so long that the list stutters');
  const users = files('src').filter((f) => /\.tsx?$/.test(f) && read(f).includes('licences.generated'));
  assert.deepEqual(users, ['src/r3/data/licences.ts']);
  assert.doesNotMatch(bare(read(users[0])), /^import .*generated/m);
});
