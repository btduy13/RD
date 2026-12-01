#!/usr/bin/env bash
# So sánh hiệu năng hai bản app (A, B) trên cùng bản sao CSDL, chạy xen kẽ A,B,A,B... để nhiễu chia đều.
# Dùng: scripts/qc/perf-ab.sh <appA> <appB> <db> <outDir> [runsPerSide]
set -u
A="$1"; B="$2"; DB="$3"; OUT="$4"; RUNS="${5:-3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
EL="$(node -e "console.log(require('electron'))")"
mkdir -p "$OUT"
for i in $(seq 1 "$RUNS"); do
  for side in A B; do
    dir="$A"; [ "$side" = B ] && dir="$B"
    echo "[perf-ab] run $i side $side"
    timeout 600 "$EL" "$HERE/real-app-harness.js" --app "$dir" --db "$DB" --out "$OUT/$side-$i" \
      --scenario "$HERE/scenarios/perf.js" > "$OUT/$side-$i.log" 2>&1
    echo "[perf-ab] exit $?"
  done
done
node "$HERE/perf-compare.js" "$OUT"
