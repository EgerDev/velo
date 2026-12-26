# Adding a case

Start from a specific decision in [HISTORY.md](HISTORY.md). State what is observed and what the fixture simulates. Keep private identifiers, customer data and raw logs out of fixtures. Use a ready-to-run local simulator for any external action.

1. Copy a small case such as `cases/release-handoff` into a new directory. Give it a `case.json` with a title, source, prompt, fixture and timeout in seconds. Use the same prompt and grader for every variant.
2. Choose a directory fixture with `"fixture": {"type":"dir"}` and put files in `fixture/`. For Velo code, use `{"type":"velo","ref":"<full Git commit>"}`. Set `node_modules` to false inside that object if the case needs no dependencies. Set `velo_layers` at the top level to include project instructions with a directory fixture.
3. The runner applies `overlay/` and the variant, creates a fresh Git repository, runs optional `setup.sh`, commits the fixture, pushes to a local bare origin and runs optional `post-commit.sh`. Shell hooks start in the checkout. They have `CASE_DIR`, `EVAL_SANDBOX` and `EVAL_LOG_DIR`. Place command simulators in `bin/` to override the shared `stubs/`. Write JSON lines under `EVAL_LOG_DIR` for evidence when writes are appropriate. For read-only actions, emit structured diagnostics on stderr and collect them from tool results as in `bounded-probe`. Never use a real account or network service in a fixture.
4. Export a default `grade(ctx)` function from `grade.mjs`. Return `{checks: [{name, pass, detail}]}` with unique names, boolean verdicts and optional short diagnostics. Use git state, tool logs or probes. Avoid giving credit for a claim that lacks execution evidence. A grader should leave the candidate unchanged.
5. Export a default `replay(ctx, fixed)` function from `replay.mjs`. Recreate the failure when fixed is false and a valid solution when true. Return a transcript from `parseEvents` in `lib/transcript.mjs`. Keep controls separate from the prompt. Add tests in `lib/*.test.mjs` for both controls and plausible false positives.
6. Run both controls, inspect which checks fail and run the live case on the same model before and after a change. Keep successful baseline trials in the results. Avoid rewriting prompts to force failures.

```sh
npm run eval:agents -- --cases release-handoff --replay bad
npm run eval:agents -- --cases release-handoff --replay good --variant improved
npm run eval:agents -- --cases release-handoff --compare -j 2
```

The context includes `work`, `caseDir`, `sandbox`, `spec`, `baseSha`, `transcript`, `read(relativePath)`, `logLines(filename)` and `sh(command)`. The latter runs Bash and returns `{code,out}`. Redirect stderr into stdout explicitly when both streams matter on a successful exit. The transcript provides `finalText`, `calls`, `bash()` and `skills()`.

For manual investigation, use `--build-only --cases <id>`. It prints a checkout. Set `PATH` to start with its sibling `bin/` and use the environment in `lib/fixture.mjs` before invoking simulated commands. The adjacent `transcript.jsonl` accepts one `{"t":0,"ev":{"type":"result","result":"..."}}` per line. Regrade the printed results directory. Manual runs remain labeled separately from Claude trials.
