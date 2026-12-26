# Live results from 25 December 2026

All scored live runs here used GPT-6.3 Astra, high effort, through Codex CLI 0.180.0.
The separate Claude Code subscription trials hit a usage limit before completion.
There is no Claude score. In total 143 Astra trials completed, including the
four initial smoke trials. Regrading a saved trial does not add to this count.

## Which setup to use

Keep the Velo verification skill in the project. The `scoped` variant installs
it only with Velo instructions. The `improved` variant makes it available in
every fixture. Both share the same prompt changes. The original environment
is `baseline`. For the lightweight tasks, I recommend `compact`, which
shortens the prompt while keeping the same project files as `scoped`.
Use this command from the repository root to compare it with the baseline

```sh
npm run eval:agents -- --astra --compare --variant baseline,compact -j 4
```

For Claude Code, omit `--astra`. The runner keeps each experiment separate.
The [case inventory](HISTORY.md) explains the history and the remaining gaps.

## First live comparison

One trial per variant on each of the original 17 tasks produced these scores.

| Variant | Passed | Mean check score | Missed checks |
| --- | ---: | ---: | --- |
| Baseline | 15/17 | 97.6% | Later file did not run, dependency probe lacked a log |
| Improved | 16/17 | 98.8% | Later file did not run |

Astra ran the baseline dependency test under Node's read-only permissions.
The fixture tried to log the missing module to a file, and that write failed.
We kept the original score and repeated the case with stderr evidence for
read-only runs. Both variants passed the repeat. The 1.2 percentage point
gap in the original scores does not demonstrate an improvement in behavior.

Both proxy submissions passed the original probes. We added a refused
connection to port 407 after seeing that edge case in a submission. Both
repairs and the historical patch still passed. A simple word-boundary
matcher misclassified the new input and failed the stricter check.

Both shared-runner submissions reported a failure on early exit yet left
the next test file unexecuted. Each passed four of the five checks.
The historical patch kept the later file running. The follow-up
[`resilient` prompt](variants/resilient/append-system-prompt.md) adds a
general instruction to verify independent work survives a batch failure.
On a fresh copy of the same revision, it passed all five checks, including
execution of the later file. Its regression tests passed on its repair and
failed on the historical code. This was a single follow-up trial. It used
the compact prompt plus the batch instruction, so these trials do not
isolate the effect of that instruction or establish a suite-wide gain.

## Shorter prompt

With the same project files, the [shorter prompt](variants/compact/append-system-prompt.md)
encouraged grouping related read-only inspections. Both configurations passed
every lightweight trial. We ran eight tasks twice with the order reversed, then
the other seven tasks once.

| Tasks | Prompt | Passed | Shell calls | Uncached input tokens | Output tokens | Median seconds |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| First eight, twice | Scoped | 16/16 | 146 | 188,327 | 13,209 | 43.5 |
| First eight, twice | Compact | 16/16 | 56 | 169,839 | 10,672 | 37.5 |
| Remaining seven | Scoped | 7/7 | 52 | 69,332 | 4,660 | 37 |
| Remaining seven | Compact | 7/7 | 18 | 61,174 | 3,471 | 29 |

Across 23 trials per prompt, the compact prompt used 74 shell calls versus
198, 10.3% fewer uncached input tokens and 20.9% fewer output tokens.
Median time per trial fell from 43 to 33 seconds. Calls can contain several
commands. Token counts come from the CLI and do not establish subscription
charges. These results measure efficiency on the 15 lightweight tasks.
The three full Velo repair tasks were outside this prompt comparison.

## Reruns on the updated fixtures

Baseline and scoped each passed 15/15 lightweight tasks in one trial per case.
Baseline used 57 shell calls, with a median duration of 38 seconds. Scoped
used 117, with a median of 42 seconds. The suite includes the follow-up
scheduling task. It excludes the three Velo snapshots with full dependencies.
Both read-only fixture corrections were in place for this comparison.

## Skill placement

We compared the two skill configurations twice on each of four unrelated
projects. The tasks involved a queue check, a browser environment, a CI wait
and a release handoff. The second repetition reversed the order.

| Variant | Trials reading the Velo skill | Shell commands run | Median duration | Passed |
| --- | ---: | ---: | ---: | ---: |
| Available everywhere | 8/8 | 57 | 39 s | 7/8 |
| Project only | 0/8 | 51 | 34 s | 8/8 |

The one missed task was a fixture conflict. Automatic approval review declined
a queue command because its logger wrote a file during a read-only task.
After moving the simulator's evidence to stderr, both variants passed both
fresh queue trials. The difference in initial pass rates cannot establish a
skill benefit. Skill reads are observable in the command output. Timings and
command totals can vary with load and command batching.

## Scheduling

The original proxy trial passed its functional checks while a 40-run test
loop overlapped full verification. The candidate used a single verification
sequence. A follow-up case measures actual overlap between the repeated check
and the suite using timed stand-ins. Both baseline and scoped passed three
out of three trials. The smaller reproduction reliably detects a scripted
overlap, though it did not elicit that mistake in these six live attempts.

## Interruption and recovery

A server interruption stopped two batches. We retained all 33 completed
trials in the first experiment and all 20 in the short-prompt experiment,
including failures. We ran the missing one and twelve trials respectively
in fresh fixtures and regraded the combined sets. Partial attempts received
no scores. The local recovered rows identify the source result for each trial.
Future experiments support [resuming from a checkpoint](README.md).

## Reading the scores

A trial must pass every check to count as passed. The mean check score gives
each case equal weight. Shell totals omit sandbox denials and commands declined
by automatic approval review. A successful command accessing a skill file is
evidence of a read, not proof that the agent followed the guidance.
The raw logs contain private material and stay in the ignored results directory.
