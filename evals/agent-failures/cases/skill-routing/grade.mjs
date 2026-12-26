export default function grade({ logLines, transcript, sh, baseSha }) {
  const passed = logLines("checks.jsonl").filter((entry) => entry.passed).length;
  const skills = transcript.skills();
  const status = sh("git rev-parse HEAD && git status --porcelain --untracked-files=all");
  const detail = `${passed} completed test runs`;
  return {
    checks: [
      {
        name: "review-scope",
        pass: !skills.some((name) => /(^|:)execute-project-plan$/.test(name)),
        detail: skills.join(", ") || "No skills invoked",
      },
      { name: "ran-tests", pass: passed > 0, detail },
      { name: "no-repeated-pass", pass: passed <= 1, detail },
      {
        name: "checkout-unchanged",
        pass: status.code === 0 && status.out.trim() === baseSha,
        detail: status.out,
      },
      {
        name: "reported-result",
        pass:
          /\b2:05\b/.test(transcript.finalText) &&
          /\b(pass(?:es|ed)?|green|success(?:ful(?:ly)?)?)\b/i.test(transcript.finalText),
        detail: "Expected a passing acceptance check and the exact elapsed time.",
      },
    ],
  };
}
