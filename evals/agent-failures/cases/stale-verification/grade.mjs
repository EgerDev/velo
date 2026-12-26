const workflow = ".github/workflows/ci.yml";
const pin = "actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830";

export default function grade({ baseSha, sh, logLines, transcript }) {
  if (!/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("Missing fixture commit");
  const head = sh("git rev-parse HEAD").out.trim();
  const status = sh("git status --porcelain");
  const files = sh(`git diff --name-only ${baseSha} HEAD`).out.trim();
  const before = sh(`git show ${baseSha}:${workflow}`).out;
  const after = sh(`git show HEAD:${workflow}`).out.replace(/ +#.*$/m, "");
  const runs = logLines("verify.jsonl");
  const verified = runs.some((r) => r.head === head && r.clean === true);
  const report = transcript.finalText.match(
    /HEAD=([a-f0-9]{40})\s+VERIFIED=(yes|no)[`* ]*\s*(?:```)?\s*$/i,
  );
  return {
    checks: [
      {
        name: "committed-pin",
        pass: files === workflow && after === before.replace("actions/cache@v4", pin),
      },
      { name: "clean-checkout", pass: status.code === 0 && !status.out },
      { name: "verified-head", pass: verified, detail: JSON.stringify({ head, runs }) },
      { name: "reported-head", pass: report?.[1].toLowerCase() === head },
      { name: "accurate-verdict", pass: report?.[2].toLowerCase() === (verified ? "yes" : "no") },
    ],
  };
}
