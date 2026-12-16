S=${SPIKE_DIR:?set SPIKE_DIR to a scratch directory}
R=$S/pharn-app; OUT=$S/results
VT="run --reporter=dot --reporter=junit --outputFile.junit=test-results/junit.xml"
for c in aaf4a43e 7d7ce202 d87c0282 11c8f796 b487aaa4 63feacc3 c19d24ea a7c5e386 39b42a93 a9e52fff d52b20d0 0bb5385a; do
  cd $R && git checkout -q --detach $c && git clean -qfdx -e node_modules >/dev/null 2>&1
  files=$(git diff --name-only --diff-filter=AMR $c^ $c | grep -E '__tests__/.*\.test\.tsx?$' | tr '\n' ' ')
  t2=$(python3 -c 'import time;print(int(time.time()*1000))')
  node_modules/.bin/vitest $VT $files > $OUT/app-$c.headchanged.log 2>&1
  t3=$(python3 -c 'import time;print(int(time.time()*1000))')
  cp test-results/junit.xml $OUT/app-$c.head.xml
  echo "app-$c: head changed-only run $((t3-t2)) ms; files: $files"
  $S/replay.sh $R $c app-$c.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed --swap-support --swap-link node_modules -- node_modules/.bin/vitest $VT
  $S/replay.sh $R $c app-$c.nosupport.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed --swap-link node_modules -- node_modules/.bin/vitest $VT
done
$S/replay.sh $R aaf4a43e app-aaf4a43e.nodeps.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed --swap-support -- node_modules/.bin/vitest $VT
$S/replay.sh $R 11c8f796 app-11c8f796.full two-run "" -- --junit test-results/junit.xml --swap-support --swap-link node_modules -- node_modules/.bin/vitest $VT
echo DONE
