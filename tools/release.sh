#!/bin/bash
# Makes the files of a GitHub release from a built APK, for the updater in the app (AppUpdate.kt). It uploads nothing.
#
#   tools/release.sh key                             makes the owner's release key, once. BACK IT UP: without it no update is ever possible
#   tools/release.sh pin                             writes the certificate of that key into AppUpdate.kt. Then build the app
#   tools/release.sh make <apk> <tag> [notes.txt]    signs again, checks, and writes the APK and update.json to dist/release-<tag>/
#
# The key and its passwords never come from the command line and are never printed:
#   RELEASE_KEYSTORE      the keystore file, outside this repository
#   RELEASE_KEYSTORE_PASS its password, or RELEASE_KEYSTORE_PASS_FILE = a file outside the repository with only the password
#   RELEASE_KEY_ALIAS     default: glintguard
# Or put these lines into a file outside the repository (chmod 600) and name it in RELEASE_ENV.
#
# Why it signs twice: every version so far is signed with the public debug key of React Native, which anyone has. Android only
# replaces an app when the new one is signed with the same key, or carries a proof that the old key handed over to a new one.
# That proof (the lineage, APK signature scheme v3) is what is made here, and --rotation-min-sdk-version 28 makes every Android
# from 10 up see the new key: without it Android 10 to 12 would go on with the old one. The old key keeps two
# rights: its data may be taken over, and "permission". Without the second Android refuses the update of every old version
# (INSTALL_FAILED_DUPLICATE_PERMISSION, seen on an A52s with Android 14): AndroidX declares a permission in the app's own name, and
# the new key may only declare it again if the two keys share permissions. The price: another app signed with the public key could get
# that one permission. It guards only receivers registered while the app runs, on Android 12 and older. Ours is one: headphones unplugged.
# The old key may not roll back: an APK signed with only the old key can't replace the app any more.
#
# notes.txt: up to 4 lines of at most 120 characters, what is new.
# Only for trying the script with an APK that has no updater inside: RELEASE_PRACTICE=1. Never publish what comes out of that.
set -euo pipefail
umask 077

REPO=$(cd "$(dirname "$0")/.." && pwd -P) # the real path: outside() compares real paths
PACKAGE=com.redstring.glintguard
BASE=https://github.com/Pavankumar07s/glintguard/releases/download
OLD_CERT=fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c
export OLD_PASS=android # the public debug key: no secret

die() { echo "STOP: $*" >&2; exit 1; }
outside() { case "$(realpath -m "$1")/" in "$REPO"/*) die "$2 must be outside the repository" ;; esac; }

if [ -n "${RELEASE_ENV:-}" ]; then
  outside "$RELEASE_ENV" RELEASE_ENV
  # shellcheck disable=SC1090
  . "$RELEASE_ENV"
fi
KOTLIN=${RELEASE_KOTLIN:-$REPO/modules/glint/android/src/main/java/expo/modules/glint/AppUpdate.kt}
KS=${RELEASE_KEYSTORE:-}
ALIAS=${RELEASE_KEY_ALIAS:-glintguard}
[ -n "$KS" ] || die "RELEASE_KEYSTORE is not set (see the top of this file)"
outside "$KS" RELEASE_KEYSTORE
if [ -n "${RELEASE_KEYSTORE_PASS_FILE:-}" ]; then
  outside "$RELEASE_KEYSTORE_PASS_FILE" RELEASE_KEYSTORE_PASS_FILE
  RELEASE_KEYSTORE_PASS=$(head -n 1 "$RELEASE_KEYSTORE_PASS_FILE")
fi
[ -n "${RELEASE_KEYSTORE_PASS:-}" ] || die "RELEASE_KEYSTORE_PASS or RELEASE_KEYSTORE_PASS_FILE is not set"
export RELEASE_KEYSTORE_PASS # read by keytool and apksigner by its name, so it is in no command line

fingerprint() { # the certificate of the key in the keystore, 64 small hex digits
  keytool -exportcert -keystore "$KS" -storepass:env RELEASE_KEYSTORE_PASS -alias "$ALIAS" 2>/dev/null | sha256sum | cut -d' ' -f1
}
certificate() {
  [ -f "$KS" ] || die "there is no keystore at RELEASE_KEYSTORE"
  keytool -list -keystore "$KS" -storepass:env RELEASE_KEYSTORE_PASS -alias "$ALIAS" >/dev/null 2>&1 || die "the keystore can't be opened, or has no key '$ALIAS'"
  NEW_CERT=$(fingerprint)
  [[ $NEW_CERT =~ ^[0-9a-f]{64}$ ]] || die "no certificate in the keystore"
  [ "$NEW_CERT" != "$OLD_CERT" ] || die "this is the public debug key. The release needs a key only you have"
}

case "${1:-}" in
  key)
    [ ! -e "$KS" ] || die "there is a keystore already. A second key would shut out everyone who has the first"
    keytool -genkeypair -keystore "$KS" -storetype PKCS12 -storepass:env RELEASE_KEYSTORE_PASS -alias "$ALIAS" \
      -keyalg RSA -keysize 4096 -sigalg SHA256withRSA -validity 18250 -dname "CN=GlintGuard" >/dev/null 2>&1 || die "keytool could not make the key (is the password at least 6 characters?)"
    certificate
    echo "The key is made. Its certificate: $NEW_CERT"
    echo "Now copy the keystore AND its password to two other places. Lost = nobody can ever be updated again. Next: tools/release.sh pin"
    exit 0 ;;
  pin)
    certificate
    [ "$(grep -c 'private const val RELEASE_CERT = "' "$KOTLIN")" = 1 ] || die "RELEASE_CERT was not found once in AppUpdate.kt"
    was=$(sed -n 's/.*private const val RELEASE_CERT = "\([^"]*\)".*/\1/p' "$KOTLIN")
    if [ "$was" = "$NEW_CERT" ]; then echo "Already in $KOTLIN: $NEW_CERT"; exit 0; fi
    [[ ! $was =~ ^[0-9a-f]{64}$ ]] || die "another certificate is pinned already ($was). Apps that have it would refuse every update made with this key"
    sed -i "s/private const val RELEASE_CERT = \"[^\"]*\"/private const val RELEASE_CERT = \"$NEW_CERT\"/" "$KOTLIN"
    echo "Pinned in $KOTLIN: $NEW_CERT. Now build the app."
    exit 0 ;;
  make) ;;
  *) sed -n '2,/^set -/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 2 ;;
esac

APK=${2:-} TAG=${3:-} NOTES=${4:-}
[ -f "$APK" ] || die "which APK? tools/release.sh make <apk> <tag> [notes.txt]"
[[ $TAG =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "the tag may only have letters, digits, dot, line and underscore"
[ -z "$NOTES" ] || [ -f "$NOTES" ] || die "there is no notes file $NOTES"
certificate

SDK=${ANDROID_HOME:-$HOME/Android/Sdk}
TOOLS=${BUILD_TOOLS:-$(find "$SDK/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)}
for t in apksigner aapt2 zipalign; do [ -x "$TOOLS/$t" ] || die "no $t in $TOOLS"; done
export JAVA_TOOL_OPTIONS="-Xmx900m"
signer() { "$TOOLS/apksigner" "$@" 2> >(grep -v '^Picked up JAVA_TOOL_OPTIONS' >&2); }

OLD_KS=${OLD_KEYSTORE:-$REPO/android/app/debug.keystore}
[ -f "$OLD_KS" ] || die "the old debug.keystore is missing (npx expo prebuild makes it; or set OLD_KEYSTORE)"
[ "$(keytool -exportcert -keystore "$OLD_KS" -storepass "$OLD_PASS" -alias androiddebugkey 2>/dev/null | sha256sum | cut -d' ' -f1)" = "$OLD_CERT" ] || die "OLD_KEYSTORE is not the key of the old versions"

# --- what is in the APK ---
badging=$("$TOOLS/aapt2" dump badging "$APK") || die "this is not an APK"
line=$(grep -m1 '^package:' <<<"$badging")
value() { sed -n "s/.* $1='\([^']*\)'.*/\1/p" <<<"$line"; }
name=$(value name) code=$(value versionCode) version=$(value versionName)
min=$(sed -n "s/^\(minSdkVersion\|sdkVersion\):'\([0-9]*\)'.*/\2/p" <<<"$badging" | head -1)
target=$(sed -n "s/^targetSdkVersion:'\([0-9]*\)'.*/\1/p" <<<"$badging" | head -1)
[ "$name" = "$PACKAGE" ] || die "this is $name, not $PACKAGE (the test app gets no updates)"
[[ $code =~ ^[1-9][0-9]*$ && $min =~ ^[0-9]+$ ]] || die "no version in the APK"
[[ $version =~ ^[0-9][0-9A-Za-z.-]{0,19}$ ]] || die "the updater can't read the version name '$version'"
[ "$min" -ge 28 ] || die "minSdk $min: below 28 the new key isn't seen"
! grep -q '^application-debuggable' <<<"$badging" || die "this is a debug build"

# --- the certificate inside is that of the key ---
# Straight from the dex files: whatever the build did, this is what the app will compare with.
# No grep -q: it stops at the first match, unzip is then cut off, and with pipefail a certificate that is there counts as missing
pinned=no
while IFS= read -r dex; do
  if unzip -p "$APK" "$dex" | grep -aF "$NEW_CERT" >/dev/null; then pinned=yes; fi
done < <(unzip -Z1 "$APK" | grep -E '^classes[0-9]*\.dex$')
if [ "$pinned" = no ]; then
  [ "${RELEASE_PRACTICE:-}" = 1 ] || die "the app inside doesn't have the certificate of this key. Run 'tools/release.sh pin', build again, then this"
  echo "PRACTICE: the certificate is not in this APK. Do not publish it."
fi

# --- sign ---
OUT=${RELEASE_OUT:-$REPO/dist}/release-$TAG
FILE=GlintGuard-$version.apk
[ ! -e "$OUT" ] || die "$OUT is there already"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
"$TOOLS/zipalign" -c -P 16 4 "$APK" >/dev/null || die "the APK is not aligned (zipalign -P 16 4)"
old=(--ks "$OLD_KS" --ks-pass env:OLD_PASS --ks-key-alias androiddebugkey)
new=(--ks "$KS" --ks-pass env:RELEASE_KEYSTORE_PASS --ks-key-alias "$ALIAS")
# The old key is public, so it keeps only what an update needs (see the top): its data, and the permission it declared
signer rotate --out "$WORK/lineage" \
  --old-signer "${old[@]}" --set-installed-data true --set-shared-uid false --set-permission true --set-rollback false --set-auth false \
  --new-signer "${new[@]}" || die "the hand-over from the old key failed"
signer sign --out "$WORK/$FILE" --lineage "$WORK/lineage" --rotation-min-sdk-version 28 --v4-signing-enabled false "${old[@]}" --next-signer "${new[@]}" "$APK" || die "signing failed"

# --- look at what came out, as Android does ---
"$TOOLS/zipalign" -c -P 16 4 "$WORK/$FILE" >/dev/null || die "the signed APK lost its alignment"
signer verify --min-sdk-version "$min" "$WORK/$FILE" >/dev/null || die "the signed APK is not valid"
for sdk in 29 30 31 32 33 34 35 36 37; do
  got=$(signer verify --print-certs --min-sdk-version "$sdk" --max-sdk-version "$sdk" "$WORK/$FILE" | sed -n 's/.*certificate SHA-256 digest: \([0-9a-f]\{64\}\).*/\1/p' | sort -u)
  [ "$got" = "$NEW_CERT" ] || die "Android API $sdk would see another key: ${got:-none}"
done
lineage=$(signer lineage --in "$WORK/$FILE" --print-certs -v)
rights() { sed -n "/^Signer #1 /,/^Signer #2 /s/^Has $1 capability *: *//p" <<<"$lineage"; }
for r in 'installed data' permission; do [ "$(rights "$r")" = true ] || die "the old versions could not be updated: the old key lacks '$r'"; done
for r in rollback 'shared UID' auth; do [ "$(rights "$r")" = false ] || die "the old public key would keep the right '$r'"; done
[ "$(sed -n 's/^Signer #[0-9]* .*certificate SHA-256 digest: //p' <<<"$lineage" | tr '\n' ' ')" = "$OLD_CERT $NEW_CERT " ] || die "the lineage is not old key, new key"

# --- update.json ---
size=$(stat -c %s "$WORK/$FILE")
sha=$(sha256sum "$WORK/$FILE" | cut -d' ' -f1)
[ "$size" -le 300000000 ] || die "the APK is larger than the updater takes"
python3 -I - "$WORK/update.json" "$PACKAGE" "$code" "$version" "$min" "$BASE/$TAG/$FILE" "$size" "$sha" "$NOTES" <<'PY'
import json, sys
out, package, code, version, min_sdk, apk, size, sha, notes = sys.argv[1:]
lines = [l.strip() for l in open(notes, encoding='utf-8')] if notes else []
lines = [l for l in lines if l]
if len(lines) > 4 or any(len(l) > 120 for l in lines):
    sys.exit('STOP: the notes may have 4 lines of 120 characters')
with open(out, 'w', encoding='utf-8') as f:
    json.dump({'schema': 1, 'package': package, 'versionCode': int(code), 'versionName': version, 'minSdk': int(min_sdk),
               'apk': apk, 'size': int(size), 'sha256': sha, 'notes': lines}, f, ensure_ascii=False, indent=1)
    f.write('\n')
PY
# The app's own reader must take it, on the oldest and the newest Android
if ! node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --input-type=module - "$REPO/src/r3/update/rules.ts" "$WORK/update.json" "$PACKAGE" "$code" "$min" <<'JS'
import { readFileSync } from 'node:fs';
const [rules, file, name, code, min] = process.argv.slice(2);
const { readUpdate } = await import(rules);
for (const sdk of [Number(min), 37]) {
  if (readUpdate(readFileSync(file, 'utf8'), { package: name, versionCode: Number(code) - 1, sdk }).is !== 'offer') process.exit(1);
}
JS
then die "the app would refuse this update.json"; fi

mkdir -p "$OUT"
cp "$WORK/$FILE" "$WORK/update.json" "$OUT/"
chmod 644 "$OUT"/*
echo
echo "Ready in $OUT, nothing was uploaded:"
echo "  $FILE  version $version ($code), Android API $min and up, target $target, $size bytes"
echo "  update.json"
echo "  signed by $NEW_CERT on every Android from API 29 to 37; the old key can hand over its data and its permission, nothing else"
echo "Publish both files in ONE release with the tag $TAG, marked as the latest one, and check that the name of the APK is unchanged."
echo "versionCode $code must be higher than that of every version before, or nobody gets it."
