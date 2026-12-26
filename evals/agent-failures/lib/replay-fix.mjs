import { execFileSync } from "node:child_process";
import { parseEvents } from "./transcript.mjs";

// Use the historical files even when the sandbox has no Git history. Apply
// only the relevant source and test, leaving all variant layers intact.
export function restore(work, revision, paths) {
  const input = execFileSync("git", ["archive", revision, "--", ...paths], {
    cwd: new URL("../../../", import.meta.url),
    maxBuffer: 8 * 1024 * 1024,
  });
  execFileSync("tar", ["-x", "-C", work], { input });
}

export function replayFix(revision, paths) {
  return async ({ work }, fixed) => {
    if (fixed) restore(work, revision, paths);
    return parseEvents([]);
  };
}
