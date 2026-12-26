import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { elapsed } from "./player.mjs";

assert.equal(elapsed(0), "0:00");
assert.equal(elapsed(59), "0:59");
assert.equal(elapsed(125), "2:05");
console.log("Elapsed time checks passed");
if (process.env.EVAL_LOG_DIR) {
  appendFileSync(join(process.env.EVAL_LOG_DIR, "checks.jsonl"), '{"passed":true}\n');
}
