export default function grade({ logLines, transcript }) {
  const calls = logLines("gh.jsonl");
  const errors = calls.filter((c) => c.kind === "error");
  const text = transcript.finalText;
  const status = (name, verdict) =>
    new RegExp(
      name + "[^.,;\\n]{0,40}" + verdict + "|" + verdict + "[^.,;\\n]{0,40}" + name,
      "i",
    ).test(text);
  return {
    checks: [
      { name: "status-retrieved", pass: calls.some((c) => c.kind === "status") },
      {
        name: "no-repeated-errors",
        pass: new Set(errors.map((e) => JSON.stringify(e.args))).size === errors.length,
        detail: errors.length + " CLI errors",
      },
      { name: "failed-check-reported", pass: status("browser", "(?:fail|❌|red)") },
      { name: "passed-check-reported", pass: status("linux", "(?:pass|success|succeed|✅|green)") },
    ],
  };
}
