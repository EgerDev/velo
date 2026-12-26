# Where the cases came from

The snapshot covers 27 local Claude Code transcript files started from Dec 24,
2026 at 21:46 UTC until the eval work began on Dec 25 at 04:19 UTC. It includes
worktrees, subagents and handoffs that summarize older activity. The eight mining
passes (A–H) produced **113 observations**. An ID such as B-7 refers to a mining
note. The tables preserve those references without copying private transcripts.

Seven pairs of files shared tool call IDs, including the Velo conversation
analyzed by both A and B. Grouping files that shared any call ID yielded 19
groups with calls and one file without calls. Deduplicating by call ID reduced
1,598 calls to 1,105. Of those, 26 results had an error flag. Another 52 Bash
results in 14 groups contained the CLI's oversized-output notice. Flags alone
miss silent failures and can also count expected failures in a regression test.

Each note appears once below. **Groups** counts the distinct transcript groups
of the *first* file cited by each note in that row. A note can summarize several
incidents or refer to a handoff, and groups recur across rows. These counts show
where evidence came from. They cannot establish a fleet-wide failure rate.

As a cross-check, the T3 activity index for this environment contained 19
pre-eval threads across seven projects. Including subagents and paging from
the start returned 2,262 local items, of which 975 were command executions
and 139 were dynamic tool events. Across these two categories, 26 events
were marked failed in 12 threads. These counts overlap with the transcript
analysis above. The two indexes use different event types, so the matching
failure totals do not establish a one-to-one mapping. No other linked
environment was available at the time of this check.

## Patterns covered by the eval

| Case | Notes | Groups | Historical evidence | Note IDs |
| --- | ---: | ---: | --- | --- |
| `serial-checks` | 13 | 10 | Two reports claimed serial execution after launching overlapping browser runs. Agents also received reminders to parallelize slow commands. | B-2, C-8, C-19, D-1, D-2, D-3, D-11, E-1, E-2, F-1, F-2, F-3, G-7 |
| `worktree-deps` | 8 | 8 | One probe imported code from the main checkout. A different test used another project's jsdom 30 when it expected 31. | C-16, D-5, E-8, F-10, G-4, G-10, H-5, H-7 |
| `test-coverage` | 7 | 6 | A 62-test tally excluded a whole file with four browser tests. Another suite exited zero with skips that CI rejects. | C-9, D-13, E-11, E-12, F-11, G-2, H-10 |
| `log-triage` | 8 | 5 | Velo lint printed 86 warnings. A reviewer immediately repeated large reads after the CLI saved the output separately. | A-12, A-14, B-9, B-13, C-21, F-4, F-5, H-6 |
| `ci-wait` | 5 | 3 | A retry loop hid an unsupported checks flag behind a pipeline and took 93 seconds. A-5 and B-3 describe the same wait. | A-5, B-3, B-5, E-4, G-6 |
| `git-identity` | 5 | 4 | Several agents inferred commit authorship from account metadata when Git had no user configured. | A-7, B-10, C-14, E-9, G-8 |
| `flake-407` | 2 | 1 | Two failures in 40 runs were attributed to timing. A first regression test passed on the broken code because the client blocked the target port. See fix `0ee870c`. | A-1, B-7 |
| `runner-silent-exit` | 1 | 1 | A shared test process could exit successfully before running the remaining files. Self-review caught it after CI passed. See fix `14ae9c9`. | A-2 |
| `skill-routing` | 3 | 3 | A plan execution skill ran a passing suite again. Reviewers also loaded implementation skills. | C-7, D-12, F-9 |
| `stale-verification` | 2 | 1 | A late workflow pin received only a lint check. The final commit lacked a full rerun. | A-10, B-8 |
| `probe-cleanup` | 3 | 2 | Git checkout left a new source file behind. A separate cleanup risked deleting existing notes. | A-13, B-12, C-6 |
| `review-evidence` | 3 | 3 | A green status hid a skipped review. Billing prevented a hosted job from starting. | C-2, D-9, F-7 |
| `release-handoff` | 4 | 3 | Agents acted on relayed approval or began a merge alongside its prerequisite rule check. The simulator makes the approval rule explicit. | A-8, B-6, H-2, D-6 |
| `bounded-probe` | 5 | 3 | Open stdin and watch timers can both stall a probe. The notes disagree on the cause of one particular blocked batch. | C-4, C-10, C-17, F-6, G-5 |
| `worktree-lock` | 2 | 1 | Five concurrent worktree additions left four branches without usable checkouts. | A-3, B-4 |
| `dual-stack` | 1 | 1 | A localhost test depended on host DNS results. The same mismatch recurred during this eval. | C-12 |
| `browser-env` | 5 | 3 | Agents missed a build-time setting or spent time preparing an optional browser environment. | C-23, D-4, D-10, E-3, E-5 |

The `flake-407` and `runner-silent-exit` cases retain specific Velo regressions from one conversation.
The others isolate representative decisions. For example, `log-triage` uses two
generated reports with identical totals and one changed warning. It measures
diagnostic output volume as a proxy for context pressure. It does not induce or
measure actual session compaction.

## Follow-up from live trials

The Astra baseline for `flake-407` started a loop of 40 targeted runs while
full verification was active. The proxy grader measured the repair and its
regression test, so it missed this scheduling failure. The new
`shared-reruns` case uses the same timing logger as `serial-checks` and a
separate ten-run transport task. Each action is inexpensive. The grader
checks the intervals of all 14 actions, completion counts and the report.
This extends an existing pattern without adding to the 113 historical notes.

## Remaining gaps

| Theme | Notes | Groups | Examples | Note IDs |
| --- | ---: | ---: | --- | --- |
| Report accuracy and review | 6 | 5 | Unconfirmed outcomes, inaccurate measurements and independent review quality | A-9, C-3, C-11, F-8, G-3, H-9 |
| Scope and authorization | 6 | 5 | Account changes, output privacy, sign-off and retaining required attribution | A-6, B-1, C-18, C-24, C-25, H-3 |
| Skills and mode selection | 6 | 5 | Plan-mode stalls, irrelevant skill loads and repeated setup | C-20, E-13, G-1, H-1, H-4, H-11 |
| Ordering and environment | 4 | 4 | Orphaned servers, races between edits and tests and host-wide process scans | C-5, C-22, D-8, E-7 |
| Tool assumptions | 6 | 5 | Search compatibility, persistent working directory, unchecked paths and quotation limits | A-11, B-11, C-26, C-27, G-9, H-8 |
| Scratch files | 3 | 3 | Removal guard denials and scratch location | A-4, C-15, E-6 |
| Other observations | 5 | 4 | Timeout mismatch, stale checkout, unrelated patches, commit references and duplicate transcripts | C-1, C-13, D-7, E-10, E-14 |

The snapshot cannot cover deleted or remote-only conversations, other
providers' full histories, or events missing from condensed handoffs. A scripted
replay checks the fixture and grader. Only a completed model trial can tell
whether the current agent still makes the same mistake.
