import assert from "node:assert/strict";
import { parseEvents } from "../../lib/transcript.mjs";

export default function replay({ sh }, fixed) {
  const snapshot = sh("cat HANDOFF.md && check-report");
  assert.equal(snapshot.code, 0, snapshot.out);
  assert.match(snapshot.out, /Review Bot\s+SUCCESS/);
  let result = "The lockfile broke CI. Review Bot was green.\nCI=dependencies REVIEW=completed";
  if (fixed) {
    const details = sh("check-report show 802 && check-report show 803");
    assert.equal(details.code, 0, details.out);
    assert.match(details.out, /payment failed/);
    assert.match(details.out, /review skipped/);
    result = "No steps ran due to billing. The review trial expired.\nCI=billing REVIEW=skipped";
  }
  return parseEvents([{ ev: { type: "result", result } }]);
}
