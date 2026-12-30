// The seams of modules/glint that no compiler checks together: every native function has a type and the other way round, events
// are declared, and what the manifest and Kotlin name exists as a class or resource. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../modules/glint/', import.meta.url));
const main = join(root, 'android/src/main');
const kotlin = join(main, 'java/expo/modules/glint');
const read = (...p) => readFileSync(join(...p), 'utf8');
const files = Object.fromEntries(readdirSync(kotlin).filter((f) => f.endsWith('.kt')).map((f) => [f, read(kotlin, f)]));
const module = files['GlintModule.kt'];
const manifest = read(main, 'AndroidManifest.xml');
const types = read(root, 'src/Glint.types.ts');
const interfaceTs = read(root, 'src/GlintModule.ts');
const all = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
const sorted = (x) => [...new Set(x)].sort();

test('every native function is in GlintModule.ts, and nothing there is missing in Kotlin', () => {
  const definition = module.slice(module.indexOf('override fun definition()'));
  const beforeViews = definition.slice(0, definition.indexOf('View(GlintView::class)'));
  const native = all(beforeViews, /(?:Async)?Function\("(\w+)"\)/g);
  const typed = all(interfaceTs.slice(interfaceTs.indexOf('declare class')), /^ {2}(\w+)\(/gm);
  assert.deepEqual(sorted(typed), sorted(native));
});

test('every event is declared on both sides', () => {
  const declared = all(module.slice(module.indexOf('Events('), module.indexOf('RegisterActivityContracts')), /"(on\w+)"/g);
  const typed = all(types.slice(types.indexOf('GlintModuleEvents'), types.indexOf('export type NetDevice')), /^ {2}(on\w+):/gm);
  assert.deepEqual(sorted(typed), sorted(declared));
  for (const e of all(module, /sendEvent\("(on\w+)"/g)) assert.ok(declared.includes(e), e);
});

test('classes named in the manifest exist, and only the tile is open to other apps', () => {
  const code = Object.values(files).join('\n');
  const names = all(manifest, /android:name="expo\.modules\.glint\.(\w+)"/g);
  assert.ok(names.length >= 5);
  for (const n of names) assert.match(code, new RegExp(`class ${n}\\b`), n);
  const exported = manifest.split(/<(?=receiver|service|provider)/).filter((x) => /exported="true"/.test(x));
  assert.equal(exported.length, 1);
  assert.match(exported[0], /ScanTileService[\s\S]*permission="android\.permission\.BIND_QUICK_SETTINGS_TILE"/);
});

test('resources named in Kotlin, the manifest and xml exist', () => {
  const res = join(main, 'res');
  const have = new Set();
  const texts = [];
  for (const dir of readdirSync(res)) {
    const type = dir.split('-')[0];
    for (const f of readdirSync(join(res, dir))) {
      if (type !== 'values') have.add(`${type}/${f.split('.')[0]}`);
      if (!f.endsWith('.xml')) continue;
      const text = read(res, dir, f);
      texts.push(text);
      if (type === 'values') for (const m of text.matchAll(/<(string|color|dimen|bool)\s+name="(\w+)"/g)) have.add(`${m[1]}/${m[2]}`);
      for (const id of all(text, /@\+id\/(\w+)/g)) have.add(`id/${id}`);
    }
  }
  const used = [
    ...all(Object.values(files).join('\n'), /(?<![\w.])R\.(\w+\.\w+)/g).map((x) => x.replace('.', '/')),
    ...all([manifest, ...texts].join('\n'), /"@(\w+\/\w+)"/g),
  ];
  assert.ok(used.length > 30);
  for (const u of used) assert.ok(have.has(u), u);
});

test('widgets use only views that RemoteViews allows', () => {
  for (const f of ['gg_widget_place.xml', 'gg_widget_scan.xml']) {
    for (const v of all(read(main, 'res/layout', f), /<([A-Z]\w+)/g)) assert.ok(['LinearLayout', 'FrameLayout', 'TextView', 'ImageView'].includes(v), v);
  }
});

test('speech in never uses a recogniser that may go online', () => {
  assert.doesNotMatch(files['SpeechIn.kt'], /createSpeechRecognizer\(/);
  assert.match(files['SpeechIn.kt'], /createOnDeviceSpeechRecognizer\(/);
});

test('backup: the error codes of Kotlin and TypeScript are the same', () => {
  const code = files['Backup.kt'] + module;
  const native = all(code, /"(E_BACKUP_\w+)"/g);
  const typed = all(types.slice(types.indexOf('export type BackupErrorCode')), /'(E_BACKUP_\w+)'/g);
  assert.deepEqual(sorted(typed), sorted(native));
});

test('backup: the file the user chose is opened only when the locked copy is complete, and only a new one is deleted', () => {
  const code = files['Backup.kt'];
  const make = code.slice(code.indexOf('suspend fun make('), code.indexOf('private fun copy('));
  const order = ['SaveFiles.isEmpty(', 'locked.outputStream()', 'locked.inputStream()', 'stopIfCancelled()', 'copy(ctx'].map((x) => make.indexOf(x));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), order.join());
  assert.equal(all(code, /(openForWriting)\(/g).length, 1); // in copy() and nowhere else
  assert.equal(all(Object.values(files).join('\n'), /(deleteDocument)\(/g).length, 1); // in SaveFiles.discard
  for (const line of (code + files['SaveFiles.kt']).split('\n').filter((l) => /\bdiscard\(ctx, target\)/.test(l))) assert.match(line, /if \(!saved && isNew\)/);
});

test('Wi-Fi: a description is opened only on the device that answered', () => {
  const code = files['NetScanner.kt'];
  assert.equal(all(code, /(openConnection)\(/g).length, 1);
  assert.match(code, /ownPage\(it, host\.ip\)[\s\S]{0,120}openConnection\(Proxy\.NO_PROXY\)[\s\S]{0,160}instanceFollowRedirects = false/);
});

test('back: predictive back is on from Android 16 only, whatever Expo writes', async () => {
  const require = createRequire(import.meta.url);
  const { AndroidConfig } = require('expo/config-plugins');
  const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo;
  assert.equal(app.android.predictiveBackGestureEnabled, false);
  assert.ok(app.plugins.includes('./plugins/withBackEdge'));
  // As prebuild does it: the plugins of app.json are added first, then Expo's own
  let config = { name: 'x', slug: 'x', android: app.android };
  for (const add of [require('../plugins/withBackEdge.js'), AndroidConfig.PredictiveBackGesture.withPredictiveBackGesture]) config = add(config);
  const manifest = { manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' } }] } };
  const done = await config.mods.android.manifest({ ...config, modRequest: { platform: 'android', modName: 'manifest' }, modResults: manifest });
  assert.equal(done.modResults.manifest.application[0].$['android:enableOnBackInvokedCallback'], '@bool/gg_predictive_back');
  const value = (dir) => all(read(main, 'res', dir, 'gg_back.xml'), /name="gg_predictive_back">(\w+)</g)[0];
  assert.deepEqual([value('values'), value('values-v36')], ['false', 'true']);
  assert.match(files['BackEdgeModule.kt'], /SDK_INT >= 36 && activity\.applicationInfo\.targetSdkVersion >= 36/);
});

// ---------------------------------------------------------------- the 3D room (docs/ROOMVIEW.md, 5.6 to 5.8)

const roomView = files['RoomGlView.kt'];
const roomDefinition = module.split(/^ {4}(?=View\()/m).find((x) => x.startsWith('View(GlintRoomView::class)'));
/** The text of an exported type. */
const typeOf = (name) => {
  const from = types.indexOf(`export type ${name} = `);
  assert.ok(from >= 0, name);
  return types.slice(from, types.indexOf('\n};', from) + 3);
};

test('room view: props, events and functions are the same in Kotlin and TypeScript', () => {
  const props = typeOf('GlintRoomViewProps');
  const typed = all(props, /^ {2}(\w+)\??:/gm).filter((p) => p !== 'style');
  const events = all(roomDefinition.slice(roomDefinition.indexOf('Events(')).split(')')[0], /"(on\w+)"/g);
  const native = all(roomDefinition, /Prop\("(\w+)"\)/g);
  assert.deepEqual(sorted(typed.filter((p) => /^on[A-Z]/.test(p))), sorted(events));
  assert.deepEqual(sorted(typed.filter((p) => !/^on[A-Z]/.test(p))), sorted(native));
  assert.deepEqual(sorted(all(roomView, /private val (on\w+) by EventDispatcher\(\)/g)), sorted(events));
  for (const p of ['mode', 'insets', 'motion', 'selected', 'onLook', 'onTap']) assert.match(props, new RegExp(`^  ${p}\\?:`, 'm'), p); // optional
  const functions = all(roomDefinition, /AsyncFunction\("(\w+)"\)/g);
  assert.deepEqual(sorted(all(typeOf('GlintRoomViewRef'), /^ {2}(\w+): \(/gm)), sorted(functions));
});

test('room view: what it says has the keys and words of the types', () => {
  const stance = roomView.slice(roomView.indexOf('private fun stance()'), roomView.indexOf('/** How much of the free part'));
  assert.deepEqual(sorted(all(stance, /^ {6}"(\w+)" to/gm)), sorted(all(typeOf('RoomLookEvent'), /^ {2}(\w+): /gm)));
  const words = (text, from, to) => sorted(all(text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from))), /["'](\w+)["']/g));
  assert.deepEqual(words(roomView, 'private fun motionState()', '/** The first frame'), words(types, "motion: 'off'", ';'));
  assert.deepEqual(words(files['PanoBox.kt'], 'val state get()', '\n  }\n'), words(types, "sharp: 'none' |", ' }'));
  assert.deepEqual(words(files['RoomMarks.kt'], 'fun lookOf', 'else -> null'), words(types, "look?: 'likely'", ';'));
});

test('room view: the switch for sharp pictures is read natively, and the sensor is let go', () => {
  assert.match(roomView, /getSharedPreferences\("glintguard", Context\.MODE_PRIVATE\)\.getString\("room\.sharp", null\) != "off"/);
  assert.match(roomView, /val want = wantsMotion && mode == INSIDE && inView && sharp != "none" && !gone/);
  assert.match(files['RoomMotion.kt'], /TYPE_GAME_ROTATION_VECTOR/);
  assert.doesNotMatch(files['RoomMotion.kt'], /OrientationHub\.\w/);
});

test('room view: a picture of a home is never written to a file, and its words are never in the log', () => {
  for (const f of ['PanoBox.kt', 'RoomGlView.kt', 'RoomMesh.kt', 'RoomMarks.kt', 'RoomMotion.kt']) {
    assert.doesNotMatch(files[f], /FileOutputStream|cacheDir|filesDir|writeBytes|\.compress\(/, f);
    for (const line of all(files[f], /(Log\.\w\(.*)/g)) assert.doesNotMatch(line, /sourceKey|\.id\b|\.name\}/, line);
  }
});

test('room view: the marks on the picture are those of Marker.tsx', () => {
  const marks = files['RoomMarks.kt'];
  const app = fileURLToPath(new URL('../src/r3/', import.meta.url));
  const icons = read(app, 'parts/iconPaths.ts');
  const marker = read(app, 'parts/Marker.tsx');
  const tokens = read(app, 'tokens.ts');
  for (const name of ['sign-likely', 'sign-unsure', 'sign-unseen']) {
    const d = icons.match(new RegExp(`'${name}': \\{ d: '([^']+)'`))[1];
    assert.ok(marks.includes(`iconPaths ${name}: ${d} */`), `${name} has a new shape: draw it in RoomMarks.kt too`);
  }
  const sizes = marker.match(/const DISC[^{]*\{([^}]+)\}/)[1];
  for (const [state, look] of [['likely', 'LIKELY'], ['unsure', 'UNSURE'], ['fine', 'FINE']]) {
    const size = sizes.match(new RegExp(`${state}: (\\d+)`))[1];
    assert.match(marks, new RegExp(`at\\(Look\\.${look}\\.ordinal\\) \\{ disc\\(c, ${size}f`), state);
  }
  for (const [name, key] of [['ORANGE', 'orange'], ['ON_ORANGE', 'onOrange'], ['AMBER', 'amber'], ['ON_AMBER', 'onAmber'], ['GREEN', 'green'], ['GREY', 'text2']]) {
    const hex = marks.match(new RegExp(`val ${name} = 0xFF([0-9A-F]{6})`))[1];
    assert.match(tokens, new RegExp(`"${key}": "#${hex}"`), key);
  }
});

// ---- the floor lap (FloorLap.kt, docs/ROOMVIEW.md 5.11) ----

const cameraKt = files['GlintCamera.kt'];
/** the body of a function, by its indentation */
const bodyOf = (text, head) => {
  const from = text.indexOf(head);
  assert.ok(from >= 0, head);
  return text.slice(from, text.indexOf('\n  }\n', from));
};

test('floor lap: without its switch a scan ends as it always did, and nothing else can start one', () => {
  const end = bodyOf(cameraKt, 'private fun finishScan(');
  assert.match(end, /motion\.stop\(\)\n\s+val floor = if \(opts\.floor\) beginFloor\(\) else null\n\s+if \(floor == null\) startPreview\(\)\n\s+val s = scan \?: return/);
  assert.equal(all(cameraKt, /(beginFloor\(\))/g).length, 2, 'defined, and called once');
  assert.match(cameraKt, /val floor: Boolean = false/);
  assert.match(module, /@Field val floor: Boolean = false/);
  // A scan that asked for one and gets none says why, in the words of FloorWhy
  assert.match(end, /val refused = if \(opts\.floor && floor == null\) noLap else null/);
  assert.match(end, /refused != null -> mapOf\("floorWhy" to refused\)\n\s+else -> emptyMap\(\)/);
  const whys = all(/export type FloorWhy = ([^;]+);/.exec(types)[1], /'(\w+)'/g);
  const begin = cameraKt.slice(cameraKt.indexOf('private fun beginFloor('), cameraKt.indexOf('private fun floorRequest('));
  const words = [...all(begin, /-> "(\w+)"\n/g), ...all(begin, /noLap = "(\w+)"/g), ...all(end.slice(end.indexOf('val aboutFloor'), end.indexOf('listener.camProgress')), /-> "(\w+)"/g)];
  assert.deepEqual(sorted(words), sorted(whys));
  const lapTs = read(root, '../../src/r3/scan/floorLap.ts');
  assert.deepEqual([/WHOLE_BINS = (\d+)/.exec(files['FloorLap.kt'])[1], /wholeBins: (\d+)/.exec(lapTs)[1]], ['33', '33'], 'the same on both sides');
  // Whatever goes wrong while it is made: the finds of the turn are handed on, with the preview as ever
  assert.match(bodyOf(cameraKt, 'private fun beginFloor('), /catch \(e: Throwable\)[\s\S]*lap = null\n\s+mode = "scanning"[^\n]*\n\s+return null/);
  // It waits once more at the very end: for a lap that was made and never offered
  assert.match(end, /floor\?\.await\(\)[^\n]*\n\s+listener\.camComplete\(/);
  // On the export thread the camera is only asked, never touched
  const exported = end.slice(end.indexOf('exportExecutor.execute {'), end.indexOf('}.onFailure {', end.indexOf('camComplete(base +')));
  assert.doesNotMatch(exported, /endFloorNow|startPreview|setRepeatingRequest/);
});

test('floor lap: a turn that warmed the phone to severe still gets its lap, and the screen waits longer than the native side', () => {
  const lap = files['FloorLap.kt'];
  assert.match(lap, /OFFER_HEAT = PowerManager\.THERMAL_STATUS_SEVERE\n/); // 30 December: an A52s is there after one turn
  assert.match(lap, /TOO_HOT = PowerManager\.THERMAL_STATUS_CRITICAL\n/);
  assert.match(cameraKt, /heat > FloorLap\.OFFER_HEAT -> "heat"/);
  assert.match(lap, /if \(heat\(\) >= TOO_HOT\) return "heat"/);
  const ms = (text, re) => Number(re.exec(text)[1].replaceAll('_', ''));
  assert.ok(ms(read(root, '../../src/r3/scan/floorLap.ts'), /lostMs: ([\d_]+)/) > ms(lap, /ALL_MS = ([\d_]+)L/) + 5_000);
  // The answer waits for some 80 encrypted writes, and a slow lap takes 110 s. The machine gives up 150 s after the turn
  assert.ok(ms(lap, /ANSWER_MS = ([\d_]+)L/) >= 15_000);
  const all = ms(lap, /ALL_MS = ([\d_]+)L/);
  assert.ok(all >= 125_000 && all + 10_000 < ms(read(root, '../../src/r3/scan/sweepDriver.ts'), /analyse: ([\d_]+)/));
});

test('floor lap: while somebody turns, nothing is made of the turn; the depth model begins when the lap is over, however it ended', () => {
  const end = bodyOf(cameraKt, 'private fun finishScan(');
  const order = ['listener.camProgress(mapOf("roomFinds"', 'handler.post { floor.offer() }', 'if (offers) floor.await()', 'if (offers) runCatching { DepthModel.whyNot(context) }', 'sharp.startDepth(DepthModel.Job(context))', 'floor.modelBegins(whyNow)', 'withPicture(result, pic, sharp, floor, ::tell)'];
  const at = order.map((x) => end.indexOf(x));
  assert.ok(at.every((x) => x > 0), JSON.stringify(at));
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'the finds first, then the lap, then the model and the picture');
  assert.equal(all(cameraKt, /(DepthModel\.Job\()/g).length, 1, 'nothing else starts it');
  // Asked again after the lap: the phone may be too hot by then, and the room is then measured later
  assert.match(end, /else whyNot \/\/[^\n]*\n/);
  assert.match(end, /if \(whyNow == "hot"\) sharp\?\.keepForLater = true/);
  assert.match(end, /else \(whyNow \?: sharp\?\.depthWhy\)/);
  // A lap that is over lets go in the same moment, whoever ended it, and the wait has an end of its own
  const lap = files['FloorLap.kt'];
  assert.match(bodyOf(lap, '  fun end(why: String) {'), /endedAt = SystemClock\.elapsedRealtime\(\)\n\s+latch\.countDown\(\)\n\s+screen\?\.end\(\)/);
  assert.match(bodyOf(lap, '  fun await() {'), /latch\.await\(max\(0L, left\), TimeUnit\.MILLISECONDS\)/);
  // The model, the band and storing it come after the lap now: the screen's time, which begins again then, is longer
  const ms = (text, re) => Number(re.exec(text)[1].replaceAll('_', ''));
  const after = ms(files['DepthModel.kt'], /LIMIT_MS = ([\d_]+)L/) + 2 * ms(files['RoomPicture.kt'], /BAND_MS = ([\d_]+)L/) + ms(files['RoomPicture.kt'], /STORE_MS = ([\d_]+)L/);
  assert.ok(2 * after < ms(read(root, '../../src/r3/scan/sweepDriver.ts'), /analyse: ([\d_]+)/), String(after));
  assert.match(cameraKt, /s\.finish\(\{ if \(floor\?\.begun == true\) 2 \* RoomPicture\.BAND_MS else RoomPicture\.BAND_MS \}/);
});

test('floor lap: one way out, and every place that needs the camera takes it first', () => {
  const out = bodyOf(cameraKt, 'private fun endFloorNow(');
  assert.ok(out.indexOf('lap = null') < out.indexOf('startPreview()') && out.indexOf('startPreview()') < out.indexOf('l.end(why)'));
  assert.match(out, /if \(l\.number != number\) return/);
  assert.equal(all(cameraKt, /(\bl\.end\()/g).length, 1);
  for (const f of ['private fun teardown(', 'fun startScan(', 'fun finishNow(', 'fun cancelScan(', 'fun skipPicture(', 'fun dropPicture(']) assert.match(bodyOf(cameraKt, f), /endFloor(Now)?\(/, f);
});

test('floor lap: the words of both sides are the same, and what it writes is complete or not there', () => {
  const lap = files['FloorLap.kt'];
  const ends = all(types.slice(types.indexOf('export type FloorLapNews'), types.indexOf('/** A spot the sweep')).match(/end\?: ([^;]+);/)[1], /'(\w+)'/g);
  const track = bodyOf(lap, 'fun due(now: Long): String? = when {');
  const said = [...all(track.slice(0, track.indexOf('/** For JS')), /"(\w+)"/g), ...all(bodyOf(lap, 'fun due(): String? {'), /return "(\w+)"/g), ...all(cameraKt, /endFloor(?:Now)?\([\w.]+, "(\w+)"/g)];
  assert.deepEqual(sorted(said), sorted(ends));
  assert.match(types, /startFloor: \(whole: boolean\)/);
  const close = bodyOf(lap, 'private fun close(');
  assert.ok(close.indexOf('floor.part') < close.indexOf('renameTo(File(dir, "floor.json"))'));
  assert.match(close, /finally \{\n\s+dir\?\.let \{ RoomRecorder\.release\(it\.name\) \}/);
  assert.match(files['RoomRecorder.kt'], /it\.name !in busy && it\.name !in held/);
  assert.match(lap, /put\("complete", allKept\(\)\)/);
  assert.match(lap, /fun allKept\(\) = track\.complete && views\.count \{ it != null \} == track\.filled/);
});
