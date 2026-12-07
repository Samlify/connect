#!/bin/bash
# Builds Samlify Connect's menu bar app, unsigned (7 December 2026). Signing, notarising and publishing are separate
# steps a person takes on the release Mac; this script never signs, uploads or installs.
#   connect/menubar/build.sh [out folder]     default: connect/menubar/build (ignored by git)
# Prints the app's folder and its size. Refuses an app of 1 MB or more.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
OUT="${1:-$HERE/build}"
APP="$OUT/Samlify Connect.app"
SRC=("$HERE/Readings.swift" "$HERE/Panel.swift" "$HERE/main.swift")
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

for arch in arm64 x86_64; do
  xcrun swiftc -Osize -wmo -swift-version 5 -target "$arch-apple-macos13.0" -framework AppKit \
    -Xlinker -dead_strip "${SRC[@]}" -o "$WORK/$arch"
done
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
lipo -create "$WORK/arm64" "$WORK/x86_64" -output "$APP/Contents/MacOS/Samlify Connect"
strip -x "$APP/Contents/MacOS/Samlify Connect"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
plutil -lint -s "$APP/Contents/Info.plist"

bytes=$(find "$APP" -type f -exec stat -f %z {} + | awk '{s+=$NF} END {print s}')
echo "$APP"
echo "size: $bytes bytes"
[ "$bytes" -lt 1048576 ] || { echo "refused: the app is 1 MB or more" >&2; exit 1; }
