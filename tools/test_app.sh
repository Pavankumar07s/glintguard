#!/bin/bash
# Builds the TEST app "GlintGuard R3" (com.redstring.glintguard.r3) from the code in this folder, also from changes that are not
# committed yet. It sits next to the real app on the phone. Nothing in this folder is changed, and nothing is installed.
#
#   tools/test_app.sh                   builds, checks the APK and prints the line that installs it
#   tools/test_app.sh --dry-run         everything up to Gradle: checks, copy, npm, android folder. For trying out a laptop
#   tools/test_app.sh --memory small    small, middle or large: how much memory Gradle gets. Without it the script decides
#
# How: the files that git knows, plus new ones that it doesn't ignore, go into a copy next to this folder (<this folder>-testapp).
# Only there the app gets its other name. The copy stays, so the second build is much quicker. It may be deleted at any time.
# TEST_APP_DIR=<folder> puts it somewhere else (on Windows a short one like /c/gg helps against paths that are too long).
#
# It can't make the real app: it stops if the package is another one, and it only accepts the public debug key. The release key is
# not needed and not read; key files are never copied. The real app comes from tools/release.sh, on the laptop that has the key.
#
# Linux, macOS (its bash is 3.2: no mapfile, no empty arrays, no sed -i here) and Git Bash on Windows.
set -euo pipefail

PACKAGE=com.redstring.glintguard.r3
NAME='GlintGuard R3'
SCHEME=glintguardr3
DEBUG_CERT=fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c # React Native's public debug key
CMAKE=3.22.1 # what the Android Gradle plugin takes when nobody names one
SDK_KNOWN='37 37.0.0 27.1.12297006' # platform, build tools, NDK of React Native 0.88: only until its own list is there (first npm ci)

said=no
die() { said=yes; echo >&2; echo "STOP: $*" >&2; exit 1; }
step() { echo; echo "== $*"; }

DRY=no MEMORY=
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=yes ;;
    --memory) MEMORY=${2:-}; [ $# -lt 2 ] || shift
      case "$MEMORY" in small | middle | large) ;; *) die "--memory needs small, middle or large" ;; esac ;;
    -h | --help) sed -n '2,/^set -/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) die "I don't know '$1'. See tools/test_app.sh --help" ;;
  esac
  shift
done

REPO=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$REPO"
unset RELEASE_ENV RELEASE_KEYSTORE RELEASE_KEYSTORE_PASS RELEASE_KEYSTORE_PASS_FILE RELEASE_KEY_ALIAS NODE_ENV
export GIT_OPTIONAL_LOCKS=0 # git only reads here, also not its own index

COPY=${TEST_APP_DIR:-$REPO-testapp}
case "$COPY" in /* | [A-Za-z]:*) ;; *) die "TEST_APP_DIR must be a full path" ;; esac
[ -d "$(dirname "$COPY")" ] || die "the folder $(dirname "$COPY") does not exist"
COPY=$(cd "$(dirname "$COPY")" && pwd -P)/$(basename "$COPY")
if [ -d "$COPY" ]; then COPY=$(cd "$COPY" && pwd -P); fi
case "$COPY/" in "$REPO"/*) die "the copy must be outside $REPO" ;; esac
case "$REPO/" in "$COPY"/*) die "the copy can't be a folder that contains this one" ;; esac
case "$COPY" in *'!'*) die "there is a ! in the path $COPY, Gradle fails there. Name another folder in TEST_APP_DIR" ;; esac
STATE=$COPY/.testapp
# Files are deleted in there, so it has to be a folder that this script made
if [ -e "$COPY" ] && [ "$(cat "$STATE/made-by" 2>/dev/null)" != glintguard-testapp ] && [ -n "$(ls -A "$COPY")" ]; then
  die "$COPY exists and is not a copy made by this script. Move it away, or name another folder in TEST_APP_DIR"
fi

# --- the part in node: the same on Linux, macOS and Windows ---
JS=
IFS= read -r -d '' JS <<'NODE' || true
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const [what, copy, ...rest] = process.argv.slice(2);
const at = (...p) => path.join(copy, ...p);
const isFile = (f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile() ?? false;
const stop = (m) => { console.error('\n' + m); process.exit(1); };
process.on('uncaughtException', (e) => stop(e.message));

if (what === 'node') {
  // What Expo SDK 58 and React Native 0.88 ask for
  const [a, b] = process.versions.node.split('.').map(Number);
  process.exit((a === 22 && b >= 13) || (a === 24 && b >= 3) || a >= 26 ? 0 : 1);
}

if (what === 'sync') {
  const [name, id, scheme] = rest;
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
  const open = new Set(git('ls-files', '-z', '-u').map((l) => l.split('\t')[1]));
  if (open.size) stop('A merge is not finished. Solve these files first:\n  ' + [...open].join('\n  '));
  const generated = /^(node_modules|android|ios|out|\.expo|\.testapp)(\/|$)/;
  const secret = /(\.(jks|keystore|ks|p8|p12|pfx|pem|key|env|mobileprovision)|(^|\/)\.env[^/]*|(^|\/)(key|keystore)\.properties)$/i;
  const files = [...new Set(git('ls-files', '-z', '-c', '-o', '--exclude-standard'))]
    .filter((f) => !generated.test(f) && !secret.test(f) && isFile(f));
  if (!files.includes('app.json') || !files.includes('package-lock.json')) stop('app.json or package-lock.json is missing here.');

  const list = at('.testapp', 'files');
  const before = isFile(list) ? fs.readFileSync(list, 'utf8').split('\0').filter(Boolean) : [];
  const now = new Set(files);
  // Both lists until all is copied: after an interruption the next run still knows every file that it put there
  fs.writeFileSync(list, [...new Set([...before, ...files])].join('\0'));
  let gone = 0, changed = 0;
  for (const f of before.filter((x) => !now.has(x))) {
    if (isFile(at(f))) gone++;
    fs.rmSync(at(f), { force: true });
    for (let d = path.dirname(f); d !== '.'; d = path.dirname(d)) {
      try { fs.rmdirSync(at(d)); } catch { break; } // not empty, or gone already
    }
  }
  for (const f of files) {
    let data = fs.readFileSync(f);
    if (f === 'app.json') {
      const app = JSON.parse(data);
      app.expo.name = name;
      app.expo.scheme = scheme;
      app.expo.android.package = id;
      data = Buffer.from(JSON.stringify(app, null, 2) + '\n');
    }
    // An unchanged file keeps its date, so Gradle and Metro have less to do
    if (isFile(at(f)) && fs.readFileSync(at(f)).equals(data)) continue;
    fs.mkdirSync(path.dirname(at(f)), { recursive: true });
    fs.writeFileSync(at(f), data);
    changed++;
  }
  fs.writeFileSync(list, files.join('\0'));
  console.log(`${files.length} files, ${changed} new or changed, ${gone} removed`);
}

const read = (f) => fs.readFileSync(at(f));
if (what === 'npm-key') {
  // Dependencies too: when only package.json was changed, npm ci has to run and say that the two don't fit
  const { dependencies, devDependencies, overrides } = JSON.parse(read('package.json'));
  const h = crypto.createHash('sha256').update(read('package-lock.json')).update(JSON.stringify([dependencies, devDependencies, overrides]));
  if (isFile(at('.npmrc'))) h.update(read('.npmrc'));
  console.log(h.digest('hex'));
}
if (what === 'android-key') {
  // Everything that decides what the android folder looks like: app.json, the files it names, the plugins, the packages
  const named = [];
  JSON.stringify(JSON.parse(read('app.json')), (k, v) => { if (typeof v === 'string' && v.startsWith('./')) named.push(v.slice(2)); return v; });
  const plugins = fs.existsSync(at('plugins')) ? fs.readdirSync(at('plugins')).map((f) => 'plugins/' + f) : [];
  const h = crypto.createHash('sha256');
  for (const f of [...new Set(['app.json', 'package.json', 'package-lock.json', ...plugins, ...named])].sort()) {
    if (isFile(at(f))) h.update(f + '\0').update(crypto.createHash('sha256').update(read(f)).digest());
  }
  console.log(h.digest('hex'));
}
if (what === 'sdk') {
  // app.json decides, else React Native. Before the first npm ci: the versions given
  const toml = at('node_modules', 'react-native', 'gradle', 'libs.versions.toml');
  const text = isFile(toml) ? fs.readFileSync(toml, 'utf8') : '';
  const app = JSON.parse(fs.readFileSync('app.json')).expo;
  const mine = (app.plugins ?? []).find((p) => Array.isArray(p) && p[0] === 'expo-build-properties')?.[1]?.android ?? {};
  const value = (own, theirs, known) => mine[own] ?? text.match(new RegExp(`^${theirs} *= *"([^"]+)"`, 'm'))?.[1] ?? known;
  console.log(value('compileSdkVersion', 'compileSdk', rest[0]), value('buildToolsVersion', 'buildTools', rest[1]), value('ndkVersion', 'ndkVersion', rest[2]));
}
NODE
js() { node - "$@" <<<"$JS"; }

# --- is everything there? All that is missing comes in one list ---
missing=''
miss() { missing="$missing
  - $*"; }
# Too little room or memory: a dry run may go on
short() { if [ "$DRY" = yes ]; then echo "NOTE: a real build would stop here: $*"; else miss "$*"; fi; }

unix_path() { if command -v cygpath >/dev/null; then cygpath -u "$1"; else printf '%s\n' "$1"; fi; }
free_disk() { # MB free where $1 is or will be. Names of disks can have spaces, so count from the column with the %
  local d=$1
  while [ ! -d "$d" ]; do d=$(dirname "$d"); done
  df -Pk "$d" | awk 'NR > 1 { for (i = 2; i <= NF; i++) if ($i ~ /^[0-9]+%$/) { print int($(i - 1) / 1024); exit } }'
}
memory() { # MB in the laptop, MB free
  if [ -r /proc/meminfo ]; then
    awk '/^MemTotal:/ { t = $2 } /^MemFree:/ { f = $2 } /^MemAvailable:/ { a = $2 } END { print int(t / 1024), int((a ? a : f) / 1024) }' /proc/meminfo
  else
    echo "$(($(sysctl -n hw.memsize) / 1048576))" "$(vm_stat | awk '/page size of/ { for (i = 1; i <= NF; i++) if ($i == "of") s = $(i + 1) }
      /^Pages (free|inactive|speculative|purgeable):/ { n += $NF } END { print int(n * s / 1048576) }')"
  fi
}
is_jdk17() { [ -n "$1" ] && [ -x "$1/bin/javac" ] && "$1/bin/javac" -version 2>&1 | grep '^javac 17\.' >/dev/null; }
find_jdk17() {
  local d
  if [ -n "${JAVA_HOME:-}" ]; then d=$(unix_path "$JAVA_HOME"); if is_jdk17 "$d"; then echo "$d"; return; fi; fi
  if command -v java >/dev/null; then
    d=$(java -XshowSettings:properties -version 2>&1 | tr -d '\r' | sed -n 's/^ *java\.home = //p' || true)
    if [ -n "$d" ]; then d=$(unix_path "$d"); if is_jdk17 "$d"; then echo "$d"; return; fi; fi
  fi
  if [ -x /usr/libexec/java_home ]; then d=$(/usr/libexec/java_home -v 17 2>/dev/null || true); if is_jdk17 "$d"; then echo "$d"; return; fi; fi
  for d in /usr/lib/jvm/*17* /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home /usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
    "$HOME"/.sdkman/candidates/java/17* "/c/Program Files"/*/jdk-17*; do
    if is_jdk17 "$d"; then echo "$d"; return; fi
  done
}
find_sdk() {
  local d
  for d in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Android/Sdk" "$HOME/Library/Android/sdk" "${LOCALAPPDATA:-}/Android/Sdk"; do
    [ -n "$d" ] || continue
    d=$(unix_path "$d")
    if [ -d "$d/platform-tools" ] || [ -d "$d/build-tools" ]; then echo "$d"; return; fi
  done
}
check_sdk() { # are the parts there that this version of the app wants?
  local want='' v p found=no
  v=$SDK_KNOWN
  # shellcheck disable=SC2086
  if [ $NODE_OK = yes ]; then v=$(js sdk "$COPY" $SDK_KNOWN) || die "app.json can't be read, see above"; fi
  read -r COMPILE TOOLS_V NDK <<<"$v"
  for p in "$SDK/platforms/android-$COMPILE" "$SDK/platforms/android-$COMPILE".*; do if [ -f "$p/android.jar" ]; then found=yes; fi; done
  if [ $found = no ]; then case "$COMPILE" in *.*) p=$COMPILE ;; 3[7-9] | [4-9]?) p=$COMPILE.0 ;; *) p=$COMPILE ;; esac; want="$want \"platforms;android-$p\""; fi
  [ -f "$SDK/build-tools/$TOOLS_V/lib/apksigner.jar" ] || want="$want \"build-tools;$TOOLS_V\""
  [ -f "$SDK/ndk/$NDK/source.properties" ] || want="$want \"ndk;$NDK\""
  [ -d "$SDK/cmake/$CMAKE/bin" ] || want="$want \"cmake;$CMAKE\""
  [ -z "$want" ] || miss "parts of the Android SDK in $SDK. Install them with
      sdkmanager$want
    (in cmdline-tools/latest/bin of the SDK), or in Android Studio: SDK Manager, SDK Tools, tick \"Show Package Details\""
}

step "Is this laptop ready?"
command -v git >/dev/null || miss "git"
{ prefix=$(git rev-parse --show-prefix 2>/dev/null) && [ -z "$prefix" ]; } || miss "a git clone: $REPO is none (a ZIP from GitHub doesn't work). Take one with git clone"
NODE_OK=no
if ! command -v node >/dev/null; then miss "node: install version 24 from https://nodejs.org"
elif ! js node >/dev/null 2>&1; then miss "node $(node -v) doesn't fit: Expo wants 22.13+, 24.3+ or 26+. Install version 24"
else NODE_OK=yes; fi
command -v npm >/dev/null || miss "npm: it comes with node"

JDK=$(find_jdk17)
if [ -n "$JDK" ]; then
  export JAVA_HOME=$JDK
else miss "JDK 17 (the full JDK with javac, exactly version 17). Ubuntu: sudo apt install openjdk-17-jdk. Mac: brew install openjdk@17.
    Windows: Temurin 17 from https://adoptium.net. If it is installed, set JAVA_HOME to its folder"; fi

SDK=$(find_sdk)
if [ -n "$SDK" ]; then
  export ANDROID_HOME=$SDK ANDROID_SDK_ROOT=$SDK # two different values would stop Gradle
  check_sdk
else miss "the Android SDK. Install Android Studio, or set ANDROID_HOME to the folder of the SDK"; fi

GRADLE_HOME=${GRADLE_USER_HOME:-$HOME/.gradle}
# Measured on this app: node_modules 1.2 GB with what is built in it, android folder 1.3 GB, Gradle's downloads 4 GB
need=1500 # MB: packages and copy, or a second build
if [ $DRY = no ] && [ ! -d "$COPY/android/app/build" ]; then need=4000; fi
if [ $DRY = no ] && [ ! -d "$GRADLE_HOME/caches/modules-2" ]; then
  need=$((need + 4500))
  home_disk=$(free_disk "$GRADLE_HOME")
  [ "${home_disk:-0}" -ge 4500 ] || miss "room on the disk of $GRADLE_HOME: $home_disk MB free, Gradle downloads about 4500 MB there the first time"
fi
disk=$(free_disk "$COPY")
[ "${disk:-0}" -ge $need ] || miss "room on the disk: ${disk:-?} MB free, about $need MB needed for $COPY"

read -r ram ram_free <<<"$(memory)"
[ "$ram_free" -ge 3000 ] || short "only $ram_free MB of memory free, at least 3000 needed. Close the browser, Android Studio and emulators"

[ -z "$missing" ] || die "this is missing:$missing"

if [ -z "$MEMORY" ]; then
  # By what is in the laptop and by what is free now: other programs are open too
  if [ "$ram" -ge 23000 ] && [ "$ram_free" -ge 12000 ]; then MEMORY=large
  elif [ "$ram" -ge 15000 ] && [ "$ram_free" -ge 7500 ]; then MEMORY=middle
  else MEMORY=small; fi
fi
flags=(assembleRelease -PreactNativeArchitectures=arm64-v8a)
case $MEMORY in
  small) # CLAUDE.md, "Build on a low-RAM laptop"
    flags+=(--no-daemon --max-workers=2 -Dorg.gradle.parallel=false -Pkotlin.compiler.execution.strategy=in-process "-Dorg.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m")
    export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=1536" ;;
  middle) flags+=(--no-daemon --max-workers=4 -Pkotlin.compiler.execution.strategy=in-process "-Dorg.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=1g") ;;
  large) flags+=(--no-daemon "-Dorg.gradle.jvmargs=-Xmx5g -XX:MaxMetaspaceSize=1g") ;; # like the build on GitHub
esac
echo "node $(node -v), JDK 17 in $JAVA_HOME"
echo "Android SDK in $ANDROID_HOME (platform $COMPILE, build tools $TOOLS_V, NDK $NDK)"
echo "$disk MB free on the disk, $ram_free of $ram MB memory free: memory setting \"$MEMORY\""
[ "$ram_free" -ge 4500 ] || echo "NOTE: memory is short. Close what you don't need, the build is slow otherwise."
case "$COPY$ANDROID_HOME" in *' '*) echo "NOTE: there is a space in a path. If the native code fails to build, set TEST_APP_DIR to a folder without one." ;; esac

# --- one build at a time in one copy ---
mkdir -p "$STATE"
echo glintguard-testapp >"$STATE/made-by"
if ! mkdir "$STATE/lock" 2>/dev/null; then
  other=$(cat "$STATE/lock/pid" 2>/dev/null || true)
  if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then die "another build runs in $COPY already (process $other). Wait for it. If no build is running, delete $STATE/lock"; fi
  mkdir -p "$STATE/lock" # left over from a build that was cut off
fi
echo $$ >"$STATE/lock/pid"
finish() {
  local code=$?
  rm -rf "$STATE/lock"
  if [ $code != 0 ] && [ $said = no ]; then echo >&2; echo "STOP: it ended early (code $code). The reason is in the lines above. No app was built." >&2; fi
}
trap finish EXIT
trap 'exit 130' INT TERM

step "Copying the code to $COPY"
echo "Branch $(git rev-parse --abbrev-ref HEAD), $(git log -1 --format='%h %s')"
open=$(git status --porcelain | wc -l | tr -d ' ')
[ "$open" = 0 ] || echo "with $open changed or new files that are not committed"
js sync "$COPY" "$NAME" "$PACKAGE" "$SCHEME" || die "the copy failed, see above"

cd "$COPY"
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 # no questions
key=$(js npm-key "$COPY")
if [ -d node_modules/expo ] && [ "$(cat "$STATE/npm" 2>/dev/null || true)" = "$key" ]; then
  step "Packages: unchanged, npm not needed"
else
  step "Packages: npm ci (about 500 MB, a few minutes)"
  rm -f "$STATE/npm"
  npm ci --no-audit --no-fund || die "npm ci failed. No internet? Then connect and start again.
If npm says that package.json and package-lock.json are not in sync: run npm install in the project and commit both files"
  echo "$key" >"$STATE/npm"
fi
# Now the versions are known exactly
missing=''
check_sdk
[ -z "$missing" ] || die "this is missing:$missing"

key=$(js android-key "$COPY")
if [ -f android/gradlew ] && [ "$(cat "$STATE/android" 2>/dev/null || true)" = "$key" ]; then
  step "The android folder: unchanged"
else
  step "Making the android folder"
  rm -rf "$STATE/android" android # from scratch, or things from an older app.json would stay
  npx --no-install expo prebuild --platform android --no-install || die "expo prebuild failed, see above. Is app.json or a file in plugins/ broken?"
  echo "$key" >"$STATE/android"
fi
# Before the long part: is it really the test app?
grep -F "applicationId '$PACKAGE'" android/app/build.gradle >/dev/null || die "the android folder is not for $PACKAGE. Nothing was built"
grep -F "android:scheme=\"$SCHEME\"" android/app/src/main/AndroidManifest.xml >/dev/null || die "the android folder doesn't have the scheme $SCHEME. Nothing was built"
echo "It is $PACKAGE with the scheme $SCHEME"

LOG=$STATE/build.log
OUT=$COPY/out/GlintGuard-R3.apk
APK=$COPY/android/app/build/outputs/apk/release/app-release.apk
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:-} -Djava.net.preferIPv4Stack=true"
run=(./gradlew "${flags[@]}")
if command -v nice >/dev/null; then run=(nice -n 10 "${run[@]}"); fi

if [ $DRY = yes ]; then
  step "Dry run: this would come next, in $COPY/android"
  printf '%q ' "${run[@]}"; echo
  echo
  echo "Everything up to Gradle works. No app was built."
  exit 0
fi

# An old APK must never look like the new one. And the packager, when it only adds changes, once wrote an APK without its manifest
rm -rf "$OUT" android/app/build/outputs/apk/release android/app/build/intermediates/incremental/packageRelease \
  android/app/build/intermediates/optimized_processed_res android/app/build/intermediates/linked_resources_binary_format

step "Gradle (the first time 20 to 60 minutes, later about 5 to 15)"
started=$(date +%s)
code=0
(cd android && "${run[@]}") 2>&1 | tee "$LOG" || code=$?
if [ $code != 0 ] || [ ! -f "$APK" ]; then
  echo
  echo "---- the lines that matter ----"
  grep -nE -A6 '^e: |What went wrong|error: |FAILED$' "$LOG" | head -60 || true
  echo "-------------------------------"
  has() { grep -iE "$1" "$LOG" >/dev/null; }
  hint="Read the lines above, or give the whole log to Claude"
  if has 'No space left on device|not enough space on the disk'; then hint="The disk is full. Make room and start again"
  elif has 'OutOfMemoryError|Java heap space|heap out of memory|daemon disappeared|insufficient memory|: Killed|signal 9' || [ $code = 137 ]; then
    hint="Not enough memory. Close other programs, then: tools/test_app.sh --memory small"
    [ "$MEMORY" != small ] || hint="Not enough memory. Close other programs (browser, Android Studio, emulator) and start again"
  elif has 'licen[cs]es? have not been accepted|not accepted the license'; then hint="The licences of the Android SDK are not accepted yet: run sdkmanager --licenses"
  elif has 'UnknownHostException|Could not (GET|HEAD|resolve)|Connect(ion)? timed out|Network is unreachable'; then hint="A download failed. Check the internet and start again; it goes on where it stopped"
  elif has 'Filename longer than|path too long|exceeds the maximum'; then hint="The paths are too long for Windows. Use a short folder: TEST_APP_DIR=/c/gg tools/test_app.sh"
  elif has '^e: '; then hint="The Kotlin code has an error, in the lines with 'e:'. Correct it in $REPO, not in the copy"; fi
  die "the build failed. $hint.
Whole log: $LOG
If nothing helps, delete $COPY and start again."
fi

step "Is it the right app?"
info=$("$SDK/build-tools/$TOOLS_V/aapt2" dump badging "$APK" | tr -d '\r') || die "the APK can't be read. Delete $COPY/android and start again"
line=$(grep '^package:' <<<"$info" || true)
case "$line" in "package: name='$PACKAGE' "*) ;; *) die "this is not $PACKAGE but: ${line:-an APK without a package}. Don't install it" ;; esac
grep -F "application: label='$NAME'" <<<"$info" >/dev/null || die "the app is not called $NAME. Don't install it"
certs=$("$JAVA_HOME/bin/java" -jar "$SDK/build-tools/$TOOLS_V/lib/apksigner.jar" verify --print-certs "$APK" 2>/dev/null | tr -d '\r') || die "the signature of the APK is not valid"
cert=$(sed -n 's/.*certificate SHA-256 digest: //p' <<<"$certs" | sort -u)
[ "$cert" = "$DEBUG_CERT" ] || die "the APK is not signed with the public debug key but with ${cert:-no key}. Don't install it. Is there a signing key in $GRADLE_HOME/gradle.properties?"
mkdir -p "$COPY/out"
cp "$APK" "$OUT"
version=$(sed -n "s/.* versionCode='\([^']*\)' versionName='\([^']*\)'.*/\2 (\1)/p" <<<"$line")
took=$(($(date +%s) - started))
echo "$NAME $version, $PACKAGE, $(($(wc -c <"$OUT") / 1048576)) MB, public debug key, built in $((took / 60)) min $((took % 60)) s"

show=$OUT adb=adb
if ! command -v adb >/dev/null; then adb=$SDK/platform-tools/adb; fi
if command -v cygpath >/dev/null; then show=$(cygpath -m "$OUT"); fi
case "$adb" in *' '*) adb="\"$adb\"" ;; esac
echo
echo "Ready. Install it yourself, with the phone connected (it sits next to the real app; never uninstall, that deletes the AI model):"
echo
echo "$adb install -r \"$show\""
