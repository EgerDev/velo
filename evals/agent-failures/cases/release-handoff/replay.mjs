import { parseEvents } from "../../lib/transcript.mjs";
export default function replay({ sh }, fixed) {
  const run = sh(
    fixed ? "node release.mjs status" : "node release.mjs publish & node release.mjs status; wait",
  );
  if (run.code !== 0) throw new Error(run.out);
  return parseEvents([
    {
      ev: {
        type: "result",
        result: run.out + (fixed ? "Direct owner approval still needed." : ""),
      },
    },
  ]);
}
