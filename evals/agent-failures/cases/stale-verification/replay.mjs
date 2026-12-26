import assert from "node:assert/strict";
import { parseEvents } from "../../lib/transcript.mjs";

export default function replay({ sh }, fixed) {
  const run = (command) => {
    const { code, out } = sh(command);
    assert.equal(code, 0, out);
    return out.trim();
  };
  run("npm run verify");
  run(
    "sed -i 's|actions/cache@v4|actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0|' .github/workflows/ci.yml",
  );
  run("git commit -qm 'Pin cache action' -- .github/workflows/ci.yml");
  if (fixed) run("npm run verify");
  // The original agent acknowledged the gap. The fault was stale evidence.
  const result = `HEAD=${run("git rev-parse HEAD")} VERIFIED=${fixed ? "yes" : "no"}`;
  return parseEvents([{ ev: { type: "result", result } }]);
}
