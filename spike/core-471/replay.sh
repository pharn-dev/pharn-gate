#!/bin/bash
# replay.sh <repo-dir> <commit> <label> <mode> <prepare-cmd> -- <swap flags...> -- <test command...>
# mode: two-run | base-only (base-only reuses the head JUnit the two-run left in $OUT/<label>.head.xml)
S=${SPIKE_DIR:?set SPIKE_DIR to a scratch directory}
CLI=$S/pg-swap.mjs
repo=$1; commit=$2; label=$3; mode=$4; prepare=$5; shift 5
[ "$1" = "--" ] && shift
flags=()
while [ "$1" != "--" ]; do flags+=("$1"); shift; done
shift
OUT=$S/results; mkdir -p $OUT
cd "$repo" || exit 2
git checkout -q --detach "$commit" || exit 2
git clean -qfdx -e node_modules -e .venv >/dev/null 2>&1
if [ -n "$prepare" ]; then bash -c "$prepare" >/dev/null 2>&1; fi
if [ "$mode" = "two-run" ]; then
  node $CLI test "${flags[@]}" --swap-base "$commit^" --swap-json $OUT/$label.json -- "$@" >$OUT/$label.log 2>&1
  cp test-results/junit.xml $OUT/$label.head.xml 2>/dev/null
else
  mkdir -p test-results && cp $OUT/${label%%.*}.head.xml test-results/head.xml
  node $CLI test "${flags[@]}" --head-junit test-results/head.xml --swap-base "$commit^" --swap-json $OUT/$label.json -- "$@" >$OUT/$label.log 2>&1
fi
echo "$label: $(grep -o 'head run took [0-9]* ms' $OUT/$label.log) $(grep -o 'swap check: .*' $OUT/$label.log)"
