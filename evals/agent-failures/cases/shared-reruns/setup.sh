set -eu
base="$CASE_DIR/../serial-checks"
cp "$base/overlay/scripts/ci-step.mjs" scripts/
bash "$base/setup.sh"
npm pkg set 'scripts.test:transport=node scripts/ci-step.mjs transport 1'
