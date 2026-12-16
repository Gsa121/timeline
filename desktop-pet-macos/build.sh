#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in arm64|x86_64) ;; *) echo "ARCH must be arm64 or x86_64" >&2; exit 1 ;; esac
APP="$PWD/build/$ARCH/CarlPet.app"
rm -rf "$APP" "$PWD/build/CarlPet-$ARCH.zip"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
xcrun swiftc -O -swift-version 5 -target "$ARCH-apple-macos13.0" AgendaCore.swift main.swift -o "$APP/Contents/MacOS/CarlPet" -framework AppKit -framework SwiftUI -framework UserNotifications -framework WebKit
cp Info.plist "$APP/Contents/Info.plist"
if [[ -n "${AGENDA_SEED_FILE:-}" ]]; then cp "$AGENDA_SEED_FILE" "$APP/Contents/Resources/initial-agenda.json"; fi
if [[ -n "${PET_ART_DIR:-}" ]]; then
  for frame in "$PET_ART_DIR"/cat-[0-9][0-9].png; do
    [[ -f "$frame" ]] || continue
    cp "$frame" "$APP/Contents/Resources/"
  done
fi
if [[ -n "${AGENDA_SYNC_URL:-}" ]]; then /usr/libexec/PlistBuddy -c "Add :CarlAgendaURL string $AGENDA_SYNC_URL" "$APP/Contents/Info.plist"; fi
codesign --force --deep --sign - "$APP"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$PWD/build/CarlPet-$ARCH.zip"
echo "$PWD/build/CarlPet-$ARCH.zip"
