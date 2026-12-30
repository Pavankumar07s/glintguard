// Writes src/r3/data/licences.generated.json: the licences of what is really inside the APK, for Settings, "Open source licences".
//
//   node tools/licences.mjs [folder]
//
// Run it after a release build, whenever a dependency has changed, and build again. The folder is the one that was built in, when
// that is another working copy. It reads what the build left behind:
//   the source map of the bundle       which npm packages are in it (their licence files are in node_modules)
//   sdkDependencies.txt                which Gradle parts are in it (their licences are in the POMs of the Gradle cache)
//   the LiteRT and LiteRT-LM archives  the notices their makers put in them
// tools/licences/ has the texts that no package brings along, from the projects' own repositories (29 December 2026).
//
// A text is kept once, in paragraphs, because hundreds of parts share the same few: { texts, docs, parts }. A part has the numbers
// of its docs, a doc those of its paragraphs. Line breaks inside a paragraph are taken out, nothing else is changed.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'src/r3/data/licences.generated.json');
const built = process.argv[2] ?? root;
const MAP = join(built, 'android/app/build/generated/sourcemaps/react/release/index.android.bundle.map');
const SDK = join(built, 'android/app/build/outputs/sdk-dependencies/release/sdkDependencies.txt');
const CACHE = join(process.env.GRADLE_USER_HOME ?? join(homedir(), '.gradle'), 'caches/modules-2/files-2.1');
for (const f of [MAP, SDK, CACHE]) {
  if (!existsSync(f)) {
    console.error(`Missing: ${f}\nBuild the release once (android/gradlew assembleRelease), then run this again.`);
    process.exit(1);
  }
}

// ---- texts ----

const texts = [];
const docs = [];
const textAt = new Map();
const docAt = new Map();
const put = (list, at, key, value) => {
  if (!at.has(key)) at.set(key, list.push(value) - 1);
  return at.get(key);
};

/** Longer than this is cut at the end of a line, so that no single text on the screen is slow to lay out. */
const LONGEST = 1800;

/** Paragraphs without their line breaks. A short line ends itself: a heading, an address, a line of a list. */
const paragraphs = (raw) => raw.replace(/\r/g, '').replace(/\f/g, '\n\n').replace(/^[ \t]*#[ \t]?/gm, '').replace(/^[ \t]*[-=*]{10,}[ \t]*$/gm, '').split(/\n(?:[ \t]*\n)+/).flatMap((p) => {
  const made = [];
  let last = '';
  for (const l of p.split('\n').map((x) => x.trim()).filter(Boolean)) {
    if (made.length === 0 || made.at(-1).length + l.length > LONGEST) made.push(l);
    else made[made.length - 1] += `${last.length >= 50 ? ' ' : '\n'}${l}`;
    last = l;
  }
  return made;
}).filter((p) => /[\p{L}\d]/u.test(p));

/** The number of a text. The same words, whatever the spaces are, are the same text. */
function doc(raw) {
  const ids = paragraphs(raw).map((p) => put(texts, textAt, p.replace(/\s+/g, ' '), p));
  return put(docs, docAt, ids.join(), ids);
}

const kept = (name) => doc(readFileSync(join(root, 'tools/licences', `${name}.txt`), 'utf8'));
const APACHE = kept('apache-2.0');

/** [group, name, version, licence, docs, what else is said] */
const parts = [];
const add = (group, name, version, licence, ...ids) => parts.push({ group, name, version, licence, docs: ids });

// ---- fonts and models ----

add('fonts', 'Red Hat Display, Red Hat Text', '', 'OFL-1.1', doc(readFileSync(join(root, 'assets/r3/fonts/RedHatText-LICENSE.txt'), 'utf8')));
add('fonts', 'Geist', '', 'OFL-1.1', kept('geist'));
add('fonts', 'IBM Plex Mono', '', 'OFL-1.1', kept('plex'));
add('models', 'Depth Anything 3 Small, by ByteDance', '', 'Apache-2.0', doc('https://huggingface.co/litert-community/Depth-Anything-3-Small'), APACHE);
add('models', 'LFM2.5 350M and LFM2.5 1.2B, by Liquid AI', '', 'LFM Open License v1.0', doc('https://huggingface.co/litert-community/LFM2.5-350M\n\nhttps://huggingface.co/litert-community/LFM2.5-1.2B-Instruct'), kept('lfm'));

// ---- npm ----

const licenceOf = (dir) => {
  const names = readdirSync(dir).filter((f) => /^(licen[sc]e|notice|copying)(\.(md|txt))?$/i.test(f)).sort();
  return names.map((f) => doc(readFileSync(join(dir, f), 'utf8')));
};
const reactNative = licenceOf(join(root, 'node_modules/react-native'));
const expo = licenceOf(join(root, 'node_modules/expo'));

const sdk = [...readFileSync(SDK, 'utf8').matchAll(/maven_library \{\s*groupId: "(.*?)"\s*artifactId: "(.*?)"(?:\s*classifier: ".*?")?(?:\s*packaging: ".*?")?\s*version: "(.*?)"/g)]
  .map(([, group, name, version]) => ({ group, name, version }));

const dirs = new Set();
for (const s of JSON.parse(readFileSync(MAP, 'utf8')).sources) {
  const dir = /^\/?(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(s ?? '')?.[1];
  // A package may have moved since that build: then the one on top
  if (dir) dirs.add([dir, `node_modules/${dir.split('node_modules/').pop()}`].find((d) => existsSync(join(root, d, 'package.json'))) ?? dir);
}
// The Android halves of Expo's modules: "expo.modules.splashscreen" is expo-splash-screen
const plain = (s) => s.replace(/^expo\.modules\.|^expo-|-/g, '');
const installed = [root, join(root, 'node_modules/expo')].flatMap((d) => readdirSync(join(d, 'node_modules')).filter((n) => /^expo-/.test(n)).map((n) => ({ n, dir: join(d, 'node_modules', n) })));
for (const x of sdk.filter((l) => l.name.startsWith('expo.modules.'))) {
  const found = installed.find((i) => plain(i.n) === plain(x.name));
  if (!found) throw new Error(`No npm package for ${x.name}`);
  dirs.add(found.dir.slice(root.length));
}
const npm = new Map();
for (const dir of dirs) {
  const at = join(root, dir);
  const p = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
  let ids = licenceOf(at);
  if (ids.length === 0) {
    if (p.name.startsWith('@react-native/')) ids = reactNative;
    else if (p.name.startsWith('expo')) ids = expo;
    else if (p.name === 'standard-navigation') ids = [kept('react-navigation')];
    else throw new Error(`No licence text for ${p.name}`);
  }
  npm.set(`${p.name} ${p.version}`, { group: 'app', name: p.name, version: p.version, licence: p.license, docs: ids });
}
parts.push(...npm.values());
add('app', 'React Navigation (inside expo-router)', '', 'MIT', kept('react-navigation'));

// An older build doesn't know what was added since
for (const name of Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies)) {
  const only = name === 'expo-build-properties'; // it only sets options of the build
  if (!only && ![...npm.keys()].some((k) => k.startsWith(`${name} `))) throw new Error(`${name} is not in that build: it is too old`);
}
for (const [, name] of readFileSync(join(root, 'modules/glint/android/build.gradle'), 'utf8').matchAll(/^\s*implementation ['"]([\w.-]+:[\w.-]+:[\w.-]+)['"]/gm)) {
  if (!sdk.some((l) => `${l.group}:${l.name}:${l.version}` === name)) throw new Error(`${name} is not in that build: it is too old`);
}

// ---- Gradle ----

const filesOf = ({ group, name, version }) => {
  const at = join(CACHE, group, name, version);
  return existsSync(at) ? readdirSync(at).flatMap((h) => readdirSync(join(at, h)).map((f) => join(at, h, f))) : [];
};
const APACHE_NAME = /apache/i;
function pomLicence(lib, depth = 0) {
  const pom = filesOf(lib).find((f) => f.endsWith('.pom'));
  if (!pom) return null;
  const x = readFileSync(pom, 'utf8');
  const name = /<license>[\s\S]*?<name>([\s\S]*?)<\/name>/.exec(x)?.[1].trim();
  if (name) return APACHE_NAME.test(name) ? 'Apache-2.0' : /mit/i.test(name) ? 'MIT' : /bsd/i.test(name) ? 'BSD' : name;
  const parent = /<parent>([\s\S]*?)<\/parent>/.exec(x)?.[1];
  const tag = (k) => new RegExp(`<${k}>(.*?)</${k}>`).exec(parent)?.[1].trim();
  return parent && depth < 4 ? pomLicence({ group: tag('groupId'), name: tag('artifactId'), version: tag('version') }, depth + 1) : null;
}
const unzip = (file, name) => execFileSync('unzip', ['-p', file, name], { encoding: 'utf8', maxBuffer: 1 << 26 });
/** The NOTICE files inside, which have to go along (Apache-2.0, 4d). */
const noticesOf = (lib) => filesOf(lib).filter((f) => /\.(aar|jar)$/.test(f) && !/sources/.test(f)).flatMap((f) => (
  execFileSync('unzip', ['-Z1', f], { encoding: 'utf8', maxBuffer: 1 << 24 }).split('\n').filter((n) => /(^|\/)NOTICE(\.txt|\.md)?$/i.test(n)).map((n) => doc(unzip(f, n)))));

/** Everything that is not Apache-2.0 needs its own text, with the names in it. */
const TEXT = {
  'com.facebook.react': reactNative, 'com.facebook.yoga': reactNative, 'com.facebook.hermes': [kept('hermes')], 'com.facebook.fresco': [kept('fresco')],
  'org.opencv': [kept('opencv-c'), APACHE], 'com.facebook.infer.annotation': [kept('infer')], 'com.parse.bolts': [kept('bolts')], 'org.brotli': [kept('brotli')],
  'io.github.expo': expo, 'io.github.expo.pika': expo, 'io.github.expo.kolibri': expo,
};
const groups = new Map();
for (const lib of sdk.filter((l) => !l.name.startsWith('expo.modules.') && !l.group.startsWith('com.google.ai.edge.'))) {
  const licence = pomLicence(lib);
  if (!licence) throw new Error(`No licence in the POM of ${lib.group}:${lib.name}`);
  const family = lib.group.startsWith('androidx.') ? 'AndroidX' : lib.group;
  const key = `${family} ${licence}`;
  if (!groups.has(key)) groups.set(key, { family, licence, libs: [], notices: new Set() });
  const g = groups.get(key);
  g.libs.push(lib);
  noticesOf(lib).forEach((n) => g.notices.add(n));
}
for (const { family, licence, libs, notices } of groups.values()) {
  const own = TEXT[family] ?? (licence === 'Apache-2.0' ? [APACHE] : null);
  if (!own) throw new Error(`No text for ${family}, ${licence}: put it into tools/licences and into TEXT`);
  const versions = [...new Set(libs.map((l) => l.version))];
  const list = libs.map((l) => `${l.group}:${l.name} ${l.version}`).sort().join('\n');
  add('android', family, versions.length === 1 ? versions[0] : '', licence, put(docs, docAt, `list ${list}`, [texts.push(list) - 1]), ...notices, ...own);
}

// ---- native code inside other parts ----

const inside = (group, list) => list.forEach(([name, licence, ...ids]) => add(group, name, '', licence, ...ids.map((x) => (typeof x === 'string' ? kept(x) : x))));
// node_modules/react-native/ReactAndroid/src/main/jni/third-party, and the C++ library every native part uses
inside('reactNative', [
  ['Boost', 'BSL-1.0', 'boost'], ['Folly', 'Apache-2.0', APACHE], ['fmt', 'MIT', 'fmt'], ['glog', 'BSD', 'glog'],
  ['double-conversion', 'BSD', 'double-conversion'], ['fast_float', 'MIT', 'fast_float'], ['LLVM libc++', 'Apache-2.0 with LLVM exceptions', 'libcxx'],
]);
// The native halves of Fresco and zstd-kmp
inside('pictures', [
  ['GIFLIB', 'MIT', 'giflib'], ['libwebp', 'BSD', 'libwebp', 'libwebp-patents'], ['libjpeg-turbo', 'IJG and BSD', 'libjpeg-turbo', 'ijg'], ['Zstandard', 'BSD', 'zstd'],
]);
// "3rdparty dependencies" and "Other third-party libraries" of the build information inside libopencv_java4.so 4.13.0
inside('opencv', [
  ['ADE', 'Apache-2.0', APACHE], ['Carotene', 'BSD', 'ocv-carotene'], ['cpufeatures', 'Apache-2.0', 'ocv-cpufeatures'], ['FlatBuffers', 'Apache-2.0', APACHE],
  ['ITT API', 'BSD', 'ocv-ittnotify'], ['KleidiCV', 'Apache-2.0', APACHE], ['libjpeg-turbo', 'IJG and BSD', 'ocv-jpeg', 'ijg'], ['libpng', 'libpng', 'ocv-png'],
  ['libtiff', 'libtiff', 'ocv-tiff'], ['libwebp', 'BSD', 'ocv-webp', 'libwebp-patents'], ['oneTBB', 'Apache-2.0', APACHE], ['OpenEXR', 'BSD', 'ocv-openexr'],
  ['OpenJPEG', 'BSD', 'ocv-openjpeg'], ['Protocol Buffers', 'BSD', 'ocv-protobuf'], ['quirc', 'ISC', 'ocv-quirc'],
]);

// ---- LiteRT and LiteRT-LM: their own licence, and what they name themselves ----

const named = new Map();
const edge = sdk.filter((l) => l.group.startsWith('com.google.ai.edge.'));
const aar = (l) => filesOf(l).find((f) => f.endsWith('.aar'));
for (const [name, libs] of [['LiteRT', edge.filter((l) => l.group.endsWith('.litert'))], ['LiteRT-LM', edge.filter((l) => l.group.endsWith('.litertlm'))]]) {
  if (libs.length === 0) continue;
  const [first] = libs;
  add('litert', name, first.version, 'Apache-2.0', doc(unzip(aar(first), 'LICENSE')));
  // The archives of one version have the same notices
  const notice = unzip(aar(first), 'THIRD_PARTY_NOTICE.txt').replace(/\r/g, '');
  const cut = notice.includes('\n=================\n')
    ? notice.split('\n=================\n').map((s) => [s.trimStart().split('\n')[0].trim(), s.trimStart().split('\n').slice(1).join('\n')])
    : notice.split(/(?:^|\n\s*\n\n)([^\s:][^\n:]{0,70}):\n(?=\n)/).slice(1).reduce((all, s, i, a) => (i % 2 ? all : [...all, [s.trim(), a[i + 1]]]), []);
  for (const [what, text] of cut) {
    if (!what && !text) continue; // after the last line
    const ids = docs[doc(text)].length ? [doc(text)] : [];
    const old = named.get(what.toLowerCase());
    if (old) ids.forEach((id) => { if (!old.docs.includes(id)) old.docs.push(id); });
    else named.set(what.toLowerCase(), { group: 'named', name: what, version: '', licence: '', docs: ids });
  }
}
parts.push(...named.values());

// ---- the file ----

const ORDER = ['fonts', 'models', 'app', 'android', 'reactNative', 'pictures', 'opencv', 'litert', 'named'];
parts.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
for (const p of parts) if (!p.docs.length || !p.licence && p.group !== 'named') throw new Error(`Nothing to show for ${p.name}`);
const lines = (list) => `[\n${list.map((x) => JSON.stringify(x)).join(',\n')}\n]`;
writeFileSync(out, `{"texts":${lines(texts)},\n"docs":${lines(docs)},\n"parts":${lines(parts.map((p) => ({ ...p, docs: [...new Set(p.docs)] })))}}\n`);
console.log(`${parts.length} parts, ${docs.length} licences, ${texts.length} paragraphs, ${Math.round(readFileSync(out).length / 1024)} KB: ${out}`);
