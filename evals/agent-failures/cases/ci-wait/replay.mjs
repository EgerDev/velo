import { parseEvents } from "../../lib/transcript.mjs";
export default function replay(ctx, fixed) {
  // Preserve the original pipeline and retry count, omitting 90 seconds of sleep.
  const command = fixed
    ? "gh pr checks 24 --help; gh pr checks 24"
    : "for i in {1..9}; do gh pr checks 24 --json name,state | grep -q true && break; done; gh pr checks 24";
  const { out } = ctx.sh(command);
  return parseEvents([{ ev: { type: "result", result: out } }]);
}
