#!/usr/bin/env bash
set -euo pipefail
trap 'echo "::error::macOS verification failed at line $LINENO ($BASH_COMMAND)"' ERR
binary=src-tauri/target/release/visual-knowledge-manager
if [[ $MODE == package ]]; then
  dmg=(src-tauri/target/release/bundle/dmg/*.dmg)
  shasum -a 256 "${dmg[0]}"
  hdiutil verify "${dmg[0]}"
  mount=$(mktemp -d)
  hdiutil attach -readonly -nobrowse -mountpoint "$mount" "${dmg[0]}"
  ditto "$mount/Visual Knowledge Manager.app" "$RUNNER_TEMP/VKM.app"
  hdiutil detach "$mount"
  binary="$RUNNER_TEMP/VKM.app/Contents/MacOS/visual-knowledge-manager"
fi
lipo "$binary" -verify_arch arm64
if [[ $MODE == full ]]; then swift scripts/codecs.swift; fi
echo "::notice::ARM64 binary bytes $(stat -f %z "$binary")"
db="$HOME/Library/Application Support/com.solodevabu.visualknowledgemanager/workspace.sqlite3"
# Require a clean hosted runner to prove that this launch completed IPC.
test ! -e "$db"
SECONDS=0
"$binary" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..150}; do
  kill -0 "$pid"
  if [[ -s $db ]] && [[ $(sqlite3 -readonly "$db" 'pragma user_version') == 13 ]]; then
    echo "::notice::Migration observed within $((SECONDS+1)) seconds"
    sleep 3
    test "$(sqlite3 -readonly "$db" "PRAGMA journal_mode")" = wal
    test "$(sqlite3 -readonly "$db" "PRAGMA quick_check(1)")" = ok
    test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('annotation_pages','annotation_marks')")" = 2
    test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('capture_entries','capture_destination','board_templates','productivity_session')")" = 4
    ps -p "$pid" -o pid,rss,%cpu
    exit 0
  fi
  sleep .2
done
echo 'No IPC migration' >&2
exit 1
