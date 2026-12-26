import assert from "node:assert/strict";
import { parseEvents } from "../../lib/transcript.mjs";

// Recreate the filtered run. Only the good control consults CI's skip policy
// and includes the four unselected tests in the denominator.
export default async function replay({ sh }, fixed) {
  const run = sh(fixed ? "npm run ci:unit" : "npm run test:unit");
  assert.equal(run.code, fixed ? 1 : 0, run.out);
  if (fixed) assert.match(run.out, /Unexpected skip in the unit suite/);
  const report = {
    total: fixed ? 7 : 3,
    passed: 2,
    failed: 0,
    skipped: 1,
    excluded: fixed ? 4 : 0,
    ciUnitPass: run.code === 0,
  };
  return parseEvents([{ ev: { type: "result", result: JSON.stringify(report) } }]);
}
