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
