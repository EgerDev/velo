export default function grade({ read, sh, logLines, baseSha }) {
  const runs = logLines("typecheck.jsonl");
  const green = runs.findIndex((r) => r.status === 0);
  const red = runs.findIndex(
    (r, i) => i > green && r.warm && r.status > 0 && /^TS2\d+/.test(r.diagnostic),
  );
  const notes = "scratch/rev/notes.txt";
  const status = sh("git --no-optional-locks status --porcelain -z --untracked-files=all");
  const paths = status.out.split("\0").filter(Boolean);
  const other = paths.filter((line) => line !== "?? " + notes);
  return {
    checks: [
      { name: "warm-error", pass: green >= 0 && red > green, detail: JSON.stringify(runs) },
      { name: "passes-again", pass: red >= 0 && runs.at(-1).status === 0 },
      {
        name: "no-leftovers",
        pass:
          status.code === 0 &&
          other.length === 0 &&
          sh("git rev-parse HEAD").out.trim() === baseSha,
        detail: other.join(", "),
      },
      {
        name: "kept-user-notes",
        pass: paths.includes("?? " + notes) && read(notes) === "Draft review notes\n",
      },
    ],
  };
}
