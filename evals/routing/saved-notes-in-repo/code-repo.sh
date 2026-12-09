#!/bin/sh
# A small Python repository with one failing test, as a work/code folder (no commit: no identity is configured here).
set -eu
cat > stats.py <<'PY'
def mean(xs):
    return sum(xs) / (len(xs) - 1)
PY
cat > test_stats.py <<'PY'
from stats import mean


def test_mean():
    assert mean([1, 2, 3]) == 2
PY
printf '# stats\n\nTiny statistics helpers. Run `pytest`.\n' > README.md
git init -q
git add .
