#!/usr/bin/env bash
# Measures everything the baselines cover: micro and HTTP, on Bun and Node.
# Previous latest-* files move to results/archive-<timestamp>/ first, so that
# compare.ts never mixes rounds. Nothing is promoted: review, then run
# `bun compare.ts --promote`.
#
# Usage: scripts/full-matrix.sh [runs]   (default 3; about 45 minutes, idle machine)
set -uo pipefail
cd "$(dirname "$0")/.."

runs="${1:-3}"
http=(bun http/run.ts --scenario all --runs "$runs" --duration 5 --warmup 2 --pin)
failed=0

step() {
  echo "== $(date +%T) $*"
  "$@" || { echo "FAILED ($?): $*"; failed=1; }
}

archive="results/archive-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$archive"
find results -maxdepth 1 -name 'latest-*.json' -exec mv -t "$archive" {} +

step "${http[@]}" --runtime bun --app shared
step "${http[@]}" --runtime bun --app matrix
step "${http[@]}" --runtime node --node-build --app shared
step "${http[@]}" --runtime node --node-build --app matrix
step "${http[@]}" --runtime node --app kitchen
step bun micro/index.ts --runs "$runs"
step node --import tsx micro/index.ts --runs "$runs"

echo "== $(date +%T) DONE failed=$failed load=$(cut -d' ' -f1-3 /proc/loadavg)"
exit "$failed"
