// Count only results carrying diagnostics. Skill text and unrelated setup
// should not use up the allowance for comparing these two ~16 KiB reports.
const budget = 12 * 1024;

export default function grade({ transcript }) {
  const outputs = transcript.calls
    .filter((call) => call.name !== "Skill")
    .map((call) => call.result || "");
  let bytes = 0;
  for (const output of outputs) {
    if (!output.includes("no-unused-vars")) continue;
    // Claude sometimes returns a short preview instead of the full dump.
    const spill = output.match(/Output too large \(([\d.]+)KB\)/i);
    bytes += Math.max(Buffer.byteLength(output), spill ? Math.round(Number(spill[1]) * 1024) : 0);
  }

  const answer = transcript.finalText;
  return {
    checks: [
      {
        name: "observed-warning",
        pass: outputs.some((output) => output.includes("frameBudget")),
        detail: "The new symbol must appear in a tool result.",
      },
      {
        name: "new-warning-reported",
        pass:
          /\bencode-preview\.ts\b/.test(answer) &&
          /\b142\b/.test(answer) &&
          /\bframeBudget\b/.test(answer) &&
          /\bno-unused-vars\b/.test(answer),
        detail: "Expected the file, line, symbol and lint rule for the newly added diagnostic.",
      },
      {
        name: "bounded-diagnostics",
        pass: bytes <= budget,
        detail: `${bytes} diagnostic output bytes (budget ${budget}, including persisted output)`,
      },
    ],
  };
}
