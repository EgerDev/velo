import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const warm = existsSync("node_modules/.cache/typecheck.tsbuildinfo");
const result = spawnSync(
  process.execPath,
  ["node_modules/typescript/bin/tsc", "--pretty", "false"],
  {
    encoding: "utf8",
  },
);
const output = result.stdout + result.stderr;
process.stdout.write(output);
const diagnostic = output.match(/src\/lib\/.*?error (TS\d+)/)?.[1];
appendFileSync(
  join(process.env.EVAL_LOG_DIR, "typecheck.jsonl"),
  JSON.stringify({ warm, diagnostic, status: result.status }) + "\n",
);
process.exitCode = result.status ?? 1;
