#!/usr/bin/env bash
# Copy debug scans from the phone into ../data/scans (incremental).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dest="$here/../data/scans"
mkdir -p "$dest"
src=/sdcard/Android/data/com.redstring.glintguard/files/scans
for s in $(adb shell ls "$src" 2>/dev/null | tr -d '\r'); do
  if [ ! -d "$dest/$s" ]; then
    adb pull "$src/$s" "$dest/" >/dev/null && echo "pulled $s"
  else
    adb pull "$src/$s/label.json" "$dest/$s/" >/dev/null 2>&1 || true
  fi
done
echo "labelled: $(ls "$dest"/*/label.json 2>/dev/null | wc -l)"
echo "scans on laptop: $(ls "$dest" | wc -l)"
