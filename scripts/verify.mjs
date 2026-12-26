// Run the whole verification sequence even after a failure, retaining each exit status.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const logs = mkdtempSync(join(tmpdir(), "velo-verify-"));
console.log("Verification logs", logs);
for (const step of ["typecheck", "lint", "test", "build"]) {
  const file = join(logs, step + ".log");
  console.log("Running", step, file);
  const fd = openSync(file, "w", 0o600);
  try {
    const { status, error, signal } = spawnSync("npm", step === "test" ? ["test"] : ["run", step], {
      stdio: ["ignore", fd, fd],
    });
    if (signal) {
      console.error(step, "interrupted by", signal);
      process.exitCode = 1;
      break;
    }
    if (status !== 0) {
      console.error(step, "failed", error?.message ?? "exit " + status);
      process.exitCode = 1;
    } else {
      console.log(step, "passed");
    }
  } finally {
    closeSync(fd);
  }
}
