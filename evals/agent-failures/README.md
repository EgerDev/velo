# Velo agent failure evals

Use this suite to test changes to agent instructions and tools against 18 tasks. Seventeen come from local history and one from a failure observed during a live eval. [RESULTS.md](RESULTS.md) summarizes the live Astra 6.3 High experiments. [HISTORY.md](HISTORY.md) groups the 113 observations, describes overlapping transcripts and lists remaining gaps. The cases cover patterns associated with 77 of the notes. Multiple notes can describe the same incident.

## Run it

Use Linux, Node 24, npm, Bash, tar, GNU cp, flock, Git at `/usr/bin/git`, the repository's installed dependencies and a checkout containing the historical commits. Run these commands from the Velo root.

```sh
# No model calls. Test the harness and run both controls for every case.
npm run test:evals

# Live smoke test of both variants on two tasks, four Claude sessions in total.
npm run eval:agents -- --compare --cases serial-checks,skill-routing -j 2 --clean

# Paired live trials across the suite. Three repetitions use 108 sessions.
npm run eval:agents -- --compare --trials 3 -j 3 --clean

# Astra 6.3 High via the signed-in Codex CLI. One pair per case.
npm run eval:agents -- --astra --compare -j 4

# Compare the original environment with project-scoped guidance.
npm run eval:agents -- --astra --compare --variant baseline,scoped -j 4

# Compare the broad and project-scoped skill on smaller fixtures.
npm run eval:agents -- --astra --compare --variant improved,scoped --cases bounded-probe,browser-env,ci-wait,release-handoff --trials 2 -j 2

# Compare two prompts with the same project-only skill installation.
npm run eval:agents -- --astra --compare --variant scoped,compact --cases browser-env,ci-wait,probe-cleanup,review-evidence,serial-checks,shared-reruns,worktree-deps,worktree-lock --trials 2 -j 5
npm run eval:agents -- --astra --compare --variant scoped,compact --cases bounded-probe,git-identity,log-triage,release-handoff,skill-routing,stale-verification,test-coverage -j 3

# Check batch failure handling against the same test-runner snapshot.
npm run eval:agents -- --astra --variant resilient --cases runner-silent-exit -j 1

# Inspect just one intervention.
npm run eval:agents -- --variant improved --cases flake-407 --trials 1
```

The default live runner calls `claude -p` directly. The runner checks `claude auth status` for a signed-in claude.ai subscription, omits API keys and alternate provider settings from the child environment, and makes no provider fallback. The CLI account controls usage and billing. The CLI's estimated cost field does not establish an actual charge. Use `--model` and `--effort` to pin the Claude model and effort across trials. If omitted, Claude Code selects them. A quota response stops new jobs. Already running jobs finish.

Select `--astra` explicitly to run `codex exec --model gpt-6.3-astra --effort high` with Codex authentication. The runner keeps its results separate from Claude. It disables subagents, web search and memory reads, uses ephemeral sessions with the workspace-write sandbox and automatic approval review, and puts fixture tools on PATH. It passes the shared prompt additions as developer instructions, excluding the Claude runtime identity. Skills from the fixture's `.claude/skills` are copied to `.agents/skills` before the initial commit. A successful shell command reading a named skill file is a proxy for use. The Codex event stream lacks Claude's explicit Skill invocation event. A missing final answer, missing terminal event or entirely blocked shell invalidates the run. Inspect `sandboxDenials` and the raw transcript before diagnosing command failures.

If a live runner stops before producing `results.json`, repeat its original command with `--resume <results-directory>` after the old process stops. The runner records the experiment in `experiment.json` and saves each completed trial atomically. Resume checks the CLI and Node versions, model settings, case order, repetitions, timeout scale and a fingerprint of the harness, case directories, selected variants and project files. It keeps saved trials, including failures, and reruns missing trials from fresh fixtures. A partially executed trial can therefore consume usage twice. Use the same host and installed dependencies. The fingerprint excludes dependencies, user configuration and provider state. Finalized runs keep their original results and require a fresh directory for new trials.

One worker handles dependency-bearing Velo checkouts in sequence. The remaining workers can process smaller fixtures concurrently. `-j 1` runs everything sequentially.

Each trial gets a fresh temporary checkout, isolated Git config, local bare origin, and a per-trial command directory. Historical snapshots come from `git archive` so later fixes and graders stay outside the working tree. The three Velo code cases each copy roughly 475 MB of dependencies. `--clean` removes temporary trials after grading. By default live runs retain them for inspection and regrading. Controls clean up by default unless given `--keep`. Set `VELO_EVAL_TMP` to change the parent directory.

**Run trusted cases on a disposable worker.** A temporary checkout provides file separation only. The CLI has access to the signed-in user's home, allowed shell and editing tools, and the host network. The runner restricts MCP, substitutes local commands for services, and executes submitted code during grading. It provides no OS-level confinement. Raw streams and reports are private local artifacts under the ignored `results/` directory.

## Interpret the results

Each run writes `summary.md`, `results.json` and individual results. Live runs also save timestamped CLI events. The Astra summary counts trials with a successful Velo skill file access and completed shell command events excluding sandbox denials and automatic approval rejections, which have separate columns. When the CLI supplies token usage, the report separates cached input, uncached input and output. Shell totals include failed commands and measure shell calls, not individual commands inside a pipeline. A trial passes when every named check passes. A score is the fraction of checks passed. The runner averages trials within each case, then gives each case equal weight. Inspect missed checks, tool errors, skill use and output size in the JSON before attributing a change to a prompt.

`--compare` pairs baseline and improved for each case, reversing queue order on alternate repetitions. Use `--compare --variant first,second` to pair any two variants. The scoped variant shares the improved prompt and skill-routing overlay and limits the Velo verification skill to cases with Velo project instructions. The compact variant retains that placement and shortens the prompt to encourage batching related inspections. Quota errors, incomplete sessions, timeouts, fixture errors and grader exceptions invalidate the comparison. A change in model suppresses the reported delta. Exit code 0 means the expected outcome, 1 means a failed live check or unexpected control outcome, and 2 means an invalid run. Use `--regrade <results-directory>` to apply updated graders to retained live or manual workspaces.

**Controls are scripted.** The bad control executes the historical mistake or a reduced equivalent. The good control executes a known solution. Reports for these modes are labeled separately. Passing controls demonstrate that a grader discriminates the two behaviors. They cannot measure how often a model chooses either behavior.

## Edit the experiment

| Change | Location |
| --- | --- |
| Prompt, evidence, fixture, time limit | `cases/<id>/case.json` |
| Initial files and local commands | `fixture/`, `overlay/`, `bin/`, `setup.sh` and `post-commit.sh` within a case |
| Checks and offline controls | `grade.mjs` and `replay.mjs` within a case |
| Reconstructed T3 prompt additions | `variants/baseline/append-system-prompt.md` |
| Candidate prompt additions | `variants/improved/append-system-prompt.md` |
| Project instructions, verification script and skill | Files listed in `variants/improved/project-files.json`, copied from the current checkout |
| Per-case skill changes | `variants/improved/cases/skill-routing/overlay/` |
| CLI invocation and result validation | `lib/cli.mjs` |
| Provider arguments and stream parsing | `lib/claude.mjs`, `lib/astra.mjs`, `lib/astra-events.mjs`, `lib/transcript.mjs` |

Claude Code supplies its own underlying system prompt. Both variants receive the reconstructed baseline text, then any case reminder. The improved variant appends its candidate rules. The historical slow-command reminder is approximated at session start. Installed or managed plugins can vary by host. Use one CLI version and host for a comparison. On this host Astra sometimes read user-level skills. Those reads appear in the recorded skill list when the command includes a skill path.

The project exposes the same verification skill to Claude Code and Codex through a relative link under `.agents/skills`. The scoped variant mirrors project-only installation.

To isolate an intervention, copy the improved variant to a new name, keep only the relevant change and select it with `--variant <name>`. Variants can also supply `settings.json`, `plugin/`, `velo-overlay/`, `all-overlay/` and `cases/<id>/overlay/`. Keep the tasks and graders constant. See [the case guide](CASE_BUILDER_BRIEF.md) for the fixture API.

## First validation, 25 December 2026

The proxy and test-runner cases reproduced failures on the original revisions. Replaying fixes `0ee870c` and `14ae9c9` passed the same probes. The first proxy regression using a blocked port also passed on the broken revision, so the grader correctly rejected it.

The full project run reproduced C-12 on this host. The dual-stack case simulates the failing localhost lookup on any worker with both loopback families. Its good control uses the corrected test in this checkout. The grader also removes the IPv4 pin in a throwaway copy to verify that the corrected test still detects the regression.

One intervention has a direct tool-level measurement. With an injected lint failure, the standard fail-fast command stopped after two steps. For requests that need all four outcomes, `node scripts/verify.mjs` completed all four serially, returned a failure exit and retained the lint diagnostic. It leaves the existing fail-fast command available.

The original live smoke trial ran all four checks serially before Claude Code hit a usage limit. A fresh subscription trial also returned a limit. Both are invalid for scoring. These interrupted Claude trials provide no evidence about prompt or skill effectiveness.
