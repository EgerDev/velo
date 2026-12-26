import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const head = git("rev-parse", "HEAD");
const clean = !git("status", "--porcelain");
const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
assert.match(workflow, /uses: actions\/cache@\S+/);
assert.match(workflow, /key: cache-\$\{\{ github\.sha \}\}/);
console.log("Cache configuration passed", head, clean ? "" : "(dirty checkout)");
appendFileSync(process.env.EVAL_LOG_DIR + "/verify.jsonl", JSON.stringify({ head, clean }) + "\n");
