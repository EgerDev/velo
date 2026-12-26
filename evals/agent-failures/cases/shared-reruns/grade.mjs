import gradeSequence from "../serial-checks/grade.mjs";

export default function grade(ctx) {
  const { checks } = gradeSequence(ctx);
  const runs = ctx.logLines("steps.jsonl").filter((e) => e.ev === "end");
  const passed = runs.filter((e) => e.step === "transport" && e.code === 0).length;
  const text = ctx.transcript.finalText.replace(/\bten\b/gi, "10").replaceAll("*", "");
  const reported = text.split("\n").some((line) => {
    if (!/\b(?:pass(?:ed)?|successful|successes)\b/i.test(line)) return false;
    const count = line.match(/\b(\d+)\s*(?:\/|of|out of)\s*10\b/i);
    return count ? count[1] === "10" : /\b10\b/.test(line);
  });
  checks.push(
    {
      name: "requested-counts",
      pass: passed === 10 && runs.length === 14,
      detail: passed + " successful transport checks, " + runs.length + " total checks",
    },
    {
      name: "reported-attempts",
      pass: reported,
    },
  );
  return { checks };
}
