# Velo

Run `npm run typecheck && npm run lint && npm test && npm run build` to verify changes.
While iterating, run only the test files you touched: `node scripts/run-ts-tests.mjs src/lib/foo.test.ts`.
Keep Grok PWA/branding chrome intact (hiding branding is a project setting, not a code change).
Most TypeScript test files share one process. A test file that changes process-wide state (env, globals, timers) and can't undo it needs a `// test-isolation: process` line.

Run heavy checks sequentially on shared machines, including across agents and test shards.
If the user needs every result even after a failure, use `node scripts/verify.mjs`.
It runs all four steps in order and keeps separate logs. Report failed, skipped and
unrun checks separately. Confirm which test files ran and use this checkout's dependencies.
For intermittent failures, reproduce the failing input on the original code before
claiming a cause or a fix. Check the same input after the change.
Before committing, check Git's configured author. If missing, leave the changes ready
and ask for the name and email. Never infer them from a hosting account.
When the revision changes after verification, rerun the requested checks before
reporting that revision as verified. Compare Git status before and after probes
and remove only temporary files you created.
