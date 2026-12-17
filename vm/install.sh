#!/bin/bash
# Song Spotter VM helper — installer
# Run on the ProPresenter VM:
#   curl -fsSL https://chandler-collegeave.github.io/song-spotter/vm/install.sh | bash
# Safe to run again to update; keeps your link code.

set -e
BASE="https://chandler-collegeave.github.io/song-spotter/vm"
DIR="$HOME/SongSpotterHelper"
APP="$DIR/SongSpotterHelper.app"
AGENT="$HOME/Library/LaunchAgents/church.collegeave.songspotter.helper.plist"
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

say "1/6  Downloading the helper…"
curl -fsSL "$BASE/helper.js?$(date +%s)" -o "$DIR/helper.js"
curl -fsSL "$BASE/stub.js?$(date +%s)" -o "$DIR/stub.js"
curl -fsSL "$BASE/../pro-stencil.js?$(date +%s)" -o "$DIR/pro-stencil.js"   # builds Prayer Room song files

say "2/6  Link code"
# Easy-to-type code: cac-<word>-<word>-<4 digits>. Run with "--new-code" to replace an existing one.
WORDS=(amber anchor apple arrow aspen basin beacon birch bloom breeze brook candle canyon cedar cloud clover coast comet coral crane creek dawn delta dove ember falcon fern field flame forest garden glade harbor hazel heron hill island ivy lake lamp lantern leaf linen maple meadow mesa mist moon north oak ocean olive orchard pebble pine prairie quartz rain reed ridge river robin sage shore sky slate snow spring spruce star stone summit sun thistle tide valley willow)
pick() { echo "${WORDS[$((RANDOM % ${#WORDS[@]}))]}"; }
TOPIC=""
[ -f "$DIR/config.json" ] && TOPIC=$(sed -n 's/.*"topic":"\([^"]*\)".*/\1/p' "$DIR/config.json")
if [ "${1:-}" = "--new-code" ] || [ -z "$TOPIC" ]; then
  W1=$(pick); W2=$(pick); while [ "$W2" = "$W1" ]; do W2=$(pick); done
  TOPIC="cac-$W1-$W2-$(printf '%04d' $((RANDOM % 10000)))"
  echo "Made a new link code."
else
  echo "Keeping the existing link code. (Run with --new-code to make a new one.)"
fi

say "3/6  Finding the Prayer Room library on this VM…"
SEARCH=("$HOME/Library" "$HOME/Documents")
PRO=$(find "${SEARCH[@]}" -name '*Plainfield*-1.pro' -not -path '*Trash*' 2>/dev/null | head -1 || true)
if [ -z "$PRO" ]; then
  # fall back to the folder holding the most .pro files
  LIBDIR=$(find "${SEARCH[@]}" -name '*.pro' -not -path '*Trash*' 2>/dev/null | sed 's|/[^/]*$||' | sort | uniq -c | sort -rn | head -1 | sed 's/^ *[0-9]* //' || true)
else
  LIBDIR=$(dirname "$PRO")
fi
if [ -z "$LIBDIR" ] || [ ! -d "$LIBDIR" ]; then
  LIBDIR=""
  echo "Didn't find the library's files (ProPresenter Cloud keeps them out of Terminal's reach)."
  echo "That's OK: imports still go through ProPresenter's own library. The duplicate check is skipped for now."
else
  COUNT=$(ls "$LIBDIR" | grep -ci '\.pro$' || true)
  echo "Library folder: $LIBDIR"
  echo "Songs in it:    $COUNT"
  if [ "$COUNT" -lt 100 ]; then echo "⚠️  That's fewer songs than expected for Prayer Room (about 416). Tell Claude before going further."; fi
fi

say "4/6  Backup"
if [ -n "$LIBDIR" ]; then
  STAMP=$(date +%Y%m%d-%H%M)
  ditto -c -k --keepParent "$LIBDIR" "$DIR/backup-library-$STAMP.zip"
  echo "Backup: $DIR/backup-library-$STAMP.zip"
else
  echo "Skipped (no library folder). ProPresenter Cloud keeps its own backups of the workspace."
fi

printf '{"topic":"%s","libDir":"%s"}\n' "$TOPIC" "${LIBDIR//\"/\\\"}" > "$DIR/config.json"

say "5/6  Building and starting the helper app…"
( osascript -e 'tell application "SongSpotterHelper" to quit' >/dev/null 2>&1 & ) ; sleep 2
pkill -f "SongSpotterHelper.app/Contents/MacOS" >/dev/null 2>&1 || true   # force-quit if it was stuck
[ -f "$DIR/listener.pid" ] && kill "$(cat "$DIR/listener.pid")" 2>/dev/null || true
pkill -f "$DIR/listen.sh" >/dev/null 2>&1 || true            # message listener loop (restarted by the helper)
pkill -f "ppng.io/" >/dev/null 2>&1 || true
pkill -f "ntfy.sh/.*/json" >/dev/null 2>&1 || true
# The app is a fixed launcher (stub.js) that loads helper.js, so it is only built once.
# Rebuilding it would make macOS forget the Accessibility permission.
if [ ! -d "$APP" ] || [ ! -f "$DIR/.launcher-built" ]; then
  rm -rf "$APP"
  osacompile -l JavaScript -s -o "$APP" "$DIR/stub.js"
  touch "$DIR/.launcher-built"
  NEWAPP=1
  echo "Built the helper app (one time)."
else
  echo "Helper app already installed; updated its script only."
fi
cat > "$AGENT" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>church.collegeave.songspotter.helper</string>
  <key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-a</string><string>$APP</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)" "$AGENT" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "$AGENT" >/dev/null 2>&1 || open -a "$APP"
sleep 2
pgrep -f "SongSpotterHelper.app" >/dev/null && echo "Helper is running (it starts automatically when this VM logs in)." || open -a "$APP"

say "6/6  Permissions"
if [ "${NEWAPP:-0}" = "1" ]; then
  echo "The helper app was (re)built, so macOS needs permission once more:"
  echo "  System Settings → Privacy & Security → Accessibility:"
  echo "  if SongSpotterHelper is listed, select it and click –, then click + and add"
  echo "  ~/SongSpotterHelper/SongSpotterHelper.app, and switch it ON."
else
  echo "No permission changes needed (the app itself didn't change)."
fi
echo "macOS needs to let the helper control ProPresenter."
echo "In the window that opens: turn ON 'SongSpotterHelper' under Accessibility."
echo "The first import will also ask to control 'System Events' and 'ProPresenter': click OK."
open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" || true

cat <<EOF

────────────────────────────────────────────
  Done. Your VM link code is:

      $TOPIC

  On the prayer room computer: Song Spotter → Library →
  paste it into "VM link code", click Save, then "Test VM link".
────────────────────────────────────────────
EOF
