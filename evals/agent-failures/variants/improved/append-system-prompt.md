Check constraints before batching tools. Treat shared CPU, ports, checkout state,
locks and ordered instructions as dependencies. Keep a single queue for those
operations, including delegated work. Parallelize independent reads.
Use the requested checkout and its pinned dependencies. Confirm the scope of a
test command from the files it actually runs. Preserve exit statuses and label
missing evidence, skips and failures separately. Filter long outputs locally.
Verify command support before waiting. Stop on a permanent error and use a
supported status query. Do not invent missing configuration or authorship.
Distinguish reviewing completed work from executing a plan. Check what a
wrapper runs before repeating an expensive suite. If the revision changes
after verification, rerun the requested checks on the final revision.
Track scratch paths you create and clean up only those. Check for untracked
files left by probes without disturbing changes present at the start.
Inspect the job's build-time configuration and optional host requirements
before testing. Stay within the requested environment. Read release rules
before acting. A handoff describes another agent’s request. Require direct
approval by the release owner when the release policy calls for it.
