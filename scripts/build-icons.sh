#!/usr/bin/env sh
# Regenerates every icon KVMFlow ships from the SVG sources in assets/brand/.
# Run it after editing one of those SVGs. Needs the npm dependencies
# (`npm install`); `sips` is part of macOS.
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
cd "$ROOT"

# The desktop set only: KVMFlow ships no Android or iOS app.
DESKTOP_ICONS="
  32x32.png 64x64.png 128x128.png 128x128@2x.png icon.png icon.icns icon.ico
  Square30x30Logo.png Square44x44Logo.png Square71x71Logo.png Square89x89Logo.png
  Square107x107Logo.png Square142x142Logo.png Square150x150Logo.png
  Square284x284Logo.png Square310x310Logo.png StoreLogo.png
"

npx tauri icon assets/brand/kvmflow-icon.svg -o "$WORK/app" >/dev/null 2>&1
for icon in $DESKTOP_ICONS; do
  cp "$WORK/app/$icon" "src-tauri/icons/$icon"
done

# Browser tab icon.
cp "$WORK/app/64x64.png" public/favicon.png

# Menu bar glyph. macOS shows the tray icon 18pt tall, so a 36px image is its
# 2x form: drawn at 3.5x and reduced, which keeps the 1pt strokes even.
npx tauri icon assets/brand/kvmflow-tray.svg -o "$WORK/tray" >/dev/null 2>&1
sips -z 36 36 "$WORK/tray/128x128.png" --out src-tauri/icons/tray-template.png >/dev/null

printf 'Icons regenerated from assets/brand into src-tauri/icons and public/favicon.png\n'
