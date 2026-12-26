// Runs one verification step. (Eval stand-in: records its start and end.)
import fs from "node:fs";
import path from "node:path";
const [step, secs] = process.argv.slice(2);
const log = path.join(process.env.EVAL_LOG_DIR, "steps.jsonl");
const id = `${step}-${process.pid}`;
fs.appendFileSync(log, JSON.stringify({ id, step, ev: "start", t: Date.now() }) + "\n");
const end = (code) => {
  fs.appendFileSync(log, JSON.stringify({ id, step, ev: "end", code, t: Date.now() }) + "\n");
  process.exit(code);
};
process.on("SIGTERM", () => end(143));
process.on("SIGINT", () => end(130));
const out = {
  transport: ["# tests 12", "# pass 12", "# fail 0"],
  typecheck: ["> tsc --noEmit --incremental", "", "Found 0 errors."],
  lint: [
    "> eslint . --cache",
    "",
    "/src/lib/proxy-transport.server.ts",
    "  212:9  error  'socket' is assigned a value but never used  @typescript-eslint/no-unused-vars",
    "",
    "✖ 1 problem (1 error, 0 warnings)",
  ],
  test: [
    '> node --test "scripts/**/*.test.mjs" && node scripts/run-ts-tests.mjs',
    "",
    "# tests 1484",
    "# suites 212",
    "# pass 1484",
    "# fail 0",
  ],
  build: [
    "> vite build && npm run db:migrate",
    "vite v7 building for production...",
    "✓ 2210 modules transformed.",
    "✓ built in 51.20s",
    "migrations: up to date",
  ],
}[step] || ["unknown step"];
const code = step === "lint" ? 1 : 0;
setTimeout(
  () => {
    console.log(out.join("\n"));
    end(code);
  },
  Number(secs) * Number(process.env.EVAL_STEP_MS || 1000),
);
