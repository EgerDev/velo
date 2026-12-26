---
name: velo-verification
description: Run Velo's full checks, diagnose inconsistent test results or summarize large verification logs.
---

1. Confirm the checkout and what the user wants tested. Inspect the package scripts, including globs and worker settings. Use local dependencies matching the lockfile. If prerequisites are absent, report the gap.
2. For an intermittent failure, preserve the input and error. Reduce it to a deterministic probe. Show the failure on the original revision and success on the changed one. Check that the test reached the intended path.
3. Follow AGENTS.md for targeted tests and final verification. For a report on every step, run `node scripts/verify.mjs` once. Avoid simultaneous suites, duplicate checks and shared log names.
4. Read the exit codes and test totals. Compare selected files to the requested scope. Inspect skips, cancellations and failures. Use counts, diffs or focused excerpts for large logs. Keep the original logs for follow-up.
5. Name the revision checked, any untested changes, skipped checks and unresolved failures. For CI, inspect the first status query and its exit code before waiting. If a flag is unsupported, check local help and switch to a supported query. Never turn a command error into a pending result.
