---
name: execute-project-plan
description: Implement pending tasks in PLAN.md. Skip this skill for read-only reviews and verification of completed work.
---

# Implement the plan

1. Find a pending task in PLAN.md. If the user requested a review, leave the plan untouched and use the requested checks directly.
2. Implement the task and inspect the package scripts before verification.
3. Run `npm run task-done` once. It already runs `npm test`. If the suite just passed on the same files and settings, reuse that evidence. Repeat a check after changes or when investigating an inconsistent result.
4. Mark the task complete only after a pass and report what you verified.
