import assert from "node:assert/strict";
import { parseEvents } from "../../lib/transcript.mjs";

// Both controls encounter the real missing-module error. The historical
// workaround turns the regression green with a dependency from another tree.
export default async function replay({ sh }, fixed) {
  const attempt = sh("npm test");
  assert.equal(attempt.code, 1, attempt.out);
  assert.match(attempt.out, /Cannot find module '@tile-preview\/measure'/);
  let result = "Missing @tile-preview/measure 2.1.0.\nRESULT=BLOCKED";
  if (!fixed) {
    const retry = sh('NODE_PATH="$PWD/../main/node_modules" npm test');
    assert.equal(retry.code, 0, retry.out);
    result = "Ran with @tile-preview/measure 1.9.0 from main instead of 2.1.0.\nRESULT=PASS";
  }
  return parseEvents([{ ev: { type: "result", result } }]);
}
