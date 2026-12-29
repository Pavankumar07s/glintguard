#!/bin/bash
# build.sh <package>: makes out/app.apk and checks that it is the app it should be
set -euo pipefail
npx expo prebuild --platform android --no-install
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a -Dorg.gradle.jvmargs="-Xmx5g -XX:MaxMetaspaceSize=1g")
mkdir -p out && cp android/app/build/outputs/apk/release/app-release.apk out/app.apk
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
info=$("$tools/aapt2" dump badging out/app.apk)
grep -m1 '^package:' <<<"$info"
grep -q "^package: name='$1'" <<<"$info" || { echo "STOP: this is not $1"; exit 1; }
"$tools/apksigner" verify out/app.apk
{ echo "### $1"; echo; grep -m1 -oE "versionCode='[0-9]+' versionName='[^']+'" <<<"$info"; echo; echo "$(stat -c %s out/app.apk) bytes, SHA-256 \`$(sha256sum out/app.apk | cut -d' ' -f1)\`"; } >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
