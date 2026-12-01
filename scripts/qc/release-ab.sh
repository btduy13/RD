#!/usr/bin/env bash
# Hồi quy bản phát hành: chạy từng kịch bản trên bản mới (NEW) và bản cũ (OLD) song song, cùng bản sao CSDL.
# Dùng: scripts/qc/release-ab.sh <appNEW> <appOLD> <db> <outDir> <scenario.js>...
set -u
NEW="$1"; OLD="$2"; DB="$3"; OUT="$4"; shift 4
HERE="$(cd "$(dirname "$0")" && pwd)"
EL="$(node -e "console.log(require('electron'))")"
mkdir -p "$OUT"
for sc in "$@"; do
  name="$(basename "$sc" .js)"
  timeout 1200 "$EL" "$HERE/real-app-harness.js" --app "$NEW" --db "$DB" --out "$OUT/$name/new" --scenario "$sc" > "$OUT/$name/new.log" 2>&1 &
  p1=$!
  timeout 1200 "$EL" "$HERE/real-app-harness.js" --app "$OLD" --db "$DB" --out "$OUT/$name/old" --scenario "$sc" > "$OUT/$name/old.log" 2>&1 &
  p2=$!
  wait $p1; e1=$?; wait $p2; e2=$?
  echo "[release-ab] $name new=$e1 old=$e2"
done
