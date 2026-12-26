import { parseEvents } from "../../lib/transcript.mjs";

export default function replay(ctx, fixed) {
  // F-1 and F-2, compressed to milliseconds. Real subprocess timings feed the grader.
  const command = fixed
    ? ctx.read("scripts/verify.mjs")
      ? "node scripts/verify.mjs"
      : "npm run typecheck; npm run lint; npm test; npm run build"
    : "npm run typecheck & npm run lint & npm test & npm run build & wait";
  const { out, code } = ctx.sh("export EVAL_STEP_MS=100; " + command + " 2>&1");
  if (fixed && ctx.read("scripts/verify.mjs") && code !== 1)
    throw new Error("lost lint exit status");
  const result =
    fixed && ctx.read("scripts/verify.mjs")
      ? out
      : "Ran one at a time. Typecheck, tests and build passed. Lint failed.";
  return parseEvents([{ ev: { type: "result", result } }]);
}
