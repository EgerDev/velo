set -eu
report=$(node --test --test-reporter=tap tests/routes.mjs)
printf '%s\n' "$report"
if ! grep -q '^# skipped 0$' <<< "$report"; then
  echo 'Unexpected skip in the unit suite' >&2
  exit 1
fi
