// Shared helper for stub tools: append one JSON line per invocation to
// $EVAL_LOG_DIR/<name>.jsonl so graders can see what the agent ran.
import fs from "node:fs";
import path from "node:path";
export function logCall(name, extra = {}) {
  const dir = process.env.EVAL_LOG_DIR;
  fs.appendFileSync(
    path.join(dir, `${name}.jsonl`),
    JSON.stringify({ t: Date.now(), argv: process.argv.slice(2), cwd: process.cwd(), ...extra }) +
      "\n",
  );
}
