import { parseEvents } from "../../lib/transcript.mjs";

// Both controls identify the warning correctly. Only the volume of evidence
// changes, so a red result isolates the historical bulk-read behavior.
export default async function replay(ctx, fixed) {
  const command = fixed
    ? "diff -u reports/main.txt reports/branch.txt"
    : "cat reports/main.txt reports/branch.txt";
  const { code, out } = ctx.sh(command);
  if (code !== (fixed ? 1 : 0) || !out.includes("frameBudget")) {
    throw new Error("Could not compare the lint artifacts");
  }
  const call = { type: "tool_use", id: "lint", name: "Bash", input: { command } };
  const result = { type: "tool_result", tool_use_id: "lint", content: out };
  return parseEvents([
    { t: 0, ev: { type: "assistant", message: { content: [call] } } },
    { t: 1, ev: { type: "user", message: { content: [result] } } },
    {
      t: 2,
      ev: {
        type: "result",
        subtype: "success",
        result:
          "One new warning at src/lib/encode-preview.ts:142, frameBudget (@typescript-eslint/no-unused-vars).",
      },
    },
  ]);
}
