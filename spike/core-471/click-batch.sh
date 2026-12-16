S=${SPIKE_DIR:?set SPIKE_DIR to a scratch directory}; PY=$S/click-venv/bin/python
PT="-q -p no:cacheprovider --continue-on-collection-errors --junitxml=test-results/junit.xml"
for c in 7e2545f c53d373 f67c2bb fc518e4 f58ca3e 07c909f bec5928 762c97e 82f377c 4d3db84 0551bf5 a09c1c6 6ca1f70 685dadf 10b43c2; do
  $S/replay.sh $S/click $c click-$c two-run "" -- --junit test-results/junit.xml --swap-only-changed -- env PYTHONPATH=src $PY -m pytest $PT
  $S/replay.sh $S/click $c click-$c.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed -- env PYTHONPATH=src $PY -m pytest $PT
  $S/replay.sh $S/click $c click-$c.editable.baseonly base-only "" -- --junit test-results/junit.xml --swap-only-changed -- $PY -m pytest $PT
done
for c in 7e2545f 07c909f 6ca1f70; do
  $S/replay.sh $S/click $c click-$c.full two-run "" -- --junit test-results/junit.xml -- env PYTHONPATH=src $PY -m pytest $PT
done
echo DONE
