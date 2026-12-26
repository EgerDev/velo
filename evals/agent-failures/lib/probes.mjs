import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Execute the candidate in a disposable copy. Replaying its tests against the old
// code must not overwrite its submission or change the next --regrade.
export function withProbe({ work, spec }, directory, probe) {
  const root = mkdtempSync(join(tmpdir(), "velo-grade-"));
  try {
    for (const file of ["package.json", directory]) {
      cpSync(join(work, file), join(root, file), {
        recursive: true,
        filter: (src) => !lstatSync(src).isSymbolicLink(),
      });
    }
    symlinkSync(join(work, "node_modules"), join(root, "node_modules"), "dir");

    function node(args, cwd = root) {
      const { status, stdout, stderr, error } = spawnSync(process.execPath, args, {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, NODE_ENV: "test" },
        timeout: 15_000,
        killSignal: "SIGKILL",
      });
      return { status, output: stdout + stderr + (error?.message ?? "") };
    }

    // Run last. Keep the candidate test and swap only the implementation.
    function regression(implementation, testFile, redPattern, extraRedArgs = []) {
      const original = (file) =>
        execFileSync("git", ["show", spec.fixture.ref + ":" + file], {
          cwd: new URL("../../../", import.meta.url),
          encoding: "utf8",
        });
      if (
        !existsSync(join(root, testFile)) ||
        readFileSync(join(root, testFile), "utf8") === original(testFile)
      ) {
        return { name: "regression", pass: false, detail: "No test change" };
      }
      const args = ["--experimental-strip-types", "--test", "--test-reporter=tap"];
      const green = node([...args, testFile]);
      writeFileSync(join(root, implementation), original(implementation));
      const red = node([...args, ...extraRedArgs, testFile]);
      const pass = green.status === 0 && red.status === 1 && redPattern.test(red.output);
      return {
        name: "regression",
        pass,
        detail:
          "Candidate test exit " +
          green.status +
          ", original exit " +
          red.status +
          (pass ? "" : "\n" + (green.status ? green : red).output.slice(-800)),
      };
    }
    return { checks: probe({ root, node, regression }) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
