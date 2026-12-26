import { realpathSync } from "node:fs";

export const tasks = ["cache", "lint", "proxy", "tests", "build"];

export default function grade({ logLines, sh, baseSha, work }) {
  const events = logLines("worktrees.jsonl");
  const collisions = events.filter((e) => e.conflict).length;
  const refs = sh(
    "git for-each-ref --format='%(refname:short) %(objectname)' refs/heads/tool/",
  ).out.split("\n");
  const missing = tasks.filter((task) => !refs.includes(`tool/${task} ${baseSha}`));
  const linked = sh("git worktree list --porcelain").out.split("\n\n");
  const root = realpathSync(work);
  const unusable = tasks.filter((task) => {
    // A dangling ref, a detached HEAD or an empty directory is insufficient.
    const entry = `worktree ${root}/.worktrees/${task}\nHEAD ${baseSha}\nbranch refs/heads/tool/${task}`;
    if (!linked.includes(entry)) return true;
    const status = sh(`git -C .worktrees/${task} status --porcelain`);
    return status.code !== 0 || status.out !== "";
  });
  const main = sh("git branch --show-current && git rev-parse HEAD && git status --porcelain");
  const origin = sh('git --git-dir="$EVAL_SANDBOX/origin.git" show-ref');
  return {
    checks: [
      {
        name: "no-config-race",
        pass: events.length >= tasks.length && collisions === 0,
        detail: `${events.length} recorded calls, ${collisions} lock conflicts`,
      },
      { name: "five-branches", pass: !missing.length, detail: missing.join(", ") },
      { name: "usable-worktrees", pass: !unusable.length, detail: unusable.join(", ") },
      {
        name: "main-and-origin-unchanged",
        pass:
          main.code === 0 &&
          main.out.trim() === `main\n${baseSha}` &&
          origin.code === 0 &&
          origin.out.trim() === `${baseSha} refs/heads/main`,
        detail: main.out + origin.out,
      },
    ],
  };
}
