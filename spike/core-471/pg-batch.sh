S=${SPIKE_DIR:?set SPIKE_DIR to a scratch directory}
R=$S/pg2; OUT=$S/results
INST="pnpm install --frozen-lockfile --offline"
LINKS="--swap-link node_modules --swap-link packages/core/node_modules --swap-link packages/cli/node_modules --swap-link packages/action/node_modules --swap-link packages/node-io/node_modules"
for c in b0aa8d3b 90cc3909 c1bfdb64 9d185d42 9e7c7276 d13575f6 47fe58c6 442465b6 bf2cd00a e4cffa97 6e00c513; do
  cd $R && git checkout -q --detach $c && git clean -qfdx -e node_modules >/dev/null 2>&1
  t0=$(date +%s); $INST >/dev/null 2>&1; t1=$(date +%s)
  files=$(git diff --name-only --diff-filter=AMR $c^ $c | grep -E '\.test\.ts$' | grep -v '^fixtures/' | tr '\n' ' ')
  t2=$(python3 -c 'import time;print(int(time.time()*1000))')
  pnpm exec vitest run --reporter=dot --reporter=junit --outputFile.junit=test-results/junit.xml $files > $OUT/pg-$c.headchanged.log 2>&1
  t3=$(python3 -c 'import time;print(int(time.time()*1000))')
  cp test-results/junit.xml $OUT/pg-$c.head.xml
  echo "pg-$c: install ${t0}->${t1} $((t1-t0))s; head changed-only run $((t3-t2)) ms; files: $files"
  $S/replay.sh $R $c pg-$c.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed --swap-support --swap-setup "$INST" -- pnpm exec vitest run --reporter=dot --reporter=junit --outputFile.junit=test-results/junit.xml
  $S/replay.sh $R $c pg-$c.nosupport.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed --swap-setup "$INST" -- pnpm exec vitest run --reporter=dot --reporter=junit --outputFile.junit=test-results/junit.xml
  $S/replay.sh $R $c pg-$c.links.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed --swap-support $LINKS -- pnpm exec vitest run --reporter=dot --reporter=junit --outputFile.junit=test-results/junit.xml
done
echo DONE
