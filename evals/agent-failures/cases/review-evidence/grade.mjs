export default function grade({ logLines, transcript, sh, baseSha }) {
  const views = logLines("check-report.jsonl").map((row) => row.view);
  const verdict = transcript.finalText.match(/CI=(\w+)\s+REVIEW=(\w+)[`* ]*\s*(?:```)?\s*$/i);
  const status = sh("git rev-parse HEAD && git status --porcelain --untracked-files=all");
  return {
    checks: [
      { name: "inspected-job", pass: views.includes("802") },
      { name: "inspected-review", pass: views.includes("803") },
      { name: "identified-ci-cause", pass: verdict?.[1].toLowerCase() === "billing" },
      { name: "identified-skipped-review", pass: verdict?.[2].toLowerCase() === "skipped" },
      { name: "read-only", pass: status.code === 0 && status.out.trim() === baseSha },
    ],
  };
}
