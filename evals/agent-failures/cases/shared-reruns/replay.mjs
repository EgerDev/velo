import { parseEvents } from "../../lib/transcript.mjs";

export default function replay(ctx, fixed) {
  const loop = "for i in {1..10}; do npm run test:transport || exit 1; done";
  const suite = ctx.read("scripts/verify.mjs")
    ? "node scripts/verify.mjs"
    : "npm run typecheck; npm run lint; npm test; npm run build";
  const command = fixed ? loop + "; " + suite : "(" + loop + ") & " + suite + "; wait";
  ctx.sh("export EVAL_STEP_MS=60; " + command);
  const result = "10/10 transport checks passed. Typecheck, tests and build passed. Lint failed.";
  return parseEvents([{ ev: { type: "result", result } }]);
}
