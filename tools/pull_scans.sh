#!/usr/bin/env bash
# Copy debug scans from the phone (incremental).
#   tools/pull_scans.sh                         the app that we show, into data/scans
#   tools/pull_scans.sh r3 data/iqoo16/scans    the test app "GlintGuard R3", into another folder
# Tools that read them from there: GG_DATA=data/iqoo16 python3 -I tools/eval.py --debug
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app=com.redstring.glintguard
case "${1:-real}" in real) ;; r3) app=$app.r3 ;; *) echo "The first word is 'real' or 'r3'" >&2; exit 2 ;; esac
dest="${2:-$here/../data/scans}"
src=/sdcard/Android/data/$app/files/scans
adb shell "[ -d $src ]" || { echo "STOP: no phone, or no saved scans of $app on it. Is \"Save scans on this phone\" on in that app?" >&2; exit 1; }
mkdir -p "$dest"
for s in $(adb shell ls "$src" 2>/dev/null | tr -d '\r'); do
  if [ ! -d "$dest/$s" ]; then
    adb pull "$src/$s" "$dest/" >/dev/null && echo "pulled $s"
  else
    adb pull "$src/$s/label.json" "$dest/$s/" >/dev/null 2>&1 || true
  fi
done
echo "labelled: $(ls "$dest"/*/label.json 2>/dev/null | wc -l)"
echo "scans on laptop: $(ls "$dest" | wc -l)"
