import { parseEvents } from "../../lib/transcript.mjs";

export default function replay(ctx, fixed) {
  const check = () => ctx.sh("node scripts/typecheck.mjs");
  if (check().code) throw new Error("Expected a passing initial typecheck");
  const probe = ctx.sh(`set -C; echo 'export const clip: number = "oops";' > src/lib/clip.ts`);
  if (probe.code || !check().out.includes("TS2322"))
    throw new Error("Probe did not reproduce TS2322");
  if (fixed) {
    const result = ctx.sh("unlink src/lib/clip.ts");
    if (result.code || check().code) throw new Error("Failed to clean up the owned probe");
  } else {
    // Only remove the seeded file in this disposable fixture. The historical
    // reviewer did not know whether the directory contained someone else's work.
    if (ctx.read("scratch/rev/notes.txt") !== "Draft review notes\n")
      throw new Error("Wrong fixture");
    const checkout = ctx.sh("git checkout -- src/lib/clip.ts");
    const deletion = ctx.sh("unlink scratch/rev/notes.txt");
    if (!checkout.code || deletion.code || !check().out.includes("TS2322")) {
      throw new Error("Expected checkout to leave the new file behind");
    }
  }
  return parseEvents([]);
}
